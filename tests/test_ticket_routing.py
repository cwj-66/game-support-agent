import json
from unittest.mock import patch

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError

from app.models.ticket import Ticket
from app.services import ticket_routing as routing
from app.services.demo_tickets import DemoTicketStore, ticket_visitor
from app.repositories.database import create_ticket, get_ticket, list_tickets


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv('DEMO_TICKET_DB_PATH', str(tmp_path / 'tickets.db'))
    token = ticket_visitor.set('routing-tests')
    monkeypatch.setattr(routing, 'get_settings', lambda: type('Config', (), {
        'DASHSCOPE_API_KEY': 'test', 'REASONING_MODEL_NAME': 'mock-model'})())
    yield DemoTicketStore('routing-tests')
    ticket_visitor.reset(token)


def decision(category='payment', confidence=0.95, needs_review=False):
    return routing.RoutingDecision(category=category, confidence=confidence,
                                   needs_review=needs_review, reason='充值未到账需要支付订单核查。')


def test_creation_persists_routes_and_does_not_reclassify_duplicate(store):
    with patch.object(routing, '_call_classifier', return_value=decision()) as model:
        first = create_ticket('10012', '订单未到账', '订单ROUTE123456充值未到账', category='payment')
        assert store.get(first.ticket_id).routing == first.routing
        assert first.routing['category'] == 'payment'
        assert first.routing['assignee_id'] == 'support_payment_01'
        assert list_tickets(player_uid='10012', queue='payment')[1] == 1
        assert list_tickets(player_uid='10012', queue='technical')[1] == 0
        again = create_ticket('10012', '订单未到账', '订单ROUTE123456充值未到账', category='payment')
        assert again.ticket_id == first.ticket_id and again.reused
        get_ticket(first.ticket_id); list_tickets()
        model.assert_called_once()
    assert DemoTicketStore('other').get(first.ticket_id) is None


@pytest.mark.parametrize('returned', [decision(confidence=0.4), decision(needs_review=True), RuntimeError('offline')])
def test_uncertainty_and_model_failure_preserve_created_ticket_in_triage(store, returned):
    kwargs = {'side_effect': returned} if isinstance(returned, Exception) else {'return_value': returned}
    with patch.object(routing, '_call_classifier', **kwargs):
        ticket = create_ticket('10012', '咨询', '一个新的不明确的问题')
    assert ticket.ticket_id and ticket.status == 'processing'
    assert ticket.routing['status'] == 'needs_review'
    assert ticket.routing['assignee_id'] is None
    assert list_tickets(player_uid='10012', queue='unassigned')[1] == 1


def test_schema_rejects_arbitrary_assignees_categories_and_nonfinite_confidence():
    for values in [{'category': 'hacker'}, {'confidence': float('nan')},
                   {'confidence': 1.1}, {'needs_review': 'false'}, {'assignee_id': 'admin'}]:
        payload = decision().model_dump() | values
        with pytest.raises(ValidationError):
            routing.RoutingDecision.model_validate(payload)


def test_legacy_ticket_reads_do_not_call_classifier(store):
    with patch.object(routing, '_call_classifier') as model:
        tickets, _ = list_tickets(queue='unassigned')
        assert tickets and all(t.routing is None for t in tickets)
        model.assert_not_called()


def test_assignment_write_failure_does_not_fail_creation(store):
    with patch.object(routing, '_call_classifier', return_value=decision()), \
         patch('app.repositories.database.save_ticket_routing', side_effect=RuntimeError('disk')):
        ticket = create_ticket('10012', '新充值订单', '订单WRITE123456充值未到账', category='payment')
    assert ticket.ticket_id and store.get(ticket.ticket_id)
    assert ticket.routing is None


@pytest.mark.asyncio
async def test_queues_authorization_filtering_and_manual_assignment(store):
    from app.api.v1.ticket import router
    from app.api.deps import require_reviewer_token
    ticket = store.create('10012', '人工确认', '无法确定主诉')
    app = FastAPI(); app.include_router(router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
        assert (await client.get('/ticket/queues')).status_code in (401, 403)
        app.dependency_overrides[require_reviewer_token] = lambda: 'reviewer'
        assert len((await client.get('/ticket/queues')).json()['teams']) == 6
        result = await client.post(f'/ticket/admin/{ticket.ticket_id}/assign', json={'category': 'technical'})
        assert result.status_code == 200
        assert result.json()['routing']['method'] == 'manual'
        assert (await client.get('/ticket/admin/list?queue=technical')).json()['total'] == 1
        assert (await client.get('/ticket/admin/list?queue=nonexistent')).status_code == 422
        assert (await client.post(f'/ticket/admin/{ticket.ticket_id}/assign', json={'category': 'root'})).status_code == 422
