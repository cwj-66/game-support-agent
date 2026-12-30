"""工作台与玩家端必须对工单及改进记录的当前版本达成一致。"""
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone, timedelta
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from app.api.v1 import ticket as api
from app.api.v1 import improvements
from app.models.ticket import TicketUpdate
from app.repositories import database, improvements as repo
from app.services import ticket_routing as router
from app.services.demo_tickets import DemoTicketStore, ticket_visitor


def test_coaching_sees_real_replies_even_if_they_look_like_system_notices():
    from langchain_core.messages import AIMessage
    from app.services.improvements import player_dialogue
    from app.services.human_chat import JOINED
    messages = [AIMessage(content=JOINED, additional_kwargs={'human_source': True, 'system_event': flag})
                for flag in [True, False]]
    assert player_dialogue(messages) == [{'role': 'human', 'content': JOINED}]


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv('DEMO_TICKET_DB_PATH', str(tmp_path / 'tickets.db'))
    token = ticket_visitor.set('support-tests')
    try:
        yield DemoTicketStore('support-tests')
    finally:
        ticket_visitor.reset(token)


def test_feedback_times_have_the_server_offset():
    when = datetime(2026, 12, 27, 13, 38, 11)
    names = ('created_at', 'updated_at', 'retest_at')
    item = repo._public(dict.fromkeys(names, when))
    for name in names:
        assert datetime.fromisoformat(item[name]) == when.astimezone()


def test_feedback_time_keeps_explicit_offset():
    aware = datetime(2026, 12, 27, 21, 38, tzinfo=timezone(timedelta(hours=8)))
    result = repo._public(dict(retest_at=aware, created_at=None))
    assert result['created_at'] is None
    assert datetime.fromisoformat(result['retest_at']) == aware


def test_demo_ticket_uses_offsets_in_the_api_and_does_not_rewrite_the_store(store):
    row = store.list()[0][0]
    row.created_at = '2026-12-27 13:38:00'
    row.resolved_at = '2026-12-27T21:38:30+08:00'
    row.expedited_at = '2026-12-27T13:38:10.123456'
    payload = row.model_dump(mode='json')
    for key in ('created_at', 'resolved_at', 'expedited_at'):
        original = datetime.fromisoformat(getattr(row, key))
        assert datetime.fromisoformat(payload[key]) == original.astimezone()
    assert row.model_dump()['created_at'] == '2026-12-27 13:38:00'


def test_closed_tickets_are_not_waiting_for_assignment(store):
    rows, total = store.list(queue='unassigned')
    assert total > 0 and all(row.status != 'resolved' for row in rows)
    assert store.list(status='resolved', queue='unassigned') == ([], 0)
    assert store.stats().resolved == 7
    assert store.list(queue='ban_appeal')[1] == store.list(queue='payment')[1] == 1


def test_model_finishing_after_a_manual_assignment_never_reverts_it(store, monkeypatch):
    ticket = store.create('10001', '卡顿', '加载卡顿')
    manual = {'method': 'manual', 'status': 'assigned', 'category': 'technical', 'classified_at': 'a'}

    def delayed(_):
        database.save_ticket_routing(ticket.ticket_id, manual)
        return {'status': 'needs_review', 'category': None, 'classified_at': 'b'}

    monkeypatch.setattr(router, 'classify_ticket', delayed)
    returned = router.route_created_ticket(ticket)
    assert returned.routing == store.get(ticket.ticket_id).routing == manual


@pytest.mark.asyncio
async def test_only_one_assignment_per_version_and_stale_edit_never_overwrites(store):
    ticket = store.create('10001', '卡顿', '加载卡顿')

    async def assign(category, version):
        body = api.AssignTicketRequest(category=category, expected_classified_at=version)
        return await api.assign_ticket(ticket.ticket_id, body, 'reviewer')

    first, second = await asyncio.gather(assign('technical', None), assign('payment', None), return_exceptions=True)
    failure, success = (first, second) if isinstance(first, HTTPException) else (second, first)
    assert isinstance(failure, HTTPException) and failure.status_code == 409
    assert success.routing == store.get(ticket.ticket_id).routing
    version = success.routing['classified_at']
    latest = await assign('gameplay', version)
    assert latest.routing['previous'] == {k: v for k, v in success.routing.items() if k != 'previous'}
    with pytest.raises(HTTPException) as conflict:
        await assign('technical', version)
    assert conflict.value.status_code == 409
    assert store.get(ticket.ticket_id).routing == latest.routing


@pytest.mark.asyncio
@pytest.mark.parametrize('reply', [None, '', '  \n'])
async def test_do_not_close_without_an_answer(store, reply):
    ticket = store.create('10001', '卡顿', '加载卡顿')
    with pytest.raises(HTTPException) as invalid:
        await api.update_ticket_detail(ticket.ticket_id, TicketUpdate(status='resolved', agent_reply=reply), 'reviewer')
    assert invalid.value.status_code == 422
    assert store.get(ticket.ticket_id).status == 'processing'


@pytest.mark.asyncio
async def test_player_result_and_stale_reply(store):
    ticket = store.create('10001', '卡顿', '加载卡顿')
    saved = await api.update_ticket_detail(ticket.ticket_id, TicketUpdate(
        status='resolved', expected_status='processing', agent_reply='  已修复，请重新登录。  '), 'reviewer')
    assert saved.human_reviewed and saved.resolved_at
    assert store.get(ticket.ticket_id).agent_reply == '已修复，请重新登录。'
    with pytest.raises(HTTPException) as stale:
        await api.update_ticket_detail(ticket.ticket_id, TicketUpdate(
            status='processing', expected_status='processing', agent_reply='仍在排查'), 'reviewer')
    assert stale.value.status_code == 409
    with pytest.raises(HTTPException) as closed:
        await api.assign_ticket(ticket.ticket_id, api.AssignTicketRequest(category='payment'), 'reviewer')
    assert closed.value.status_code == 409
    assert not database.save_ticket_routing(ticket.ticket_id, {'category': 'payment'})
    assert store.get(ticket.ticket_id) == saved


