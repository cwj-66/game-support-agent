"""人工接待 API。"""

import logging
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import BaseModel, Field
from langchain_core.messages import AIMessage, HumanMessage

from app.api.deps import require_reviewer_token
from app.core.exceptions import AppException, HumanReviewNotPendingException
from app.services.idempotency import load_result, save_result, valid_request_id
from app.services.pending_store import (
    get_all_pending,
    get_pending,
)
from app.models.human_session import (
    HumanReplyResponse,
    PendingHumanSessionsResponse,
    PendingHumanSession,
    HumanSessionAction,
)
from app.services.human_chat import (
    IDLE_CLOSED,
    JOINED,
    append_agent_message,
    close_human_session,
    get_channel_values,
    human_closed,
    idle_deadline,
    idle_notice,
    is_system_event,
    parse_timestamp,
    require_handoff,
    sync_pending,
    visible_messages,
)
from app.services.assist import handoff_summary, reply_draft
from app.services.rate_limit import enforce_chat_rate
from app.services.session_lock import session_guard, try_session_lock
from app.services.visitor_quota import reserve_chat_quota

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/human", tags=["人工接待"])

_REVIEWER_LOCK_WAIT_SECONDS = 5  # 客服写入可稍等玩家的短写入完成


@router.get("/pending", response_model=PendingHumanSessionsResponse)
async def list_pending_sessions(
    _token: str = Depends(require_reviewer_token),
) -> PendingHumanSessionsResponse:
    """获取待接待会话列表"""
    pending = await get_all_pending()
    now = datetime.now(timezone.utc)

    expired = [sid for sid, row in pending.items() if idle_notice(row, now) == IDLE_CLOSED]
    if expired:
        await _auto_close_idle_sessions(expired)
        # 会话锁忙或玩家刚刚补充消息时保留当前会话，以最新索引为准。
        for sid in expired:
            current = await get_pending(sid)
            if current:
                pending[sid] = current
            else:
                pending.pop(sid, None)
    tasks: list[PendingHumanSession] = []
    for session_id, payload in pending.items():
        created_at = parse_timestamp(payload.get("timestamp")) or now
        joined_at = parse_timestamp(payload.get("joined_at"))
        joined = bool(payload.get("joined") or payload.get("last_agent_at"))
        wait_until = joined_at or (created_at if joined else now)
        deadline = idle_deadline(payload)
        tasks.append(PendingHumanSession(
            session_id=session_id,
            player_uid=payload.get("user_id"),
            handoff_id=payload.get("handoff_id"),
            joined=joined,
            idle_deadline=deadline.isoformat() if deadline else None,
            user_query=payload.get("user_query", ""),
            agent_response=payload.get("summary", ""),
            interrupt_reason="转人工",
            risk_level="high",
            created_at=created_at.isoformat(),
            wait_time_seconds=max(0, int((wait_until - created_at).total_seconds())),
            pending_content=payload.get("summary"),
            last_user_at=payload.get("last_user_at"),
            last_agent_at=payload.get("last_agent_at"),
            last_sender=payload.get("last_sender"),
            last_message=payload.get("last_message"),
        ))

    return PendingHumanSessionsResponse(total=len(tasks), items=tasks)


async def _auto_close_idle_sessions(session_ids: list[str]) -> None:
    """空闲超时：发送结束通知给玩家并清除接待状态；会话正在被写入时跳过，下次轮询再处理"""
    for sid in session_ids:
        guard = await try_session_lock(sid)
        if guard is None:
            continue
        try:
            pending = await get_pending(sid)
            if idle_notice(pending, datetime.now(timezone.utc)) != IDLE_CLOSED:
                continue
            current = await sync_pending(sid, await get_channel_values(sid))
            if idle_notice(current, datetime.now(timezone.utc)) == IDLE_CLOSED:
                await close_human_session(sid, notice=IDLE_CLOSED)
        except Exception:
            logger.warning("auto close idle session failed for %s", sid)
        finally:
            await guard.release()


