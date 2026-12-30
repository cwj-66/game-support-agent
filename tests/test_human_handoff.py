"""人工接待 API 回归。实际 FastAPI 路由、LangGraph 和临时 SQLite，无网络或模型调用。"""

import asyncio
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from langchain_core.messages import AIMessage, HumanMessage
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver

from agent import checkpointer, graph
from app.api.deps import CurrentPlayer, get_current_player, require_reviewer_token
from app.api.v1 import chat, human
from app.core.checkpoint_helper import append_session_messages
from app.core.config import get_settings
from app.core.exceptions import AppException, app_exception_handler
from app.services import human_chat, session_store
from app.services.pending_store import add_pending, get_pending, remove_pending

pytestmark = pytest.mark.asyncio
SID = "10001_handoff"
OFFER = "offer-0001"
QUESTION = "充值未到账，想请客服核实"


@pytest.fixture
def clock(monkeypatch):
    class Clock(datetime):
        now_utc = datetime(2026, 1, 1, tzinfo=timezone.utc)

        @classmethod
        def now(cls, tz=None):
            return cls.now_utc.astimezone(tz)

        @classmethod
        def advance(cls, seconds):
            cls.now_utc += timedelta(seconds=seconds)

    for module in (chat, human, human_chat):
        monkeypatch.setattr(module, "datetime", Clock)
    return Clock


@pytest_asyncio.fixture
async def api(tmp_path, monkeypatch, clock):
    app = FastAPI()
    app.include_router(chat.router)
    app.include_router(human.router)
    app.add_exception_handler(AppException, app_exception_handler)
    app.dependency_overrides[get_current_player] = lambda: CurrentPlayer(user_id="10001")
    app.dependency_overrides[require_reviewer_token] = lambda: "reviewer"
    monkeypatch.setattr(chat, "record", AsyncMock(return_value=True))
    monkeypatch.setattr(session_store, "_connection_checked", True)
    monkeypatch.setattr(session_store, "_redis_available", False)
    monkeypatch.setattr(session_store, "_memory", {})
    monkeypatch.setattr(get_settings(), "HUMAN_USER_IDLE_SECONDS", 300)
    monkeypatch.setenv("DEMO_VISITOR_REQUIRED", "0")
    # Any attempt to pass a human message to a model instead of the reviewer must fail here.
    monkeypatch.setattr(chat, "run_agent", AsyncMock(return_value={"final_response": "unexpected"}))

    async def unexpected_stream(*args):
        yield {"type": "done", "response": "unexpected"}

    monkeypatch.setattr(chat, "stream_agent_events", unexpected_stream)
    monkeypatch.setattr(chat, "reserve_chat_quota", AsyncMock())
    async with AsyncSqliteSaver.from_conn_string(str(tmp_path / "handoff.sqlite")) as db:
        monkeypatch.setattr(checkpointer, "_saver", db)
        monkeypatch.setattr(graph, "_compiled_graph", graph.workflow.compile(checkpointer=db))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            yield client


async def seed_offer(kind, oid):
    await (await graph.get_graph()).aupdate_state(
        {"configurable": {"thread_id": SID}},
        {"messages": [HumanMessage(content=QUESTION), AIMessage(content="请确认")],
         "user_query": QUESTION, "user_id": "10001", f"{kind}_offer": {"offer_id": oid, "summary": "充值待核实"}},
        as_node="finish",
    )


async def offer(api, oid=OFFER):
    await seed_offer("human", oid)
    result = await api.post("/chat/human-confirm", json={
        "session_id": SID, "confirmed": True, "offer_id": oid, "client_request_id": oid,
    })
    assert result.status_code == 200, result.text
    return result.json()


async def review(api, reply="请您提供订单号", action="continue", key="reply-0001", oid=OFFER):
    return await api.post(f"/human/review/{SID}", json={
        "action": action, "reviewer_id": "reviewer", "reply": reply,
        "client_request_id": key, "handoff_id": oid,
    })


async def history(api):
    return (await api.get(f"/chat/history/{SID}")).json()


