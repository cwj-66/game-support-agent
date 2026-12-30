"""对话 API：发送消息、历史、SSE 流式。

所有修改会话状态的入口都按「鉴权与归属 → 频率限制 → 会话锁 → 幂等 → 容量排队（仅模型调用）」执行。
"""

import hashlib
import json
import logging
import time
from datetime import datetime, timezone
from typing import AsyncIterator, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from langchain_core.messages import HumanMessage, AIMessage

from app.core.blocking import run_blocking
from app.core.exceptions import AgentExecutionException, AppException, SessionNotFoundException
from app.api.deps import CurrentPlayer, get_current_player, require_session_owner
from app.models.chat import (
    ChatRequest,
    ChatResponse,
    ChatHistoryResponse,
    ChatHistoryItem,
    TicketOffer,
    HumanOffer,
)
from agent.graph import run_agent, stream_agent_events
from agent.checkpointer import get_checkpointer
from app.services.admission import AdmissionTicket
from app.services.idempotency import load_result, save_result, valid_request_id
from app.services.pending_store import get_pending
from app.services.execution_trace import public_execution_trace, public_knowledge_evidence
from app.services.improvements import record, record_missing_evidence
from app.services.human_chat import (
    IDLE_CLOSED,
    IDLE_WARNING,
    append_user_message,
    append_agent_message,
    enter_human_mode,
    close_human_session,
    get_channel_values,
    human_closed,
    idle_deadline,
    idle_notice,
    is_human_mode,
    is_system_event,
    require_handoff,
    sync_pending,
    visible_messages,
)
from app.services.rate_limit import enforce_chat_rate
from app.services.visitor_quota import reserve_chat_quota
from app.services.session_lock import (
    acquire_session_lock,
    clear_cancel,
    request_cancel,
    session_guard,
    try_session_lock,
)
from app.services.turn_runner import StreamTurn, execute_with_deadline, sse, to_app_exception

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/chat", tags=["对话"])

_END_WAIT_SECONDS = 8  # 结束对话时等待进行中的问答退出的上限
_SSE_HEADERS = {"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"}


def _normalize_response(
    final_response: str,
    ticket_offer: dict | None = None,
    human_offer: dict | None = None,
) -> str:
    """空回复时返回委婉兜底文案，避免前端显示「（无回复内容）」"""
    text = (final_response or "").strip()
    if text:
        return text
    if human_offer:
        return (
            "这个问题我处理不了，需要转人工客服吗？"
        )
    if ticket_offer:
        return (
            "需要为这个问题创建工单吗？"
        )
    return "抱歉，这次没有答上来，请换个说法再问一次。"


async def _human_mode_active(session_id: str) -> bool:
    return await is_human_mode(session_id)


async def _restore_pending(session_id: str) -> dict | None:
    """在会话锁内复核 checkpoint，避免恢复已经结束的接待。"""
    return await sync_pending(session_id, await _load_channel_values(session_id))


def _message_scope(request: ChatRequest, endpoint: str) -> str:
    if request.human_mode or request.handoff_id:
        return f"human-message:{request.session_id}:{request.handoff_id or ''}"
    return f"chat-{endpoint}:{request.session_id}"


async def _load_chat_result(scope: str, request_id: str | None, request: ChatRequest) -> dict | None:
    cached = await load_result(scope, request_id)
    if cached and cached.get("status") == "human_chat":
        # 幂等缓存的寿命可能长于一次接待，重放也必须核对当前目标。
        expected = request.handoff_id or (cached.get("metadata") or {}).get("handoff_id")
        await require_handoff(request.session_id, await _restore_pending(request.session_id), expected)
        fingerprint = cached.pop("_message_hash", None)
        if fingerprint and fingerprint != hashlib.sha256(request.message.encode()).hexdigest():
            raise AppException(409, "request_conflict", "请求 ID 已用于其他消息，请重新发送。")
    return cached


async def _save_chat_result(scope: str, request_id: str | None, request: ChatRequest, payload: dict) -> None:
    if payload.get("status") == "human_chat":
        payload = {**payload, "_message_hash": hashlib.sha256(request.message.encode()).hexdigest()}
    await save_result(scope, request_id, payload)


