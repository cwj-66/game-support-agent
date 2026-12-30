"""LangGraph checkpoint 辅助：对话外追加消息。"""

from datetime import datetime, timezone
from typing import Any

from langchain_core.messages import AIMessage, BaseMessage


def graph_config(session_id: str) -> dict:
    """构建 LangGraph thread config"""
    return {
        "configurable": {
            "thread_id": session_id,
            "checkpoint_ns": "game_support_agent",
        }
    }


async def append_session_messages(
    session_id: str,
    messages: list[BaseMessage],
    extra_state: dict[str, Any] | None = None,
) -> None:
    """
    向会话 checkpoint 追加消息（及可选 state 字段）。

    利用 LangGraph aupdate_state + add_messages reducer 自动合并。
    """
    if not messages and not extra_state:
        return

    from agent.graph import get_graph

    values: dict[str, Any] = {}
    if messages:
        values["messages"] = messages
    if extra_state:
        values.update(extra_state)

    g = await get_graph()
    # 根图无子图。新会话可能直接进入人工，尚无可推断的上一步节点。
    # 明确以终点写入，既能连续追加，也不会安排下一轮模型执行。
    await g.aupdate_state(
        {"configurable": {"thread_id": session_id}},
        values,
        as_node="finish",
    )


async def append_agent_reply(session_id: str, content: str, **extra_state: Any) -> None:
    """追加一条 AI 回复到会话 checkpoint"""
    await append_session_messages(
        session_id,
        [AIMessage(content=content, additional_kwargs={"timestamp": datetime.now(timezone.utc).isoformat()})],
        extra_state or None,
    )


async def checkpoint_exists(session_id: str) -> bool:
    """会话是否已有 LangGraph checkpoint（用于跳过无意义的归档）"""
    from agent.checkpointer import get_checkpointer

    checkpointer = await get_checkpointer()
    config = graph_config(session_id)
    if await checkpointer.aget_tuple(config) is not None:
        return True
    return await checkpointer.aget_tuple(
        {"configurable": {"thread_id": session_id}}
    ) is not None