async def test_waiting_for_staff_is_not_player_idle(api, clock):
    await offer(api)
    clock.advance(310)
    queue = (await api.get("/human/pending")).json()
    assert queue["total"] == 1
    row = queue["items"][0]
    assert row["wait_time_seconds"] == 310
    assert row["idle_deadline"] is None and not row["joined"]
    assert row["player_uid"] == "10001"
    assert row["handoff_id"] == OFFER
    assert (await api.post(f"/human/join/{SID}")).is_success
    clock.advance(370)
    status = (await api.get(f"/chat/reply/{SID}")).json()
    assert status["human_active"] and status["joined"] and status["idle_deadline"] is None
    assert status["reply"] == "【系统提示】人工客服已接入"


async def test_wait_time_frozen_and_idle_only_after_reviewer_reply(api, clock):
    await offer(api)
    start = clock.now_utc
    clock.advance(35)
    await api.post(f"/human/join/{SID}")
    clock.advance(275)
    assert (await review(api)).is_success
    row = (await api.get("/human/pending")).json()["items"][0]
    assert row["created_at"] == start.isoformat()
    assert row["wait_time_seconds"] == 35
    assert row["idle_deadline"] == (clock.now_utc + timedelta(seconds=300)).isoformat()
    assert row["joined"] and row["last_agent_at"] == clock.now_utc.isoformat()
    assert (row["last_sender"], row["last_message"]) == ("staff", "请您提供订单号")
    clock.advance(245)
    for _ in range(2):
        assert (await api.get(f"/chat/reply/{SID}")).json()["reply"].startswith("【系统提示】还在吗")
    assert sum("还在吗" in msg["content"] for msg in (await history(api))["messages"]) == 1
    assert (await api.get("/human/pending")).json()["items"][0]["last_message"] == "请您提供订单号"
    sent = await api.post("/chat/send", json={"session_id": SID, "human_mode": True,
                                            "message": "我还在", "handoff_id": OFFER})
    assert sent.json()["status"] == "human_chat"
    clock.advance(400)
    row = (await api.get("/human/pending")).json()["items"][0]
    assert row["idle_deadline"] is None
    assert (row["last_sender"], row["last_message"]) == ("player", "我还在")
    assert (await api.get(f"/chat/reply/{SID}")).json()["human_active"]
    chat.reserve_chat_quota.assert_not_awaited()


@pytest.mark.parametrize("source", ["staff", "player", "send"])
async def test_custom_idle_timeout_closes_once_on_either_side(api, clock, monkeypatch, source):
    monkeypatch.setattr(get_settings(), "HUMAN_USER_IDLE_SECONDS", 25)
    await offer(api)
    clock.advance(1)
    await review(api)
    clock.advance(26)
    if source == "staff":
        assert (await api.get("/human/pending")).json()["total"] == 0
    elif source == "player":
        assert not (await api.get(f"/chat/reply/{SID}")).json()["human_active"]
    else:
        result = await api.post("/chat/send", json={"session_id": SID, "human_mode": True, "message": "过期"})
        assert result.status_code == 409 and result.json()["error_code"] == "human_closed"
    assert await get_pending(SID) is None
    assert not (await api.get(f"/chat/reply/{SID}")).json()["human_active"]
    entries = (await history(api))["messages"]
    assert sum("本次接待已结束" in item["content"] for item in entries) == 1


async def test_double_join_reply_retry_and_final_reply_are_not_duplicated(api, clock):
    await offer(api)
    joins = await asyncio.gather(*[api.post(f"/human/join/{SID}") for _ in range(2)])
    assert all(r.json()["success"] for r in joins)
    clock.advance(2)
    first, second = await asyncio.gather(review(api), review(api))
    assert first.json() == second.json()
    conflict = await review(api, "另一个回复")
    assert conflict.status_code == 409
    for _ in range(2):
        assert (await review(api, "已记录", "close", "close-0001")).is_success
    saved = await history(api)
    assert not saved["human_active"]
    assert [m["content"] for m in saved["messages"] if m["is_human"]] == [
        "【系统提示】人工客服已接入", "请您提供订单号", "已记录", "【系统提示】本次接待已结束",
    ]
    assert all(m["id"] for m in saved["messages"])
    assert [m["id"] for m in saved["messages"]] == [m["id"] for m in (await history(api))["messages"]]


async def test_redis_loss_restores_exact_handoff_without_duplicate_join(api, clock):
    await offer(api)
    await api.post(f"/human/join/{SID}")
    clock.advance(12)
    await review(api)
    before = await get_pending(SID)
    await remove_pending(SID)
    clock.advance(13)
    assert (await api.get(f"/chat/reply/{SID}")).json()["human_active"]
    assert (await get_pending(SID)) == before
    await api.post(f"/human/join/{SID}")
    assert sum("客服已接入" in item["content"] for item in (await history(api))["messages"]) == 1