async def _human_target(request: ChatRequest) -> dict | None:
    """须在模型排队和建立 SSE 之前核对目标，避免接待结束后把私人消息发给模型。"""
    if await _human_mode_active(request.session_id):
        if not request.message.strip():
            raise HTTPException(status_code=422, detail="消息不能为空")
        pending = await _restore_pending(request.session_id)
        return await require_handoff(request.session_id, pending, request.handoff_id)
    if request.human_mode or request.handoff_id:
        raise human_closed()
    return None


async def _send_human_message(session_id: str, message: str, start: float, pending: dict) -> ChatResponse:
    """人工接待中：消息直接写入 checkpoint，不调用模型，不占全站问答名额。"""
    try:
        await append_user_message(session_id, message, pending)
    except Exception:
        logger.exception("human message append failed for %s", session_id)
        raise AgentExecutionException("人工接待消息发送失败，请稍后重试")
    return ChatResponse(
        session_id=session_id,
        status="human_chat",
        response="消息已发送，等待客服回复...",
        metadata={"execution_time_ms": int((time.perf_counter() - start) * 1000), "human_mode": True,
                  "handoff_id": pending.get("handoff_id")},
    )


def _build_chat_response(session_id: str, result: dict, start: float) -> ChatResponse:
    raw_ticket = result.get("ticket_offer")
    raw_human = result.get("human_offer")
    final_response = _normalize_response(
        result.get("final_response") or "",
        ticket_offer=raw_ticket if isinstance(raw_ticket, dict) else None,
        human_offer=raw_human if isinstance(raw_human, dict) else None,
    )
    ticket_offer_obj = None
    if raw_ticket and isinstance(raw_ticket, dict):
        ticket_offer_obj = TicketOffer(
            offer_id=raw_ticket.get("offer_id"),
            summary=raw_ticket.get("summary", ""),
            issue_type=raw_ticket.get("issue_type", "other"),
        )
    human_offer_obj = None
    if raw_human and isinstance(raw_human, dict):
        human_offer_obj = HumanOffer(offer_id=raw_human.get("offer_id"), summary=raw_human.get("summary", ""))
    return ChatResponse(
        session_id=session_id,
        response=final_response,
        sources=result.get("metadata", {}).get("sources"),
        ticket_offer=ticket_offer_obj,
        human_offer=human_offer_obj,
        metadata={
            "execution_time_ms": int((time.perf_counter() - start) * 1000),
            "execution_trace": public_execution_trace(result),
            "knowledge_evidence": public_knowledge_evidence(result.get("metadata")),
        },
    )


@router.post("/send", response_model=ChatResponse)
async def send_message(
    request: ChatRequest,
    http_request: Request,
    player: CurrentPlayer = Depends(get_current_player),
) -> ChatResponse:
    """
    发送对话消息（非流式）

    人工接待中：消息直接写入 checkpoint，不跑 Agent。
    正常模式：排队取得全站名额后跑完整 LangGraph，可能返回 ticket_offer / human_offer。
    """
    require_session_owner(request.session_id, player)
    await enforce_chat_rate(http_request)
    request_id = valid_request_id(request.client_request_id)
    scope = _message_scope(request, "send")
    start = time.perf_counter()

    async with session_guard(request.session_id) as guard:
        cached = await _load_chat_result(scope, request_id, request)
        if cached:
            return ChatResponse(**cached)

        pending = await _human_target(request)
        if pending:
            response = await _send_human_message(request.session_id, request.message, start, pending)
        else:
            ticket = AdmissionTicket()
            try:
                await ticket.wait(cancelled=lambda: guard.cancel_requested)
                await reserve_chat_quota(http_request, request.session_id, request_id)
                result = await execute_with_deadline(
                    run_agent(session_id=request.session_id, user_id=player.user_id, user_query=request.message),
                    guard,
                )
            except (AppException, HTTPException):
                raise
            except Exception as exc:
                logger.warning("agent turn failed for %s: %s", request.session_id, type(exc).__name__)
                raise to_app_exception(exc)
            finally:
                await ticket.release()
            response = _build_chat_response(request.session_id, result, start)
            record_missing_evidence(request.session_id, player.user_id, request.message, response.model_dump())

        await _save_chat_result(scope, request_id, request, response.model_dump())
        return response


