import asyncio
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import httpx
import jwt
import pytest
from fastapi import FastAPI
from langchain_core.messages import AIMessage

from app.services.demo_tickets import DemoTicketStore, ticket_visitor
from app.services.ticket_service import create_ticket_core, expedite_existing_ticket


@pytest.fixture
def tickets_db(tmp_path, monkeypatch):
    monkeypatch.setenv('DEMO_TICKET_DB_PATH', str(tmp_path / 'tickets.db'))


def test_visitor_isolation_and_persistence(tickets_db):
    a, b = DemoTicketStore('alice'), DemoTicketStore('bob')
    created = a.create('10003', '闪退', '进入副本后闪退', category='bug')
    assert a.get(created.ticket_id) is not None
    assert b.get(created.ticket_id) is None
    assert b.update(created.ticket_id, status='resolved') is None
    assert DemoTicketStore('alice').get(created.ticket_id) is not None
    assert len(a.list(player_uid='10003')[0]) == 3
    assert len(b.list(player_uid='10003')[0]) == 2


def test_recharge_reuses_active_seed_and_really_records_followup(tickets_db):
    token = ticket_visitor.set('alice')
    try:
        ticket = expedite_existing_ticket('10003', 'bug', '充值有bug，充值未到账')
        assert ticket.ticket_id == 'TK-20261003-3001'
        assert ticket.priority == 'P0' and ticket.followup_count == 1 and ticket.expedited_at
        result = create_ticket_core('10003', 'payment', '充值未到账')
        assert result['status'] == 'existing'
        assert len(DemoTicketStore('alice').list(player_uid='10003')[0]) == 2
        assert DemoTicketStore('bob').get(ticket.ticket_id).followup_count == 0
    finally:
        ticket_visitor.reset(token)


def test_different_problem_and_different_payment_order_are_not_collapsed(tickets_db):
    store = DemoTicketStore('alice')
    refund = store.create('10003', '退款', '申请退款', category='payment')
    other_amount = store.create('10003', '充值', '充值648元未到账', category='payment')
    assert not refund.reused and not other_amount.reused
    one = store.create('10001', '充值', '订单ABC123456充值未到账', category='payment')
    two = store.create('10001', '充值', '订单XYZ123456充值未到账', category='payment')
    assert one.ticket_id != two.ticket_id


def test_resolved_ticket_does_not_prevent_new_report(tickets_db):
    store = DemoTicketStore('alice')
    ticket = store.create('10005', '任务异常', '新手任务进度没有更新', category='bug')
    assert not ticket.reused


def test_generic_payment_title_does_not_turn_recharge_into_refund(tickets_db):
    store = DemoTicketStore('alice')
    first = store.create('10003', '充值/退款问题', '充值648元未到账', category='payment')
    second = store.create('10003', '充值/退款问题', '充值648元未到账', category='payment')
    refund = store.create('10003', '充值/退款问题', '充值648元申请退款', category='payment')
    assert first.ticket_id == second.ticket_id and second.reused
    assert refund.ticket_id != first.ticket_id and not refund.reused


def test_parallel_confirmations_create_only_one_ticket(tickets_db):
    def create(_):
        return DemoTicketStore('alice').create('10005', '闪退', '进入副本后闪退', category='bug')
    with ThreadPoolExecutor(max_workers=5) as executor:
        results = list(executor.map(create, range(10)))
    assert len({r.ticket_id for r in results}) == 1
    assert sum(not r.reused for r in results) == 1


@pytest.mark.asyncio
async def test_scope_survives_thread_pool_and_does_not_leak(tickets_db):
    from app.core.blocking import run_blocking
    async def lookup(visitor):
        token = ticket_visitor.set(visitor)
        try:
            return await run_blocking(ticket_visitor.get)
        finally:
            ticket_visitor.reset(token)
    assert await asyncio.gather(lookup('alice'), lookup('bob')) == ['alice', 'bob']
    assert ticket_visitor.get() is None