@pytest.mark.parametrize("endpoint", ["send", "stream"])
async def test_human_message_never_falls_back_to_ai_after_closure(api, endpoint):
    await offer(api)
    await review(api, "", "close")
    result = await api.post(f"/chat/{endpoint}", json={
        "session_id": SID, "message": "待人工查证", "human_mode": True, "handoff_id": OFFER,
    })
    assert result.status_code == 409 and result.json()["error_code"] == "human_closed"
    chat.run_agent.assert_not_awaited()
    chat.reserve_chat_quota.assert_not_awaited()


async def test_old_handoff_cannot_write_to_or_end_new_handoff(api):
    await offer(api)
    await review(api, "", "close", "close-001")
    await offer(api, "offer-0002")
    before = (await history(api))["messages"]
    for result in [
        await api.post(f"/human/join/{SID}?handoff_id={OFFER}"),
        await review(api),
        await api.post("/chat/send", json={"session_id": SID, "message": "旧消息", "handoff_id": OFFER}),
        await api.post("/chat/end", json={"session_id": SID, "handoff_id": OFFER}),
    ]:
        assert result.status_code == 409 and result.json()["error_code"] == "human_closed"
    assert (await history(api))["messages"] == before
    assert (await get_pending(SID))["handoff_id"] == "offer-0002"


async def test_direct_handoff_without_model_and_player_end(api):
    data = {"session_id": SID, "message": QUESTION, "client_request_id": "direct-0001"}
    first = await api.post("/chat/human-request", json=data)
    assert first.status_code == 200, first.text
    assert first.json()["status"] == "entered"
    assert (await api.post("/chat/human-request", json=data)).json() == first.json()
    another = await api.post("/chat/human-request", json={**data, "client_request_id": "direct-0002"})
    assert another.status_code == 409 and another.json()["error_code"] == "human_active"
    handoff = first.json()["handoff_id"]
    row = (await api.get("/human/pending")).json()["items"][0]
    assert row["handoff_id"] == handoff and row["user_query"] == QUESTION and row["player_uid"] == "10001"
    assert [m["content"] for m in (await history(api))["messages"]] == [QUESTION, "【系统提示】正在转接人工客服"]
    assert await session_store.is_session_active(SID)
    assert (await api.post("/chat/end", json={"session_id": SID, "handoff_id": handoff})).is_success
    assert not (await history(api))["human_active"]
    assert (await api.get("/human/pending")).json()["total"] == 0
    chat.run_agent.assert_not_awaited()
    chat.reserve_chat_quota.assert_not_awaited()
    assert (await api.post("/chat/send", json={"session_id": SID, "message": "新的 AI 问题"})).is_success
    chat.run_agent.assert_awaited_once()


async def test_direct_handoff_checks_owner_length_and_rate(api, monkeypatch):
    path = "/chat/human-request"
    assert (await api.post(path, json={"session_id": "10002_other", "message": QUESTION})).status_code == 403
    for msg in ["   ", "a" * 2001]:
        assert (await api.post(path, json={"session_id": SID, "message": msg})).status_code == 422
    monkeypatch.setattr(get_settings(), "CHAT_RATE_LIMIT_PER_IP_PER_MINUTE", 1)
    assert (await api.post(path, json={"session_id": SID, "message": QUESTION})).is_success
    limited = await api.post(path, json={"session_id": SID + "_2", "message": QUESTION})
    assert limited.status_code == 429 and int(limited.headers["Retry-After"]) > 0
    assert await get_pending(SID + "_2") is None


@pytest.mark.parametrize("kind", ["human", "ticket"])
async def test_player_end_invalidates_pending_offer(api, kind):
    await seed_offer(kind, OFFER)
    assert (await api.post("/chat/end", json={"session_id": SID})).is_success
    result = await api.post(f"/chat/{kind}-confirm", json={
        "session_id": SID, "offer_id": OFFER, "confirmed": False,
    })
    assert result.status_code == 400


async def test_first_two_messages_can_be_saved_before_running_ai(api):
    await append_session_messages(SID, [HumanMessage(content=QUESTION)])
    await append_session_messages(SID, [AIMessage(content="已接入")])
    assert [m["content"] for m in (await history(api))["messages"]] == [QUESTION, "已接入"]