@router.get("/history/{session_id}", response_model=ChatHistoryResponse)
async def get_chat_history(
    session_id: str,
    player: CurrentPlayer = Depends(get_current_player),
) -> ChatHistoryResponse:
    """从 LangGraph checkpointer 读取对话历史（只读，不加会话锁）"""
    require_session_owner(session_id, player)
    checkpointer = await get_checkpointer()
    config = {
        "configurable": {
            "thread_id": session_id,
            "checkpoint_ns": "game_support_agent",
        }
    }

    checkpoint_tuple = await checkpointer.aget_tuple(config)
    if checkpoint_tuple is None:
        config_no_ns = {"configurable": {"thread_id": session_id}}
        checkpoint_tuple = await checkpointer.aget_tuple(config_no_ns)

    if not checkpoint_tuple:
        raise SessionNotFoundException(session_id)

    channel_values = checkpoint_tuple.checkpoint.get("channel_values", {})
    raw_messages = visible_messages(channel_values)
    checkpoint_ts = checkpoint_tuple.checkpoint.get("ts") or datetime.now().isoformat()

    items: list[ChatHistoryItem] = []
    for msg in raw_messages:
        if isinstance(msg, HumanMessage):
            role = "user"
        elif isinstance(msg, AIMessage):
            role = "assistant"
        else:
            continue

        is_human = isinstance(msg, AIMessage) and bool(
            (msg.additional_kwargs or {}).get("human_source")
        )
        items.append(
            ChatHistoryItem(
                id=msg.id,
                role=role,
                content=msg.content if isinstance(msg.content, str) else str(msg.content),
                timestamp=(msg.additional_kwargs or {}).get("timestamp") or checkpoint_ts,
                is_human=is_human,
                is_system=is_system_event(msg),
            )
        )

    return ChatHistoryResponse(
        session_id=session_id,
        human_active=bool(channel_values.get("human_mode")),
        messages=items,
        total=len(items),
    )


async def _poll_handoff(session_id: str) -> tuple[dict, dict | None]:
    """平时只读。队列丢失、预警或到期时取得写锁，复核当前接待再提交变更。"""
    values = await _load_channel_values(session_id)
    indexed = await get_pending(session_id)
    payload = (values.get("human_session") or indexed) if values.get("human_mode") else None
    needs_sync = payload != indexed or (values.get("human_mode") and not (payload or {}).get("handoff_id"))
    if not needs_sync and not idle_notice(payload, datetime.now(timezone.utc)):
        return values, payload

    guard = await try_session_lock(session_id)
    if guard is None:
        return values, payload
    try:
        values = await _load_channel_values(session_id)
        payload = await sync_pending(session_id, values)
        notice = idle_notice(payload, datetime.now(timezone.utc))
        if notice == IDLE_CLOSED:
            await close_human_session(session_id, notice=notice)
            payload = None
        elif notice == IDLE_WARNING:
            await append_agent_message(session_id, notice, payload, system=True)
        if notice:
            values = await _load_channel_values(session_id)
        return values, payload
    finally:
        await guard.release()


@router.get("/reply/{session_id}")
async def get_human_reply(
    session_id: str,
    player: CurrentPlayer = Depends(get_current_player),
):
    """返回当前接待状态和最近一条人工消息，转接提示会隔开上一轮的回复。"""
    require_session_owner(session_id, player)
    values, payload = await _poll_handoff(session_id)
    messages = visible_messages(values)
    deadline = idle_deadline(payload)
    result = {
        "status": "pending",
        "latest_message_id": messages[-1].id if messages else None,
        "human_active": bool(values.get("human_mode")),
        "handoff_id": (payload or {}).get("handoff_id"),
        "joined": bool(payload and (payload.get("joined") or payload.get("last_agent_at"))),
        "idle_deadline": deadline.isoformat() if deadline else None,
    }
    for msg in reversed(messages):
        if isinstance(msg, AIMessage):
            if (msg.additional_kwargs or {}).get("human_source"):
                result.update(status="completed", reply=str(msg.content))
            break
    return result


def _sse_response(body: AsyncIterator[str]) -> StreamingResponse:
    return StreamingResponse(body, media_type="text/event-stream", headers=_SSE_HEADERS)


async def _single_event(payload: dict) -> AsyncIterator[str]:
    yield sse(payload)


