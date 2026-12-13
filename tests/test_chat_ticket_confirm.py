"""确认创建工单时的失败响应。"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from app.api.deps import CurrentPlayer
from app.api.v1.chat import TicketConfirmRequest, confirm_ticket_offer


@pytest.mark.asyncio
async def test_confirm_ticket_reports_database_failure():
    checkpoint = SimpleNamespace(checkpoint={"channel_values": {
        "ticket_offer": {"issue_type": "payment", "summary": "未到账"},
        "tool_calls": [],
    }})
    checkpointer = SimpleNamespace(aget_tuple=AsyncMock(return_value=checkpoint))
    append_reply = AsyncMock()
    append_state = AsyncMock()

    with patch("app.api.v1.chat.get_checkpointer", new=AsyncMock(return_value=checkpointer)), \
         patch("app.core.checkpoint_helper.append_agent_reply", new=append_reply), \
         patch("app.core.checkpoint_helper.append_session_messages", new=append_state), \
         patch("app.services.ticket_service.create_ticket_core", return_value={
             "status": "failed", "error": "工单创建失败，请稍后重试。",
         }):
        response = await confirm_ticket_offer(
            TicketConfirmRequest(session_id="player-1_session", confirmed=True),
            CurrentPlayer(user_id="player-1"),
        )

    assert response.status == "failed"
    assert response.ticket_id is None
    assert response.estimated_response is None
    assert "创建失败" in append_reply.await_args.args[1]
    # 建单前先消费待确认状态，失败后恢复，允许玩家再次确认
    assert append_state.await_args.kwargs["extra_state"] == {"ticket_offer": None}
    assert append_reply.await_args.kwargs["ticket_offer"] == {"issue_type": "payment", "summary": "未到账"}


@pytest.mark.asyncio
async def test_confirm_reuses_ticket_created_after_offer(tmp_path, monkeypatch):
    from app.services.demo_tickets import DemoTicketStore, ticket_visitor
    monkeypatch.setenv('DEMO_TICKET_DB_PATH', str(tmp_path / 'confirm.sqlite3'))
    checkpoint = SimpleNamespace(checkpoint={'channel_values': {
        'ticket_offer': {'issue_type': 'bug', 'summary': '进入副本后闪退'}, 'tool_calls': []}})
    store = DemoTicketStore('confirm-race-visitor')
    existing = store.create('10003', '副本闪退', '进入副本后闪退', category='bug')
    token = ticket_visitor.set('confirm-race-visitor')
    append_reply = AsyncMock()
    try:
        with patch('app.api.v1.chat.get_checkpointer', new=AsyncMock(return_value=SimpleNamespace(aget_tuple=AsyncMock(return_value=checkpoint)))), \
             patch('app.core.checkpoint_helper.append_agent_reply', new=append_reply), \
             patch('app.core.checkpoint_helper.append_session_messages', new=AsyncMock()):
            response = await confirm_ticket_offer(TicketConfirmRequest(session_id='10003_confirm-race', confirmed=True), CurrentPlayer(user_id='10003'))
        assert response.status == 'existing' and response.ticket_id == existing.ticket_id
        assert '加急' in response.message and '加急' in append_reply.await_args.args[1]
        assert store.list(player_uid='10003')[1] == 3
        assert store.get(existing.ticket_id).followup_count == 1
    finally:
        ticket_visitor.reset(token)
