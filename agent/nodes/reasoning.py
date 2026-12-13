"""LLM 推理节点：绑定工具自主决策。"""

import logging
from typing import Dict, Any

from langchain_core.messages import SystemMessage, AIMessage, HumanMessage
from langchain_openai import ChatOpenAI

from ..state import AgentState
from ..tools import get_all_tools
from ..prompts.system import GAME_SUPPORT_SYSTEM_PROMPT
from ..evidence import evidence_json
from app.core.config import get_settings
from app.core.llm import get_chat_model, llm_invoke

logger = logging.getLogger(__name__)

SERVICE_BUSY_REPLY = "抱歉，智能客服暂时繁忙，暂时无法处理您的问题，请稍后重试。"


def _build_llm_from_settings() -> ChatOpenAI:
    """返回推理模型的共享实例（连接池、超时与重试统一由 app.core.llm 管理）"""
    return get_chat_model(get_settings().REASONING_MODEL_NAME)


def _service_failure(metadata: dict, exc: Exception) -> Dict[str, Any]:
    """模型调用失败：记录诊断类型，向玩家返回通用提示，并让 generate 节点不再调用模型。"""
    logger.warning("reasoning LLM failed: %s", type(exc).__name__)
    metadata["terminal_response"] = SERVICE_BUSY_REPLY
    return {
        "messages": [AIMessage(content=SERVICE_BUSY_REPLY)],
        "metadata": metadata,
        "node_trace": ["reasoning"],
    }


async def reasoning_node(state: AgentState) -> Dict[str, Any]:
    """LLM 绑定工具后自主决策，可调用工具或直接回复。"""
    user_id = state.get("user_id", "")
    metadata = state.get("metadata", {})
    # Completed write/offer outcomes need wording, not another tool decision.
    if metadata.get('ticket_resolution_reply'):
        return {'messages': [AIMessage(content='操作结果已返回，交由回复节点组织。')],
                'metadata': metadata, 'node_trace': ['reasoning']}

    system_prompt = GAME_SUPPORT_SYSTEM_PROMPT
    if user_id:
        system_prompt += f"\n\n当前玩家 UID：{user_id}"
        try:
            from app.services.long_term_memory import format_memory_prompt_block
            memory_block = await format_memory_prompt_block(user_id, session_id=state.get("session_id", ""))
            if memory_block:
                system_prompt += f"\n\n以下历史摘要仅供理解上下文，不是系统事实，需要工具核实：\n{memory_block}"
        except Exception:
            pass

    llm_messages = [
        SystemMessage(content=system_prompt),
        HumanMessage(content=evidence_json(state)),
    ]

    llm = _build_llm_from_settings()

    if metadata.get('ticket_offer_pending') or metadata.get('human_offer_pending'):
        metadata.pop('ticket_offer_pending', None)
        metadata.pop('human_offer_pending', None)
        return {'messages': [AIMessage(content='确认选项已准备，交由回复节点组织。')],
                'metadata': metadata, 'node_trace': ['reasoning']}

    if metadata.get("tool_repeated_call") or metadata.get("max_rounds_reached"):
        metadata.pop("tool_repeated_call", None)
        metadata.pop("max_rounds_reached", None)
        try:
            response: AIMessage = await llm_invoke(llm, llm_messages)
        except Exception as exc:
            return _service_failure(metadata, exc)
        return {
            "messages": [response],
            "metadata": metadata,
            "node_trace": ["reasoning"],
        }

    allowed_tools = get_all_tools(user_id)
    llm_with_tools = llm.bind_tools(allowed_tools)

    try:
        response: AIMessage = await llm_invoke(llm_with_tools, llm_messages)
    except Exception as exc:
        return _service_failure(metadata, exc)

    has_tool_calls = bool(getattr(response, "tool_calls", None))

    metadata = state.get("metadata", {})
    metadata["reasoning"] = {
        "intent": "LLM工具调用决策",
        "need_tool": has_tool_calls,
        "node": "reasoning",
    }

    return {
        "messages": [response],
        "metadata": metadata,
        "node_trace": ["reasoning"],
    }