class HumanReplyRequest(BaseModel):
    """客服发送消息请求"""
    reply: Optional[str] = Field(default=None, max_length=2000, description="客服回复内容（close 时可为空）")
    reviewer_id: str = Field(..., description="客服标识")
    handoff_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    expected_message_id: Optional[str] = Field(default=None, min_length=1, max_length=256)
    client_request_id: Optional[str] = Field(default=None, max_length=64)
    action: HumanSessionAction = Field(default="continue", description="接待操作: continue / close")


def _last_dialogue_id(messages: list) -> str | None:
    """只有玩家、助手和人工实际发言推进游标，接入与倒计时通知不影响草稿。"""
    return next((m.id for m in reversed(messages) if isinstance(m, (HumanMessage, AIMessage))
                 and not is_system_event(m) and str(m.content).strip()), None)


def _check_dialogue(values: dict, expected: str | None) -> str | None:
    current = _last_dialogue_id(visible_messages(values))
    if expected is not None and expected != current:
        raise AppException(409, "dialogue_changed", "对话有新消息，请核对后重试。")
    return current


@router.post("/review/{session_id}", response_model=HumanReplyResponse)
async def send_agent_message(
    session_id: str,
    body: HumanReplyRequest,
    _token: str = Depends(require_reviewer_token),
) -> HumanReplyResponse:
    """
    客服向玩家发送消息（支持多轮）

    - action=continue → 消息写入 checkpoint，会话保持接待中
    - action=close   → 写入最后一条消息后结束接待
    """
    action = body.action
    reply_text = (body.reply or "").strip()
    if action == "continue" and not reply_text:
        raise HTTPException(status_code=422, detail="继续接待时回复内容不能为空")

    request_id = valid_request_id(body.client_request_id)
    scope = f"human-review:{session_id}:{body.handoff_id or ''}"
    async with session_guard(session_id, wait_seconds=_REVIEWER_LOCK_WAIT_SECONDS):
        cached = await load_result(scope, request_id)
        values = await get_channel_values(session_id)
        pending = await sync_pending(session_id, values)
        if cached:
            if pending or cached["action"] != "close":
                await require_handoff(session_id, pending, body.handoff_id or cached.get("_handoff_id"))
            if cached["action"] != action or cached["final_response"] != reply_text:
                raise AppException(409, "request_conflict", "请求 ID 已用于其他回复，请重新发送。")
            return HumanReplyResponse(**cached)
        if not pending and not body.handoff_id:
            raise HumanReviewNotPendingException(session_id)
        payload = await require_handoff(session_id, pending, body.handoff_id)
        _check_dialogue(values, body.expected_message_id)
        if action == "close":
            await close_human_session(session_id, reply=reply_text)
        else:
            await append_agent_message(session_id, reply_text, payload)
        result = HumanReplyResponse(
            success=True, session_id=session_id, action=action, final_response=reply_text,
            processed_at=datetime.now(timezone.utc).isoformat(),
        )
        await save_result(scope, request_id, {**result.model_dump(), "_handoff_id": payload.get("handoff_id")})
        return result


@router.post("/join/{session_id}")
async def join_session(
    session_id: str,
    _token: str = Depends(require_reviewer_token),
    handoff_id: str | None = None,
):
    """客服进入会话，发送「客服已接入」提示（会话锁内检查 joined，保证只发一次）"""
    async with session_guard(session_id, wait_seconds=_REVIEWER_LOCK_WAIT_SECONDS):
        pending = await sync_pending(session_id, await get_channel_values(session_id))
        if not pending and not handoff_id:
            return {"success": False, "message": "会话不在待接待状态"}
        payload = await require_handoff(session_id, pending, handoff_id)
        if payload.get("joined") or payload.get("last_agent_at"):
            return {"success": True, "message": "already joined"}
        await append_agent_message(session_id, JOINED, payload, system=True)

    return {"success": True}


