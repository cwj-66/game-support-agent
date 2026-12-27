from unittest.mock import AsyncMock, MagicMock

import pytest

from app.api.deps import CurrentPlayer
from app.api.v1 import ticket
from app.core.exceptions import AppException
from app.models.ticket import TicketCreate
from app.services.demo_tickets import DemoTicketStore, ticket_visitor


@pytest.mark.asyncio
async def test_retry_after_agent_failure_keeps_ticket(tmp_path, monkeypatch):
    import agent.graph
    monkeypatch.setenv("DEMO_TICKET_DB_PATH", str(tmp_path / "tickets.sqlite"))
    monkeypatch.setattr(ticket, "enforce_chat_rate", AsyncMock())
    agent_call = AsyncMock(side_effect=[RuntimeError(), {"final_response": "ok"}])
    monkeypatch.setattr(agent.graph, "run_agent", agent_call)
    token = ticket_visitor.set("retry-test")
    try:
        args = (TicketCreate(title="test", description="ab"), None, CurrentPlayer(user_id="retry"), "retry-12345")
        with pytest.raises(AppException):
            await ticket.submit_ticket(*args)
        result = await ticket.submit_ticket(*args)
        rows, count = DemoTicketStore("retry-test").list(player_uid="retry")
        assert count == 1
        assert result["ticket_id"] == rows[0].ticket_id
        assert result["status"] == rows[0].status
    finally:
        ticket_visitor.reset(token)


def test_stale_edit_and_resolution_time(tmp_path, monkeypatch):
    monkeypatch.setenv("DEMO_TICKET_DB_PATH", str(tmp_path / "edit.sqlite"))
    store = DemoTicketStore("edit-test")
    item = store.create("test", "title", "body")
    first = store.update(item.ticket_id, status="resolved", expected_status="processing", agent_reply="first")
    assert store.update(item.ticket_id, status="processing", expected_status="processing") is None
    second = store.update(item.ticket_id, status="resolved", expected_status="resolved",
                          expected_reply="first", agent_reply="second")
    assert second.resolved_at == first.resolved_at
    assert store.update(item.ticket_id, expected_status="resolved", expected_reply="first", agent_reply="late") is None


@pytest.mark.asyncio
async def test_pending_recovery_and_idle_recheck(monkeypatch):
    from app.api.v1 import chat, human
    from app.services.pending_store import get_all_pending, remove_pending
    sid = "test_pending"
    monkeypatch.setattr(chat, "_load_channel_values", AsyncMock(return_value={"human_mode": True}))
    assert await chat._restore_pending(sid)
    assert sid in await get_all_pending()
    close = AsyncMock()
    monkeypatch.setattr(human, "close_human_session", close)
    monkeypatch.setattr(human, "append_agent_message", AsyncMock())
    await human._auto_close_idle_sessions([sid])
    close.assert_not_awaited()
    await remove_pending(sid)
    assert not await get_all_pending()


@pytest.mark.asyncio
async def test_stale_offer_cannot_consume_new_offer(monkeypatch):
    from fastapi import HTTPException
    from app.api.v1 import chat
    monkeypatch.setattr(chat, "_load_channel_values", AsyncMock(return_value={"ticket_offer": {"offer_id": "new"}}))
    request = chat.TicketConfirmRequest(session_id="test_session", confirmed=True, offer_id="old")
    with pytest.raises(HTTPException) as error:
        await chat.confirm_ticket_offer(request, CurrentPlayer(user_id="test"))
    assert error.value.status_code == 400


def test_invalid_explicit_key():
    from fastapi import HTTPException
    from app.services.idempotency import valid_request_id
    assert valid_request_id(None) is None
    with pytest.raises(HTTPException) as error:
        valid_request_id("short")
    assert error.value.status_code == 422


def test_mysql_confirmation_reuses_open_issue(monkeypatch):
    from app.repositories import database
    conn = MagicMock()
    cur = conn.__enter__.return_value.cursor.return_value.__enter__.return_value
    cur.fetchone.return_value = None
    cur.fetchall.return_value = [dict(ticket_id="TK-1", player_uid="test", title="充值",
                                      description="充值未到账", category="payment", status="processing")]
    monkeypatch.setattr(database, "get_mysql_conn", lambda: conn)
    result = database.create_ticket("test", "充值", "充值未到账", category="payment", request_key="test:offer")
    assert result.reused and result.ticket_id == "TK-1"
    statements = [call.args[0] for call in cur.execute.call_args_list]
    assert not any("INSERT INTO support_tickets" in sql for sql in statements)
    assert any("INSERT INTO ticket_requests" in sql for sql in statements)