@router.post("/stream")
async def stream_chat(
    request: ChatRequest,
    http_request: Request,
    player: CurrentPlayer = Depends(get_current_player),
):
    """流式对话（SSE）。

    频率超限（429）、会话正忙（409）、队列已满（503）在建立流之前以 HTTP 状态返回；
    已入队的请求在流内收到 queue 事件和心跳，入场后才推送执行步骤。
    """
    require_session_owner(request.session_id, player)
    await enforce_chat_rate(http_request)
    request_id = valid_request_id(request.client_request_id)
    scope = _message_scope(request, "stream")
    session_id = request.session_id

    guard = await acquire_session_lock(session_id)
    ticket: Optional[AdmissionTicket] = None
    try:
        cached = await _load_chat_result(scope, request_id, request)
        pending = None
        if cached is None:
            pending = await _human_target(request)
            if not pending:
                ticket = AdmissionTicket()
                await ticket.attempt()
                await reserve_chat_quota(http_request, session_id, request_id)
    except BaseException:
        if ticket is not None:
            await ticket.release()
        await guard.release()
        raise

    if cached is not None:
        await guard.release()
        return _sse_response(_single_event({"type": "done", **cached}))

    async def direct() -> dict:
        result = await _send_human_message(session_id, request.message, time.perf_counter(), pending)
        return {"type": "done", **result.model_dump()}

    async def finish(payload: dict) -> None:
        await _save_chat_result(scope, request_id, request, payload)
        if not pending:
            record_missing_evidence(session_id, player.user_id, request.message, payload)

    turn = StreamTurn(
        guard,
        ticket,
        agent_events=lambda: stream_agent_events(session_id, player.user_id, request.message),
        direct=direct,
        on_done=finish,
    )
    turn.arm_watchdog()
    return _sse_response(turn.events())


class TicketConfirmRequest(BaseModel):
    session_id: str
    confirmed: bool
    offer_id: str | None = Field(default=None, max_length=64)
    client_request_id: Optional[str] = Field(default=None, max_length=64)


class TicketConfirmResponse(BaseModel):
    status: str
    message: str | None = None
    ticket_id: str | None = None
    estimated_response: str | None = None
    issue_type: str | None = None
    summary: str | None = None


async def _load_channel_values(session_id: str) -> dict:
    from app.core.checkpoint_helper import graph_config

    checkpointer = await get_checkpointer()
    checkpoint_tuple = await checkpointer.aget_tuple(graph_config(session_id))
    if checkpoint_tuple is None:
        checkpoint_tuple = await checkpointer.aget_tuple(
            {"configurable": {"thread_id": session_id}}
        )
    if checkpoint_tuple is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    return checkpoint_tuple.checkpoint.get("channel_values", {})


async def _confirm_ticket(request: TicketConfirmRequest, player: CurrentPlayer) -> TicketConfirmResponse:
    from app.core.checkpoint_helper import append_agent_reply

    channel_values = await _load_channel_values(request.session_id)
    ticket_offer = channel_values.get("ticket_offer")
    if channel_values.get("human_mode") or not ticket_offer or request.offer_id != ticket_offer.get("offer_id"):
        raise HTTPException(status_code=400, detail="无待确认的工单请求")

    if not request.confirmed:
        await append_agent_reply(
            request.session_id,
            "好的，已取消工单创建。如需帮助随时告知。",
            ticket_offer=None,
        )
        return TicketConfirmResponse(status="cancelled")

    # 保留确认卡直至建单成功。若写 checkpoint 中断，按提议 ID 找回同一张工单。
    from app.services.ticket_service import create_ticket_core
    offer_key = ticket_offer.get("offer_id") or valid_request_id(request.client_request_id)
    result = await run_blocking(
        create_ticket_core,
        user_id=player.user_id,
        issue_type=ticket_offer.get("issue_type", "other"),
        description=ticket_offer.get("summary", ""),
        request_key=f"confirm:{request.session_id}:{offer_key}" if offer_key else None,
    )
    created = result.get("status") == "submitted" and bool(result.get("ticket_id"))
    existing = result.get('status') == 'existing' and bool(result.get('ticket_id'))
    ticket_id = result.get("ticket_id") if created or existing else None
    estimated = result.get("estimated_response") if created else None

    tool_calls = channel_values.get("tool_calls", [])
    if ticket_id and tool_calls:
        try:
            from app.repositories.database import update_ticket
            from agent.tools import simplify_tool_context
            await run_blocking(
                update_ticket,
                ticket_id,
                tool_context=json.dumps(simplify_tool_context(tool_calls), ensure_ascii=False),
            )
        except Exception:
            logger.warning("failed to attach tool context to ticket %s", ticket_id)

    if ticket_id:
        await append_agent_reply(
            request.session_id,
            result['message'] if existing else f"✅ 工单已创建！工单号：{ticket_id}，预计处理时间：{estimated}",
            ticket_id=ticket_id,
            ticket_offer=None,
        )
    else:
        await append_agent_reply(request.session_id, "工单创建失败，请稍后重试。", ticket_offer=ticket_offer)

    return TicketConfirmResponse(
        status="existing" if existing else ("created" if created else "failed"),
        message=result.get('message'),
        ticket_id=ticket_id,
        estimated_response=estimated,
        issue_type=ticket_offer.get("issue_type"),
        summary=ticket_offer.get("summary"),
    )


