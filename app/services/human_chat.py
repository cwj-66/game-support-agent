"""人工接待：通过 checkpoint 读写消息。"""

import logging
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage

from app.core.checkpoint_helper import append_session_messages, graph_config
from app.core.config import get_settings
from app.core.exceptions import AppException, CapacityUnavailableException
from app.services.pending_store import add_pending, get_pending, remove_pending
from app.services.session_store import touch_session

logger = logging.getLogger(__name__)
TRANSFERRING = "【系统提示】正在转接人工客服"
JOINED = "【系统提示】人工客服已接入"
CLOSED = "【系统提示】本次接待已结束"
IDLE_WARNING = "【系统提示】还在吗？长时间没有回复会结束接待"
IDLE_CLOSED = "【系统提示】长时间没有回复，本次接待已结束"
_LEGACY_NOTICES = {JOINED, CLOSED, IDLE_WARNING, IDLE_CLOSED, "【系统提示】还在吗？5 分钟内没有回复会结束接待"}


def is_system_event(message: BaseMessage) -> bool:
    """老记录只有正文及来源。新记录以服务端写入的标记为准。"""
    if not isinstance(message, AIMessage) or not isinstance(message.content, str):
        return False
    data = message.additional_kwargs or {}
    if "system_event" in data:
        return data["system_event"] is True
    if data.get("human_source"):
        return message.content in _LEGACY_NOTICES
    return message.content == TRANSFERRING


def visible_messages(values: dict) -> list[BaseMessage]:
    """两端只展示实际对话。推理与工具消息留在原始 checkpoint 中供模型使用。"""
    items = []
    legacy_answer = None
    for message in values.get("messages", []):
        data = message.additional_kwargs or {}
        if isinstance(message, HumanMessage) or data.get("human_source") or is_system_event(message):
            if legacy_answer:
                items.append(legacy_answer)
                legacy_answer = None
            items.append(message)
        elif isinstance(message, AIMessage) and not message.tool_calls and str(message.content).strip():
            if data.get("timestamp"):
                # generate 节点的公开回复有时间戳，覆盖本轮无时间戳的推理草稿。
                legacy_answer = None
                items.append(message)
            else:
                legacy_answer = message
    if legacy_answer and (values.get("node_trace") or [None])[-1] not in {"reasoning", "tool_exec"}:
        items.append(legacy_answer)
    return items


def parse_timestamp(value: str | None) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(value)
    except (ValueError, TypeError):
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def idle_deadline(payload: dict | None) -> datetime | None:
    """只在客服已回复并等待玩家答复时计时。排队、刚接入、等待客服都不计时。"""
    if not payload:
        return None
    last_agent = parse_timestamp(payload.get("last_agent_at"))
    last_user = parse_timestamp(payload.get("last_user_at"))
    if not last_agent or not payload.get("awaiting_player", not last_user or last_agent > last_user):
        return None
    return last_agent + timedelta(seconds=get_settings().HUMAN_USER_IDLE_SECONDS)


def idle_notice(payload: dict | None, now: datetime) -> str | None:
    deadline = idle_deadline(payload)
    if not deadline:
        return None
    remaining = (deadline - now).total_seconds()
    if remaining <= 0:
        return IDLE_CLOSED
    if remaining <= min(60, get_settings().HUMAN_USER_IDLE_SECONDS / 2) and not payload.get("idle_warned"):
        return IDLE_WARNING
    return None


def human_closed() -> AppException:
    return AppException(409, "human_closed", "本次接待已结束，请刷新会话后重试。")


async def get_channel_values(session_id: str) -> dict[str, Any]:
    """读取会话 checkpoint 中的 channel_values"""
    from agent.checkpointer import get_checkpointer

    checkpointer = await get_checkpointer()
    config = graph_config(session_id)
    checkpoint_tuple = await checkpointer.aget_tuple(config)
    if checkpoint_tuple is None:
        checkpoint_tuple = await checkpointer.aget_tuple(
            {"configurable": {"thread_id": session_id}}
        )
    if checkpoint_tuple is None:
        return {}
    return checkpoint_tuple.checkpoint.get("channel_values", {})


async def is_human_mode(session_id: str) -> bool:
    """会话是否处于人工接待中"""
    values = await get_channel_values(session_id)
    return bool(values.get("human_mode"))


async def sync_pending(session_id: str, values: dict) -> dict | None:
    """在会话锁内用 checkpoint 修复队列索引，兼容尚未保存接待快照的旧会话。"""
    indexed = await get_pending(session_id)
    if not values.get("human_mode"):
        if indexed:
            await remove_pending(session_id)
        return None
    payload = values.get("human_session") or indexed
    if not payload:
        now = datetime.now(timezone.utc).isoformat()
        payload = {"session_id": session_id, "user_id": values.get("user_id", ""),
                   "user_query": values.get("user_query", ""), "waiting_for": "human_chat",
                   "timestamp": now, "last_user_at": now}
    if not payload.get("handoff_id"):
        payload = {**payload, "handoff_id": uuid4().hex}
    if payload != indexed:
        await add_pending(session_id, payload)
    return payload