@pytest.mark.asyncio
async def test_proposal_checks_existing_before_showing_buttons(tickets_db):
    from agent.nodes.tool_exec import tool_exec_node
    token = ticket_visitor.set('alice')
    try:
        state = {'user_id': '10003', 'metadata': {}, 'messages': [AIMessage(content='', tool_calls=[
            {'name': 'propose_ticket', 'args': {'issue_type': 'payment', 'summary': '充值未到账'}, 'id': 'offer-1'}])], 'tool_calls': []}
        with patch('agent.nodes.tool_exec.get_all_tools', return_value=[]):
            result = await tool_exec_node(state)
        assert result['ticket_offer'] is None
        assert 'TK-20261003-3001' in result['metadata']['ticket_resolution_reply']
        assert '加急' in result['metadata']['ticket_resolution_reply']
    finally:
        ticket_visitor.reset(token)


@pytest.mark.asyncio
async def test_new_problem_still_requires_confirmation(tickets_db):
    from agent.nodes.tool_exec import tool_exec_node
    token = ticket_visitor.set('alice')
    try:
        state = {'user_id': '10003', 'metadata': {}, 'messages': [AIMessage(content='', tool_calls=[
            {'name': 'propose_ticket', 'args': {'issue_type': 'bug', 'summary': '进入副本后闪退'}, 'id': 'offer-2'}])], 'tool_calls': []}
        with patch('agent.nodes.tool_exec.get_all_tools', return_value=[]):
            result = await tool_exec_node(state)
        assert result['ticket_offer']['summary'] == '进入副本后闪退'
        assert len(DemoTicketStore('alice').list(player_uid='10003')[0]) == 2
    finally:
        ticket_visitor.reset(token)


@pytest.mark.asyncio
async def test_api_cookie_scope_list_detail_update_and_idempotency(tickets_db, monkeypatch):
    import time
    from app.api.v1.ticket import router
    from app.api.deps import get_current_player, CurrentPlayer
    from app.services.demo_access import DemoAccessMiddleware
    monkeypatch.setenv('DEMO_ACCESS_PASSWORD_HASH', 'enabled')
    monkeypatch.setenv('DEMO_ACCESS_SECRET', 'test-secret-for-visitor-cookie-scope')
    monkeypatch.delenv('DEMO_VISITOR_REQUIRED', raising=False)
    app = FastAPI()
    app.include_router(router, prefix='/api/v1')
    app.add_middleware(DemoAccessMiddleware)
    app.dependency_overrides[get_current_player] = lambda: CurrentPlayer(user_id='10003')
    def cookie(vid):
        return {'gsa_demo_access': jwt.encode({'sub': 'demo-reviewer', 'aud': 'game-support-demo', 'vid': vid,
                                             'exp': time.time()+60}, 'test-secret-for-visitor-cookie-scope', algorithm='HS256')}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test', cookies=cookie('alice')) as a, \
               httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test', cookies=cookie('bob')) as b:
        response = await a.get('/api/v1/ticket/list')
        assert response.status_code == 200 and response.json()['total'] == 2
        payload = {'title': '副本闪退', 'description': '进入副本就闪退'}
        ra = await a.post('/api/v1/ticket/create', json=payload, headers={'Idempotency-Key': 'same-request-key'})
        rb = await b.post('/api/v1/ticket/create', json=payload, headers={'Idempotency-Key': 'same-request-key'})
        assert ra.status_code == rb.status_code == 200
        assert ra.json()['ticket_id'] != rb.json()['ticket_id']
        tid = ra.json()['ticket_id']
        assert (await b.get('/api/v1/ticket/'+tid)).status_code == 404
        assert (await b.patch('/api/v1/ticket/'+tid, json={'status':'resolved'})).status_code == 404
        assert (await a.get('/api/v1/ticket/'+tid)).status_code == 200

