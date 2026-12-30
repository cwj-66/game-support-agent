"""The public rules tool cannot verify payments. Its evidence extraction has its own clock."""
import asyncio
from unittest.mock import AsyncMock

import pytest
from langchain_core.messages import AIMessage

from agent.tools import knowledge_answer
from app.core import resilience
from app.core.config import get_settings
from app.core.llm import llm_invoke


@pytest.mark.asyncio
async def test_registered_tool_explains_the_same_limit_as_both_model_stages():
    from agent.prompts.system import CUSTOMER_SERVICE_PROMPT, GAME_SUPPORT_SYSTEM_PROMPT
    from mcp_server import mcp

    tools = {t.name: t for t in await mcp.list_tools()}
    search = tools['query_knowledge']
    assert search.inputSchema['required'] == ['question']
    assert '公共规则' in search.description and '优先使用此工具' not in search.description
    for instructions in (search.description, GAME_SUPPORT_SYSTEM_PROMPT, CUSTOMER_SERVICE_PROMPT):
        assert '累计充值' in instructions and '单笔' in instructions
        assert '字段含义' in instructions and '不查知识库' in instructions


@pytest.fixture
def short_budget(monkeypatch):
    cfg = get_settings().model_copy(update={
        'KNOWLEDGE_EXTRACT_TIMEOUT_SECONDS': 0.035,
        'UPSTREAM_MAX_RETRIES': 1,
    })
    monkeypatch.setattr(knowledge_answer, 'get_settings', lambda: cfg)
    monkeypatch.setattr(resilience, 'get_settings', lambda: cfg)
    model = AsyncMock()
    monkeypatch.setattr(knowledge_answer, 'get_chat_model', lambda **_: model)
    return model


def quote(text):
    return AIMessage(content=f'<SUPPORTED>yes</SUPPORTED><QUOTE>{text}</QUOTE>')


@pytest.mark.asyncio
@pytest.mark.parametrize('text,verified', [('提供订单号。', True), ('保证退款。', False)])
async def test_stalled_extraction_cancels_before_retry_and_still_verifies_quotes(short_budget, text, verified):
    events = []

    async def extract(_):
        if not events:
            events.append('start')
            try:
                await asyncio.sleep(0.30)
                return quote('迟到的结果。')
            except asyncio.CancelledError:
                events.append('cancel')
                raise
        events.append('retry')
        return quote(text)

    short_budget.ainvoke.side_effect = extract
    result = await knowledge_answer.answer_from_sources('准备什么？', [{'text': '提供订单号。'}])
    assert events == ['start', 'cancel', 'retry']
    assert result['has_answer'] is verified
    assert result['source_quote'] == (text if verified else '')


@pytest.mark.asyncio
async def test_two_timeouts_never_turn_an_unread_source_into_an_answer(short_budget):
    async def stalled(_):
        await asyncio.sleep(0.30)
        return quote('提供订单号。')

    short_budget.ainvoke.side_effect = stalled
    with pytest.raises(resilience.UpstreamUnavailable):
        await knowledge_answer.answer_from_sources('准备什么？', [{'text': '提供订单号。'}])
    assert short_budget.ainvoke.await_count == 2


@pytest.mark.asyncio
async def test_other_model_calls_do_not_inherit_the_knowledge_timeout(short_budget):
    async def normal(_):
        await asyncio.sleep(0.09)
        return AIMessage(content='账号正常')

    short_budget.ainvoke.side_effect = normal
    assert (await llm_invoke(short_budget, [])).content == '账号正常'
    assert short_budget.ainvoke.await_count == 1


@pytest.mark.asyncio
async def test_caller_cancellation_does_not_spawn_retries(short_budget):
    started = asyncio.Event()

    async def stalled(_):
        started.set()
        await asyncio.Event().wait()

    short_budget.ainvoke.side_effect = stalled
    task = asyncio.create_task(knowledge_answer.answer_from_sources('规则', [{'text': '提供订单号。'}]))
    await asyncio.wait_for(started.wait(), 1.0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert short_budget.ainvoke.await_count == 1