@pytest.fixture
def labeled(monkeypatch):
    item = dict(id=1, status='labeled', question='原问题', cause='wrong_answer', correct_answer='答案',
                revision='a' * 64, reviewer_id='a', retest_answer='之前的重测', retest_at='2026-10-01T00:00:00')
    monkeypatch.setattr(repo, 'get_item', lambda _: item)
    monkeypatch.setattr(repo, 'update_item', Mock(side_effect=lambda _, **fields: item | fields))
    return item


def change(**kwargs):
    values = dict(status='labeled', question='原问题', cause='wrong_answer', correct_answer='答案',
                  reviewer_id='b', expected_revision='a' * 64)
    return improvements.ImprovementUpdate(**(values | kwargs))


@pytest.mark.asyncio
@pytest.mark.parametrize('edit', [{'question': '新问题'}, {'correct_answer': '新答案'}, {'cause': 'other'}])
async def test_edits_invalidate_retest_and_cannot_resolve_a_different_case(labeled, edit):
    result = await improvements.update_improvement(1, change(**edit))
    assert result['retest_answer'] is None and result['retest_at'] is None
    assert repo.update_item.call_args.kwargs['expected_revision'] == labeled['revision']
    with pytest.raises(HTTPException) as invalid:
        await improvements.update_improvement(1, change(status='resolved', **edit))
    assert invalid.value.status_code == 422


@pytest.mark.asyncio
async def test_mark_resolved_requires_current_retest_and_version(labeled):
    with pytest.raises(HTTPException) as conflict:
        await improvements.update_improvement(1, change(expected_revision='b' * 64))
    assert conflict.value.status_code == 409
    repo.update_item.assert_not_called()
    result = await improvements.update_improvement(1, change(status='resolved'))
    assert result['status'] == 'resolved' and result['retest_answer'] == '之前的重测'
    labeled.update(retest_answer=None, retest_at=None)
    with pytest.raises(HTTPException) as invalid:
        await improvements.update_improvement(1, change(status='resolved'))
    assert invalid.value.status_code == 422


def test_revision_reflects_changes_even_in_same_second_and_never_exposes_owner():
    row = dict(id=10, visitor='v', dedupe_key='k', question='原问题', dialogue='[]', updated_at='2026-01-02T10:00:01')
    first = repo._public(row)
    assert first['revision'] == repo._public(dict(reversed(tuple(row.items()))))['revision']
    assert first['revision'] != repo._public(row | {'question': '新问题'})['revision']
    assert not {'visitor', 'dedupe_key'} & first.keys()


@pytest.mark.asyncio
@pytest.mark.parametrize('case', ['stale', 'changed_during_generation', 'unavailable', 'success'])
async def test_retest_only_saves_fresh_grounded_answer_and_releases_session(monkeypatch, labeled, case):
    from agent import graph, checkpointer

    @asynccontextmanager
    async def guard(_):
        yield Mock(cancel_requested=False)

    async def execute(coro, _):
        return await coro

    labeled['player_uid'] = '10001'
    ticket = Mock(wait=AsyncMock(), release=AsyncMock())
    db = Mock(adelete_thread=AsyncMock())
    model = AsyncMock(return_value={
        'metadata': {'reply_generation': {'mode': 'service_unavailable' if case == 'unavailable' else 'grounded_llm'}},
        'final_response': '重测结果',
    })
    quota = AsyncMock()
    monkeypatch.setattr(improvements, 'session_guard', guard)
    monkeypatch.setattr(improvements, 'enforce_chat_rate', AsyncMock())
    monkeypatch.setattr(improvements, 'reserve_chat_quota', quota)
    monkeypatch.setattr(improvements, 'AdmissionTicket', lambda: ticket)
    monkeypatch.setattr(improvements, 'execute_with_deadline', execute)
    monkeypatch.setattr(graph, 'run_agent', model)
    monkeypatch.setattr(checkpointer, 'get_checkpointer', AsyncMock(return_value=db))
    if case == 'changed_during_generation':
        monkeypatch.setattr(repo, 'update_item', Mock(return_value=None))
    body = improvements.RetestRequest(expected_revision='b' * 64 if case == 'stale' else labeled['revision'])
    if case == 'success':
        result = await improvements.retest_improvement(1, Mock(), body)
        assert result['retest_answer'] == '重测结果' and result['status'] == 'labeled'
    else:
        with pytest.raises(HTTPException) as failure:
            await improvements.retest_improvement(1, Mock(), body)
        assert failure.value.status_code == (503 if case == 'unavailable' else 409)
    if case in {'stale', 'unavailable'}:
        repo.update_item.assert_not_called()
    else:
        assert repo.update_item.call_args.kwargs['expected_revision'] == labeled['revision']
    if case == 'stale':
        quota.assert_not_awaited()
        model.assert_not_awaited()
        return
    quota.assert_awaited_once()
    ticket.release.assert_awaited_once()
    args = model.await_args.kwargs
    assert args['read_only'] and args['user_id'] == '10001' and args['user_query'] == '原问题'
    assert args['session_id'].startswith('10001_retest-')
    db.adelete_thread.assert_awaited_once_with(args['session_id'])
