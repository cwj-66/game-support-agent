"""待改进问题 API：客服标注原因和正确答案，再用原问题重测。"""

from datetime import datetime
from typing import Literal, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.api.deps import require_reviewer_token
from app.core.blocking import run_blocking
from app.core.exceptions import AppException
from app.repositories import improvements as repo
from app.services.admission import AdmissionTicket
from app.services.rate_limit import enforce_chat_rate
from app.services.session_lock import session_guard
from app.services.turn_runner import execute_with_deadline, to_app_exception
from app.services.visitor_quota import reserve_chat_quota

router = APIRouter(prefix="/improvements", tags=["待改进问题"], dependencies=[Depends(require_reviewer_token)])

Status = Literal["open", "labeled", "resolved", "ignored"]


class ImprovementUpdate(BaseModel):
    status: Status
    question: str = Field(min_length=1, max_length=2000)
    cause: Optional[Literal["missing_doc", "wrong_answer", "should_handoff", "other"]] = None
    correct_answer: str = Field(default="", max_length=2000)
    reviewer_id: str = Field(max_length=64)


async def _get(item_id: int) -> dict:
    item = await run_blocking(repo.get_item, item_id)
    if not item:
        raise HTTPException(404, "没有这条记录")
    return item


@router.get("")
async def list_improvements(status: Optional[Status] = None, page: int = Query(1, ge=1),
                            page_size: int = Query(10, ge=1, le=50)) -> dict:
    return await run_blocking(repo.list_items, status, page, page_size)


@router.patch("/{item_id}")
async def update_improvement(item_id: int, body: ImprovementUpdate) -> dict:
    await _get(item_id)
    question, answer = body.question.strip(), body.correct_answer.strip()
    if not question:
        raise HTTPException(422, "问题不能为空")
    if body.status in ("labeled", "resolved") and not (body.cause and answer):
        raise HTTPException(422, "请先选原因并填写正确答案")
    return await run_blocking(repo.update_item, item_id, status=body.status, question=question,
                              cause=body.cause, correct_answer=answer, reviewer_id=body.reviewer_id)


@router.post("/{item_id}/retest")
async def retest_improvement(item_id: int, http_request: Request) -> dict:
    """用同一个玩家账号在全新会话里重问一遍，只保存回答，不建单、不加急、不转人工。"""
    from agent.checkpointer import get_checkpointer
    from agent.graph import run_agent

    item = await _get(item_id)
    await enforce_chat_rate(http_request)
    session_id = f"{item['player_uid']}_retest-{uuid4().hex}"
    async with session_guard(session_id) as guard:
        ticket = AdmissionTicket()
        try:
            await ticket.wait(cancelled=lambda: guard.cancel_requested)
            await reserve_chat_quota(http_request, session_id, None)
            result = await execute_with_deadline(
                run_agent(session_id=session_id, user_id=item["player_uid"], user_query=item["question"],
                          read_only=True), guard)
        except (AppException, HTTPException):
            raise
        except Exception as exc:
            raise to_app_exception(exc)
        finally:
            await ticket.release()
            await (await get_checkpointer()).adelete_thread(session_id)
    if (result["metadata"].get("reply_generation") or {}).get("mode") != "grounded_llm":
        raise HTTPException(503, "回复服务暂时不可用，请稍后再试")
    return await run_blocking(repo.update_item, item_id, retest_answer=result["final_response"],
                              retest_at=datetime.now())