async def require_handoff(session_id: str, payload: dict | None, handoff_id: str | None) -> dict:
    """写入前在会话锁内核对本次接待，禁止晚到的请求串入下一次接待。"""
    if not payload or (handoff_id and payload.get("handoff_id") != handoff_id):
        raise human_closed()
    if idle_notice(payload, datetime.now(timezone.utc)) == IDLE_CLOSED:
        await close_human_session(session_id, notice=IDLE_CLOSED)
        raise human_closed()
    return payload


def _agent_message(text: str, timestamp: str, *, system: bool = False) -> AIMessage:
    return AIMessage(content=text, additional_kwargs={
        "human_source": True, "system_event": system, "timestamp": timestamp,
    })


async def _commit(
    session_id: str, messages: list[BaseMessage], payload: dict | None, **extra_state: Any,
) -> None:
    """消息和接待状态一次提交。Redis 只保存可从 checkpoint 恢复的队列索引。"""
    await touch_session(session_id)
    await append_session_messages(session_id, messages, extra_state={
        "session_id": session_id, "human_mode": payload is not None, "human_session": payload, **extra_state,
    })
    try:
        if payload is None:
            await remove_pending(session_id)
        else:
            await add_pending(session_id, payload)
    except CapacityUnavailableException:
        # 已写入的回复不能向发件人报发送失败。下次轮询或写入时会修复索引。
        logger.warning("human queue update deferred for %s", session_id)


def _preview(message: str) -> str:
    text = " ".join(message.split())
    return text[:119] + "…" if len(text) > 120 else text


async def append_user_message(session_id: str, message: str, payload: dict) -> None:
    now = datetime.now(timezone.utc).isoformat()
    await _commit(
        session_id, [HumanMessage(content=message, additional_kwargs={"timestamp": now})],
        {**payload, "last_user_at": now, "awaiting_player": False, "idle_warned": False,
         "last_message": _preview(message), "last_sender": "player"},
    )


async def append_agent_message(
    session_id: str, message: str, payload: dict, *, system: bool = False,
) -> None:
    now = datetime.now(timezone.utc).isoformat()
    updated = {**payload, "joined": True, "joined_at": payload.get("joined_at") or now}
    if not system:
        updated.update(last_agent_at=now, awaiting_player=True, idle_warned=False,
                       last_message=_preview(message), last_sender="staff")
    elif message == IDLE_WARNING:
        updated["idle_warned"] = True
    await _commit(session_id, [_agent_message(message, now, system=system)], updated)


async def enter_human_mode(
    session_id: str, values: dict, user_id: str, *, direct_message: str | None = None,
) -> dict[str, Any]:
    """直接申请时一并写入玩家问题。确认卡转接时沿用已经存在的玩家消息。"""
    offer = {} if direct_message else values.get("human_offer") or {}
    now = datetime.now(timezone.utc).isoformat()
    query = direct_message or values.get("user_query") or offer.get("question") or ""
    payload = {
        "session_id": session_id, "user_id": user_id, "user_query": query,
        "handoff_id": offer.get("offer_id") or uuid4().hex,
        "from_feedback": offer.get("from_feedback") is True,
        "summary": offer.get("summary") or query, "waiting_for": "human_chat",
        "timestamp": now, "last_user_at": now, "last_agent_at": None, "joined": False,
    }
    messages: list[BaseMessage] = []
    if direct_message:
        messages.append(HumanMessage(content=direct_message, additional_kwargs={"timestamp": now}))
    messages.append(AIMessage(content=TRANSFERRING, additional_kwargs={"timestamp": now, "system_event": True}))
    await _commit(session_id, messages, payload, user_id=user_id, user_query=query,
                  human_offer=None, ticket_offer=None, final_response=None)
    return payload


async def close_human_session(session_id: str, *, reply: str = "", notice: str = CLOSED) -> None:
    """最后回复、结束提示和状态一起提交，避免中断重试时重复发送。"""
    now = datetime.now(timezone.utc).isoformat()
    messages = [_agent_message(reply, now)] if reply else []
    messages.append(_agent_message(notice, now, system=True))
    await _commit(session_id, messages, None, human_offer=None, ticket_offer=None, final_response=None)


async def get_thread_messages(session_id: str) -> list[BaseMessage]:
    """获取线程完整短期对话"""
    values = await get_channel_values(session_id)
    return values.get("messages", [])