async def _review_snapshot(session_id: str, handoff_id: str | None, *, active_only: bool = False) -> dict:
    values = await get_channel_values(session_id)
    if handoff_id or active_only:
        payload = (values.get("human_session") or await get_pending(session_id)) if values.get("human_mode") else None
        if not payload and not handoff_id:
            raise HumanReviewNotPendingException(session_id)
        if not payload or (handoff_id and handoff_id != payload.get("handoff_id")):
            raise human_closed()
        if idle_notice(payload, datetime.now(timezone.utc)) == IDLE_CLOSED:
            raise human_closed()
    return values


async def _assist_snapshot(session_id: str, http_request: Request, handoff_id: str | None) -> dict:
    values = await _review_snapshot(session_id, handoff_id, active_only=True)
    await enforce_chat_rate(http_request, scope="assist")
    return values


@router.post("/assist/{session_id}")
async def get_handoff_summary(session_id: str, http_request: Request,
                              _token: str = Depends(require_reviewer_token),
                              handoff_id: str | None = None) -> dict:
    """接手摘要：玩家的问题、已核实、待核实"""
    values = await _assist_snapshot(session_id, http_request, handoff_id)
    summary = await handoff_summary(values.get("messages", []),
                                    from_feedback=bool((values.get("human_session") or {}).get("from_feedback")))
    if handoff_id:
        await _review_snapshot(session_id, handoff_id)
    return summary


@router.post("/draft/{session_id}")
async def get_reply_draft(session_id: str, http_request: Request,
                          _token: str = Depends(require_reviewer_token),
                          handoff_id: str | None = None, expected_message_id: str | None = None) -> dict:
    """回复草稿：只返回给客服编辑，不写入会话"""
    values = await _assist_snapshot(session_id, http_request, handoff_id)
    active = values.get("human_session") or {}
    cursor = _check_dialogue(values, expected_message_id)
    await reserve_chat_quota(http_request, session_id, None)
    try:
        draft = await reply_draft(values.get("messages", []), from_feedback=bool(active.get("from_feedback")))
    except Exception as exc:
        logger.warning("reply draft failed: %s", type(exc).__name__)
        draft = ""
    if not draft:
        raise HTTPException(status_code=503, detail="草稿没有生成出来，请直接回复")
    # 模型调用期间不占用会话锁。返回草稿前再次核对，实际发送时在写锁内核对。
    latest = await _review_snapshot(session_id, handoff_id or active.get("handoff_id"), active_only=True)
    _check_dialogue(latest, cursor)
    return {"draft": draft, "latest_message_id": cursor}


@router.get("/history/{session_id}")
async def get_human_history(
    session_id: str,
    _token: str = Depends(require_reviewer_token),
    handoff_id: str | None = None,
):
    """客服查看线程完整短期对话"""
    messages = visible_messages(await _review_snapshot(session_id, handoff_id))
    items = []
    for msg in messages:
        if isinstance(msg, HumanMessage):
            role = "user"
        elif isinstance(msg, AIMessage):
            role = "agent"
            if (msg.additional_kwargs or {}).get("human_source"):
                role = "human_agent"
        else:
            continue
        items.append({
            "id": msg.id,
            "is_system": is_system_event(msg),
            "role": role,
            "content": msg.content if isinstance(msg.content, str) else str(msg.content),
            "timestamp": (msg.additional_kwargs or {}).get("timestamp"),
        })
    return {"session_id": session_id, "messages": items, "total": len(items),
            "latest_message_id": _last_dialogue_id(messages)}


@router.get("/status/{session_id}")
async def get_human_session_status(
    session_id: str = Path(..., description="会话ID"),
    _token: str = Depends(require_reviewer_token),
):
    """查询会话是否在人工接待中"""
    payload = await get_pending(session_id)
    if payload:
        return {
            "session_id": session_id,
            "has_pending_human": True,
            "interrupt_reason": "转人工",
            "waiting_since": payload.get("timestamp"),
        }
    return {
        "session_id": session_id,
        "has_pending_human": False,
    }