@router.post("/ticket-confirm", response_model=TicketConfirmResponse)
async def confirm_ticket_offer(
    request: TicketConfirmRequest,
    player: CurrentPlayer = Depends(get_current_player),
) -> TicketConfirmResponse:
    """处理工单创建确认（玩家点「是/否」）；同一请求 ID 重试返回首次结果，不会重复建单。"""
    require_session_owner(request.session_id, player)
    request_id = valid_request_id(request.client_request_id)
    scope = f"ticket-confirm:{request.session_id}:{request.offer_id or ''}:{request.confirmed}"
    async with session_guard(request.session_id):
        cached = await load_result(scope, request_id)
        if cached:
            return TicketConfirmResponse(**cached)
        response = await _confirm_ticket(request, player)
        if response.status != "failed":
            await save_result(scope, request_id, response.model_dump())
        return response


class HumanConfirmRequest(BaseModel):
    session_id: str
    confirmed: bool
    offer_id: str | None = Field(default=None, max_length=64)
    client_request_id: Optional[str] = Field(default=None, max_length=64)


class HumanConfirmResponse(BaseModel):
    status: str  # entered / cancelled
    summary: str | None = None
    handoff_id: str | None = None


class HumanRequest(BaseModel):
    session_id: str = Field(min_length=1, max_length=64)
    message: str = Field(min_length=1, max_length=2000)
    client_request_id: str | None = Field(default=None, max_length=64)


@router.post("/human-request", response_model=HumanConfirmResponse)
async def request_human(
    request: HumanRequest,
    http_request: Request,
    player: CurrentPlayer = Depends(get_current_player),
) -> HumanConfirmResponse:
    """玩家主动转接，保留上下文并附上本次问题，不调用模型。"""
    sid = request.session_id
    require_session_owner(sid, player)
    question = request.message.strip()
    if not question:
        raise HTTPException(status_code=422, detail="请填写需要人工处理的问题")
    await enforce_chat_rate(http_request)
    request_id = valid_request_id(request.client_request_id)
    scope = f"human-request:{sid}"
    async with session_guard(sid):
        cached = await load_result(scope, request_id)
        if cached:
            await require_handoff(sid, await _restore_pending(sid), cached.get("handoff_id"))
            if cached.get("summary") != question:
                raise AppException(409, "request_conflict", "请求 ID 已用于其他问题，请重新发送。")
            return HumanConfirmResponse(**cached)
        values = await get_channel_values(sid)
        if values.get("human_mode"):
            current = await sync_pending(sid, values)
            if idle_notice(current, datetime.now(timezone.utc)) != IDLE_CLOSED:
                raise AppException(409, "human_active", "当前会话已转人工，请继续会话。")
            await close_human_session(sid, notice=IDLE_CLOSED)
        payload = await enter_human_mode(sid, values, player.user_id, direct_message=question)
        response = HumanConfirmResponse(status="entered", summary=question, handoff_id=payload["handoff_id"])
        await save_result(scope, request_id, response.model_dump())
        return response


