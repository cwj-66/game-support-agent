"""把没答好的问题收进「待改进问题」。记录失败只写日志，不影响玩家对话。"""

import asyncio
import logging
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage

from app.core.blocking import run_blocking

logger = logging.getLogger(__name__)
_background: set[asyncio.Task] = set()
DIALOGUE_LIMIT = 8


def player_dialogue(messages: list, limit: int = DIALOGUE_LIMIT) -> list[dict[str, str]]:
    """玩家实际看到的对话：每轮只取最后一条 AI 回复，不含查询过程和系统提示。"""
    lines: list[dict[str, str]] = []
    answer = None
    for message in messages:
        text = message.content if isinstance(message.content, str) else ""
        if isinstance(message, HumanMessage):
            if answer:
                lines.append(answer)
            answer = None
            lines.append({"role": "user", "content": text})
        elif isinstance(message, AIMessage) and text.strip() and not message.tool_calls and not text.startswith("【系统提示】"):
            if (message.additional_kwargs or {}).get("human_source"):
                if answer:
                    lines.append(answer)
                answer = None
                lines.append({"role": "human", "content": text})
            else:
                answer = {"role": "agent", "content": text}
    if answer:
        lines.append(answer)
    return lines[-limit:]


async def record(source: str, session_id: str, player_uid: str, question: str, ai_answer: str = "",
                 messages: list | None = None) -> bool:
    question = (question or "").strip()
    if not question:
        return False
    from app.repositories.improvements import save_item
    try:
        await run_blocking(save_item, source, session_id, player_uid, question, ai_answer or "",
                           player_dialogue(messages or []))
        return True
    except Exception as exc:
        logger.warning("improvement record failed: %s", type(exc).__name__)
        return False


def record_missing_evidence(session_id: str, player_uid: str, question: str, payload: dict[str, Any]) -> None:
    """查了帮助文档但没有可用依据时自动记一条；放到后台，不拖慢回复。"""
    metadata = payload.get("metadata") or {}
    if (metadata.get("knowledge_evidence") or {}).get("status") != "insufficient":
        return

    async def save() -> None:
        from app.services.human_chat import get_thread_messages
        try:
            messages = await get_thread_messages(session_id)
        except Exception:
            messages = []
        await record("no_evidence", session_id, player_uid, question, payload.get("response") or "", messages)

    task = asyncio.create_task(save())
    _background.add(task)
    task.add_done_callback(_background.discard)