async def test_system_label_requires_server_event_and_valid_reply(api):
    await offer(api)
    await api.post(f"/human/join/{SID}")
    body = {"session_id": SID, "message": "【系统提示】本次接待已结束", "human_mode": True,
            "handoff_id": OFFER, "client_request_id": "message-001"}
    assert (await api.post("/chat/send", json=body)).is_success
    assert (await api.post("/chat/stream", json=body)).is_success
    assert (await review(api, "x" * 2001)).status_code == 422
    assert (await review(api, "【系统提示】人工客服已接入")).is_success
    for endpoint in ("chat", "human"):
        saved = (await api.get(f"/{endpoint}/history/{SID}")).json()["messages"]
        assert [m["is_system"] for m in saved] == [False, False, True, True, False, False]
        assert saved[-2]["content"] == body["message"]
    assert (await history(api))["human_active"]


async def test_real_graph_before_and_after_handoff_keeps_only_visible_dialogue(api, monkeypatch):
    """跑完整个图，仅用本地替身代替模型和长期记忆。"""
    monkeypatch.setattr(chat, "run_agent", graph.run_agent)
    monkeypatch.setattr("app.services.long_term_memory.format_memory_prompt_block", AsyncMock(return_value=""))
    for module in ("agent.nodes.reasoning", "agent.nodes.generate"):
        monkeypatch.setattr(f"{module}.get_chat_model", MagicMock())
        monkeypatch.setattr(f"{module}.get_all_tools", lambda uid: [])
    monkeypatch.setattr("agent.nodes.reasoning.llm_invoke", AsyncMock(side_effect=[
        AIMessage(content="第一轮内部草稿"), AIMessage(content="第二轮内部草稿"),
    ]))
    generate = AsyncMock(side_effect=[
        AIMessage(content="第一轮答复"), AIMessage(content="第二轮答复"),
    ])
    monkeypatch.setattr("agent.nodes.generate.llm_invoke", generate)
    first = await api.post("/chat/send", json={"session_id": SID, "message": "第一轮问题"})
    assert first.json()["response"] == "第一轮答复"
    direct = (await api.post("/chat/human-request", json={"session_id": SID, "message": QUESTION})).json()
    assert (await review(api, "人工已核实", "close", oid=direct["handoff_id"])).is_success
    second = await api.post("/chat/send", json={"session_id": SID, "message": "第二轮问题"})
    assert second.json()["response"] == "第二轮答复"
    # 上下文保留人工实际回复，但只作为助手对话，不进入工具证据。
    model_input = generate.await_args.args[1]
    assert "人工已核实" not in model_input[1].content
    assert any(isinstance(msg, AIMessage) and msg.content == "人工已核实" for msg in model_input)
    assert not any("【系统提示】" in str(msg.content) for msg in model_input)
    expected = ["第一轮问题", "第一轮答复", QUESTION, human_chat.TRANSFERRING,
                "人工已核实", human_chat.CLOSED, "第二轮问题", "第二轮答复"]
    for endpoint in ("chat", "human"):
        messages = (await api.get(f"/{endpoint}/history/{SID}")).json()["messages"]
        assert [m["content"] for m in messages] == expected