@router.post("/human-confirm", response_model=HumanConfirmResponse)
async def confirm_human_offer(
    request: HumanConfirmRequest,
    player: CurrentPlayer = Depends(get_current_player),
) -> HumanConfirmResponse:
    """
    处理转人工确认（玩家点「是/否」）

    confirmed=True  → 进入人工接待，登记 pending，客服可见线程对话
    confirmed=False → 取消，无事发生
    """
    require_session_owner(request.session_id, player)
    from app.core.checkpoint_helper import append_agent_reply

    request_id = valid_request_id(request.client_request_id)
    scope = f"human-confirm:{request.session_id}:{request.offer_id or ''}:{request.confirmed}"
    async with session_guard(request.session_id):
        cached = await load_result(scope, request_id)
        if cached:
            if cached.get("status") == "entered":
                await require_handoff(request.session_id, await _restore_pending(request.session_id),
                                      cached.get("handoff_id") or request.offer_id)
            return HumanConfirmResponse(**cached)

        channel_values = await _load_channel_values(request.session_id)
        human_offer = channel_values.get("human_offer")
        if channel_values.get("human_mode") or not human_offer or request.offer_id != human_offer.get("offer_id"):
            raise HTTPException(status_code=400, detail="无待确认的转人工请求")

        if not request.confirmed:
            await append_agent_reply(
                request.session_id,
                "好的，已取消转人工。如需帮助随时告知。",
                human_offer=None,
            )
            response = HumanConfirmResponse(status="cancelled")
        else:
            payload = await enter_human_mode(request.session_id, channel_values, player.user_id)
            await record("handoff", request.session_id, player.user_id,
                         human_offer.get("question") or human_offer.get("summary") or channel_values.get("user_query", ""),
                         channel_values.get("final_response") or "", channel_values.get("messages"))
            response = HumanConfirmResponse(
                status="entered", summary=human_offer.get("summary"), handoff_id=payload["handoff_id"],
            )
        await save_result(scope, request_id, response.model_dump())
        return response


class FeedbackRequest(BaseModel):
    session_id: str


class FeedbackResponse(BaseModel):
    status: str = "recorded"
    human_offer: HumanOffer | None = None


@router.post("/feedback", response_model=FeedbackResponse)
async def report_unsolved(body: FeedbackRequest, player: CurrentPlayer = Depends(get_current_player)) -> FeedbackResponse:
    """玩家点「没解决」：记下最近一轮问答，并给出转人工选项。问答内容取自服务端会话，不采用前端传值。"""
    require_session_owner(body.session_id, player)
    from uuid import uuid4
    from app.core.checkpoint_helper import append_session_messages

    async with session_guard(body.session_id):
        values = await _load_channel_values(body.session_id)
        question = values.get("user_query") or ""
        if values.get("human_mode") or not question or not values.get("final_response"):
            raise HTTPException(status_code=409, detail="现在没有可以反馈的回答")
        if not await record("feedback", body.session_id, player.user_id, question,
                            values["final_response"], values.get("messages")):
            raise HTTPException(status_code=503, detail="反馈没有提交成功，请稍后再试")
        if values.get("ticket_offer"):
            return FeedbackResponse()
        previous = values.get("human_offer")
        offer = previous or {"offer_id": uuid4().hex, "summary": question, "question": question}
        offer = {**offer, "from_feedback": True}
        # 只登记转人工选项，不追加消息：客服和模型看到的仍是 AI 原来的回答。
        if offer != previous:
            await append_session_messages(body.session_id, [], {"human_offer": offer})
        return FeedbackResponse(human_offer=HumanOffer(offer_id=offer["offer_id"], summary=offer["summary"]))


class EndConversationRequest(BaseModel):
    session_id: str
    handoff_id: str | None = Field(default=None, min_length=1, max_length=64)


@router.post("/end")
async def end_conversation(body: EndConversationRequest, player: CurrentPlayer = Depends(get_current_player)):
    """结束对话：通知本会话进行中的问答退出，取得会话锁后再关闭人工接待。"""
    require_session_owner(body.session_id, player)
    if body.handoff_id:
        # 晚到的上一轮「结束」不能取消下一轮进行中的模型请求或人工接待。
        async with session_guard(body.session_id, wait_seconds=_END_WAIT_SECONDS):
            values = await get_channel_values(body.session_id)
            pending = await sync_pending(body.session_id, values)
            if pending:
                if body.handoff_id != pending.get("handoff_id"):
                    raise human_closed()
                await close_human_session(body.session_id)
        return {"status": "ended", "session_id": body.session_id}
    await request_cancel(body.session_id)
    try:
        guard = await acquire_session_lock(body.session_id, wait_seconds=_END_WAIT_SECONDS)
    finally:
        await clear_cancel(body.session_id)
    try:
        if await _human_mode_active(body.session_id):
            await close_human_session(body.session_id)
        else:
            values = await get_channel_values(body.session_id)
            if values.get("ticket_offer") or values.get("human_offer") or values.get("final_response"):
                from app.core.checkpoint_helper import append_session_messages
                await append_session_messages(body.session_id, [], {
                    "ticket_offer": None, "human_offer": None, "final_response": None,
                })
    finally:
        await guard.release()
    return {"status": "ended", "session_id": body.session_id}
