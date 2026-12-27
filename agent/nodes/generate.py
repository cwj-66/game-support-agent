"""客服回复生成节点。"""

from datetime import datetime, timezone
import logging
import re
from typing import Dict, Any

from langchain_core.messages import SystemMessage, AIMessage, HumanMessage

from ..state import AgentState
from ..prompts.system import CUSTOMER_SERVICE_PROMPT, GENERATION_TOOL_PROMPT
from ..tools import get_all_tools
from app.core.blocking import run_blocking
from app.core.llm import get_chat_model, llm_invoke, llm_stream, llm_stream_message
from app.core.config import get_settings

logger = logging.getLogger(__name__)
from langgraph.config import get_config
from ..events import emit_event
from ..evidence import response_messages
from ..account_facts import STATUS_LABELS

KNOWLEDGE_TERMS = {
    'Veluriyam Mirage': '琉形蜃境',
    'Secret Summer Paradise': '秘密夏日乐园',
    'The Black Nacre and the All-Devouring Kraken': '黑珍珠与吞噬一切的克拉肯',
    "Daiya's Three-Day Reverie": '黛依阿的三日遐想',
    'Precious Chest': '珍贵宝箱',
}


def _chinese_knowledge_reply(text: str, question: str) -> str:
    if not re.search(r'[\u3400-\u9fff]', question):
        return text
    for original, translated in KNOWLEDGE_TERMS.items():
        pattern = re.escape(original).replace("'", "['’]")
        text = re.sub(r'[（(]\s*' + pattern + r'\s*[）)]', '', text, flags=re.I)
        text = re.sub(pattern, translated, text, flags=re.I)
    return text


def _polish_business_reply(text: str, question: str) -> str:
    if not re.search(r'[\u3400-\u9fff]', question):
        return text
    text = text.replace('一封禁', '一个')
    labels = STATUS_LABELS
    for code, label in labels.items():
        text = re.sub(r'`?\b' + code + r'\b`?', label, text, flags=re.I)
        text = re.sub(re.escape(label) + r'(处理)?\s*[（(]\s*' + re.escape(label) + r'\s*[）)]',
                      label, text)
    return text


def _remove_nonexistent_button_instructions(text: str, has_offer: bool) -> str:
    if has_offer:
        return text
    # A model cannot create UI actions. Keep factual sentences, omit invented buttons.
    return ''.join(part for part in re.split(r'(?<=[。！？\n])', str(text))
                   if not re.search(r'(?:点|按|选择|确认).{0,12}按钮|按钮.{0,12}(?:确认|点击)', part)).strip()


async def _generate_text(llm, messages, streaming):
    """生成回复文本；模型失败且尚未输出任何片段时返回空串走兜底，已输出片段则抛出（不能从头重来）。"""
    emitted: list[str] = []

    def on_text(text: str) -> None:
        emitted.append(text)
        emit_event({"type": "delta", "text": text})

    try:
        if not streaming:
            result = await llm_invoke(llm, messages)
            return result.content or ""
        return await llm_stream(llm, messages, on_text)
    except Exception as exc:
        if emitted:
            raise
        logger.warning("generate LLM failed, using fallback reply: %s", type(exc).__name__)
        return ""


async def generate_response_node(state: AgentState) -> Dict[str, Any]:
    """结合对话历史生成最终客服回复。"""
    metadata = state.get("metadata", {})
    try:
        streaming = bool(get_config().get("configurable", {}).get("public_stream"))
    except RuntimeError:
        streaming = False
    tokens_emitted = False

    if metadata.get("terminal_response"):
        # Infrastructure failure is explicit; never masquerade as a successful model answer.
        final_response = metadata["terminal_response"]
        metadata['reply_generation'] = {'mode': 'service_unavailable', 'model': None}
    else:
        settings = get_settings()
        llm = get_chat_model(model_name=settings.GENERATE_MODEL_NAME)
        has_offer = bool(state.get('ticket_offer') or state.get('human_offer'))
        tools = []
        if not (has_offer or metadata.get('ticket_resolution_reply') or metadata.get('tool_repeated_call') or metadata.get('max_rounds_reached')):
            try:
                tools = get_all_tools(state.get('user_id', ''))
            except RuntimeError:
                logger.warning('Tools unavailable during response generation')
        model_messages = response_messages(state, CUSTOMER_SERVICE_PROMPT + GENERATION_TOOL_PROMPT)
        if tools:
            bound = llm.bind_tools(tools)
            emitted = []
            def on_text(text):
                emitted.append(text)
                emit_event({'type': 'delta', 'text': text})
            try:
                response = (await llm_stream_message(bound, model_messages, on_text) if streaming
                            else await llm_invoke(bound, model_messages))
            except Exception as exc:
                if emitted:
                    raise
                logger.warning('Response model unavailable: %s', type(exc).__name__)
                response = AIMessage(content='')
            if response.tool_calls:
                return {'messages': [response], 'metadata': metadata, 'node_trace': ['generate']}
            final_response = response.content or ''
        else:
            final_response = await _generate_text(llm, model_messages, streaming)
        tokens_emitted = streaming and bool(final_response)
        metadata['reply_generation'] = {'mode': 'grounded_llm', 'model': settings.GENERATE_MODEL_NAME}
        if not str(final_response).strip():
            final_response = '抱歉，回复服务暂时不可用，请稍后重试。'
            metadata['reply_generation']['mode'] = 'service_unavailable'
        final_response = _remove_nonexistent_button_instructions(final_response, has_offer)
        final_response = _polish_business_reply(final_response, state.get('user_query', ''))
        final_response = _chinese_knowledge_reply(final_response, state.get('user_query', ''))

    ai_message = AIMessage(content=final_response, additional_kwargs={"timestamp": datetime.now(timezone.utc).isoformat()})
    if streaming and not tokens_emitted:
        # Only an explicit service failure uses a non-model message.
        emit_event({"type": "delta", "text": str(final_response)})

    ticket_id = state.get("ticket_id")
    if ticket_id:
        try:
            from app.repositories.database import update_ticket
            await run_blocking(update_ticket, ticket_id, agent_reply=final_response)
        except Exception:
            logger.warning("failed to store agent reply on ticket %s", ticket_id)

    return {
        "messages": [ai_message],
        "final_response": final_response,
        "metadata": metadata,
        "node_trace": ["generate"],
    }