@pytest.mark.parametrize("direct", [True, False])
async def test_successful_old_requests_replayed_after_new_handoff_are_rejected(api, monkeypatch, direct):
    if direct:
        path = "/chat/human-request"
        data = {"session_id": SID, "message": QUESTION, "client_request_id": "direct-001"}
    else:
        path = "/chat/human-confirm"
        data = {"session_id": SID, "offer_id": OFFER, "confirmed": True, "client_request_id": "confirm-001"}
        await seed_offer("human", OFFER)
    first = (await api.post(path, json=data)).json()
    old_id = first["handoff_id"]
    old_message = {"session_id": SID, "handoff_id": old_id, "message": "旧问题", "client_request_id": "user-0001"}
    assert (await api.post("/chat/stream", json=old_message)).is_success
    assert (await review(api, oid=old_id)).is_success
    assert (await review(api, "", "close", key="close-0001", oid=old_id)).is_success
    second = await offer(api, "offer-0002")
    before = (await history(api))["messages"]
    monkeypatch.setattr(human, "handoff_summary", AsyncMock(return_value={}))
    monkeypatch.setattr(human, "reply_draft", AsyncMock(return_value="无效草稿"))
    monkeypatch.setattr(human, "reserve_chat_quota", AsyncMock())
    for response in [
        await api.post(path, json=data),
        await api.post("/chat/send", json=old_message),
        await api.post("/chat/stream", json=old_message),
        await review(api, oid=old_id),
        await review(api, "", "close", key="close-0001", oid=old_id),
        await api.post(f"/human/assist/{SID}?handoff_id={old_id}"),
        await api.post(f"/human/draft/{SID}?handoff_id={old_id}"),
        await api.get(f"/human/history/{SID}?handoff_id={old_id}"),
    ]:
        assert response.status_code == 409 and response.json()["error_code"] == "human_closed", response.text
    human.handoff_summary.assert_not_awaited()
    human.reply_draft.assert_not_awaited()
    human.reserve_chat_quota.assert_not_awaited()
    assert (await history(api))["messages"] == before
    # 不同接待可以使用相同的客户端请求 ID。
    assert (await review(api, reply="新接待的回复", oid=second["handoff_id"])).is_success
    assert (await history(api))["messages"][-1]["content"] == "新接待的回复"


async def test_replay_cannot_change_player_message(api):
    await offer(api)
    body = {"session_id": SID, "handoff_id": OFFER, "message": "第一条", "client_request_id": "repeat-01"}
    assert (await api.post("/chat/send", json=body)).is_success
    duplicate = await api.post("/chat/stream", json=body)
    assert duplicate.is_success and '"done"' in duplicate.text
    conflict = await api.post("/chat/stream", json={**body, "message": "另一条"})
    assert conflict.status_code == 409 and conflict.json()["error_code"] == "request_conflict"
    items = (await history(api))["messages"]
    assert sum(m["content"] == "第一条" for m in items) == 1
    assert all(m["content"] != "另一条" for m in items)


async def test_checkpoint_failure_does_not_mutate_queue_or_duplicate_final_message(api, monkeypatch):
    await offer(api)
    before = await get_pending(SID)
    with monkeypatch.context() as m:
        m.setattr(human_chat, "append_session_messages", AsyncMock(side_effect=RuntimeError("write failed")))
        with pytest.raises(RuntimeError, match="write failed"):
            await review(api, "最终答复", "close")
    assert (await get_pending(SID)) == before
    assert (await history(api))["human_active"]
    assert (await review(api, "最终答复", "close")).is_success
    assert sum(m["content"] == "最终答复" for m in (await history(api))["messages"]) == 1


async def test_ghost_queue_cannot_resurrect_closed_handoff(api):
    await offer(api)
    stale = await get_pending(SID)
    assert (await review(api, "", "close")).is_success
    await add_pending(SID, stale)
    assert (await api.get(f"/chat/reply/{SID}")).json()["human_active"] is False
    assert await get_pending(SID) is None
    assert (await api.post(f"/human/join/{SID}?handoff_id={OFFER}")).status_code == 409


async def test_poll_cursor_matches_last_public_message_including_final_notice(api):
    async def cursor():
        result = (await api.get(f"/chat/reply/{SID}")).json()
        latest = (await history(api))["messages"][-1]
        assert result["latest_message_id"] == latest["id"]
        return result["latest_message_id"]

    assert (await api.get(f"/chat/reply/{SID}")).status_code == 404
    await offer(api)
    first = await cursor()
    assert first and await cursor() == first
    await api.post(f"/human/join/{SID}")
    joined = await cursor()
    assert joined != first
    assert (await review(api)).is_success
    response = await cursor()
    assert response != joined
    assert (await review(api, "处理完毕", "close", "close-013")).is_success
    assert await cursor() != response


async def test_draft_and_staff_reply_track_the_last_real_message(api, monkeypatch):
    await offer(api)
    query = {"handoff_id": OFFER}
    path = f"/human/history/{SID}"
    draft = f"/human/draft/{SID}"
    start = (await api.get(path, params=query)).json()
    first = start["latest_message_id"]
    assert first and first == [m["id"] for m in start["messages"] if not m["is_system"]][-1]
    assert (await api.post(f"/human/join/{SID}", params=query)).is_success
    assert (await api.get(path, params=query)).json()["latest_message_id"] == first
    monkeypatch.setattr(human, "reserve_chat_quota", AsyncMock())
    monkeypatch.setattr(human, "reply_draft", AsyncMock(return_value="请提供订单编号"))
    request = {**query, "expected_message_id": first}
    assert (await api.post(draft, params=request)).json() == {
        "draft": "请提供订单编号", "latest_message_id": first,
    }
    follow = {"session_id": SID, "handoff_id": OFFER, "message": "找到了，是这一个", "client_request_id": "follow-up"}
    assert (await api.post("/chat/send", json=follow)).is_success
    second = (await api.get(path, params=query)).json()["latest_message_id"]
    assert second and first != second
    body = {**request, "reviewer_id": "reviewer", "reply": "请提供订单编号", "client_request_id": "stale-reply"}
    for response in (
        await api.post(draft, params=request),
        await api.post(f"/human/review/{SID}", json=body),
        await api.post(f"/human/review/{SID}", json={**body, "action": "close", "reply": None}),
    ):
        assert response.status_code == 409 and response.json()["error_code"] == "dialogue_changed"
    human.reserve_chat_quota.assert_awaited_once()
    human.reply_draft.assert_awaited_once()
    # 重试原请求可读回结果，不能因为本次成功写入推进了游标就报过期。
    updated = {**body, "reply": "已收到", "expected_message_id": second}
    for _ in range(2):
        assert (await api.post(f"/human/review/{SID}", json=updated)).is_success
    current = await history(api)
    assert current["human_active"]
    assert sum(m["content"] == "已收到" for m in current["messages"]) == 1


@pytest.mark.parametrize("source", ["player", "reviewer"])
async def test_draft_rechecks_conversation_after_slow_model(api, monkeypatch, source):
    await offer(api)
    monkeypatch.setattr(human, "reserve_chat_quota", AsyncMock())

    async def slow_answer(*args, **kwargs):
        if source == "player":
            result = await api.post("/chat/send", json={"session_id": SID, "handoff_id": OFFER,
                                    "message": "补充一条", "client_request_id": "new-message"})
        else:
            result = await review(api, "已回复")
        assert result.is_success
        return "原问题的回复"

    monkeypatch.setattr(human, "reply_draft", slow_answer)
    stale = await api.post(f"/human/draft/{SID}", params={"handoff_id": OFFER})
    assert stale.status_code == 409 and stale.json()["error_code"] == "dialogue_changed"
    assert all(m["content"] != "原问题的回复" for m in (await history(api))["messages"])


async def test_unsolved_feedback_carries_source_to_reviewer_without_changing_the_dialogue(api, monkeypatch):
    from app.services import assist
    from langchain_core.messages import ToolMessage
    question = "我现在的等级是多少，累计充值了多少钱？"
    answer = "45 级，累计充值 1280 元。"
    await (await graph.get_graph()).aupdate_state(
        {"configurable": {"thread_id": SID}},
        {"messages": [HumanMessage(content=question),
                      ToolMessage(content='{"level":45,"recharge_total":1280}', name="lookup_account", tool_call_id="a"),
                      AIMessage(content=answer)],
         "user_query": question, "final_response": answer, "user_id": "10001"}, as_node="finish",
    )
    response = await api.post("/chat/feedback", json={"session_id": SID})
    assert response.is_success, response.text
    oid = response.json()["human_offer"]["offer_id"]
    assert (await api.post("/chat/human-confirm", json={
        "session_id": SID, "offer_id": oid, "confirmed": True, "client_request_id": "confirm-new",
    })).is_success
    monkeypatch.setattr(human, "reserve_chat_quota", AsyncMock())
    ask = AsyncMock(side_effect=['{"issue":"核对账号资料","unverified":[]}', "已核对"])
    monkeypatch.setattr(assist, "_ask", ask)
    params = {"handoff_id": oid}
    summary = (await api.post(f"/human/assist/{SID}", params=params)).json()
    assert "45 级" in str(summary["verified"]) and "¥1,280" in str(summary["verified"])
    result = await api.post(f"/human/draft/{SID}", params=params)
    assert result.is_success and result.json()["draft"] == "已核对"
    for call in ask.await_args_list:
        assert "没解决" in call.args[1] and "¥1,280" in call.args[1].split("【对话】")[0]
    messages = (await api.get(f"/human/history/{SID}", params=params)).json()["messages"]
    assert [m["content"] for m in messages if not m["is_system"]] == [question, answer]
