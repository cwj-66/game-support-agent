"""同一条玩家消息内复用知识查询，工具消息仍与每个模型调用 ID 对齐。"""
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from langchain_core.messages import AIMessage

from agent.evidence import tool_evidence
from agent.nodes.tool_exec import tool_exec_node
from agent.state import create_turn_input
from app.services.execution_trace import public_knowledge_evidence


QUESTION = "退款需要什么材料？"
QUOTE = "请提供商户订单号。"
VERIFIED = {"has_answer": True, "source_quote": QUOTE, "sources": [{"text": QUOTE}]}


def plan(*requests):
    return AIMessage(content="", tool_calls=[
        {"name": "query_knowledge", "id": call_id, "args": {"question": question}}
        for call_id, question in requests
    ])


@pytest.fixture
def knowledge():
    tool = SimpleNamespace(name="query_knowledge", ainvoke=AsyncMock(return_value=VERIFIED))
    with patch("agent.nodes.tool_exec.get_all_tools", return_value=[tool]):
        yield tool.ainvoke


@pytest.mark.asyncio
async def test_same_batch_reuses_verified_source_and_emits_one_execution(knowledge):
    state = create_turn_input("10001_example", "10001", QUESTION)
    state["messages"].append(plan(("a", QUESTION), ("b", QUESTION)))
    with patch("agent.nodes.tool_exec.emit_event") as events:
        result = await tool_exec_node(state)

    knowledge.assert_awaited_once_with({"question": QUESTION})
    assert [m.tool_call_id for m in result["messages"]] == ["a", "b"]
    for message in result["messages"]:
        assert tool_evidence(message.name, message.content)["verified_quote"] == QUOTE
    assert result["metadata"]["knowledge_result"] == VERIFIED
    assert result["metadata"]["sources"] == VERIFIED["sources"]
    assert len(result["tool_calls"]) == 1
    assert [(call.args[0]["id"], call.args[0]["status"]) for call in events.call_args_list] == [
        ("a", "running"), ("a", "completed")
    ]


@pytest.mark.asyncio
async def test_repeat_across_model_steps_stops_loop_but_new_player_turn_can_query(knowledge):
    state = create_turn_input("10001_example", "10001", QUESTION)
    state["messages"].append(plan(("a", QUESTION)))
    first = await tool_exec_node(state)
    state.update(tool_calls=first["tool_calls"], metadata=first["metadata"])
    state["messages"].extend([*first["messages"], plan(("b", QUESTION))])
    repeat = await tool_exec_node(state)
    knowledge.assert_awaited_once()
    assert repeat["messages"][0].tool_call_id == "b"
    assert json.loads(repeat["messages"][0].content) == VERIFIED
    assert repeat["metadata"]["tool_repeated_call"] is True
    assert public_knowledge_evidence(repeat["metadata"]) == {"status": "verified", "quote": QUOTE}

    # LangGraph 保留历史消息，玩家发新消息后 tool_calls 和 metadata 会重置。
    fresh = create_turn_input("10001_example", "10001", QUESTION)
    fresh["messages"] = [*state["messages"], *repeat["messages"], *fresh["messages"], plan(("c", QUESTION))]
    knowledge.return_value = {"has_answer": False}
    latest = await tool_exec_node(fresh)
    assert knowledge.await_count == 2
    assert public_knowledge_evidence(latest["metadata"])["status"] == "insufficient"
    assert "tool_repeated_call" not in latest["metadata"]


@pytest.mark.asyncio
@pytest.mark.parametrize(("outcome", "status"), [
    (TimeoutError(), "unavailable"),
    ({"has_answer": False, "error": "IndexUnavailable"}, "unavailable"),
    ({"has_answer": False, "sources": [{"text": "无关内容"}]}, "insufficient"),
])
async def test_same_turn_reuses_failure_or_insufficient_result_without_retry(knowledge, outcome, status):
    knowledge.side_effect = [outcome, VERIFIED]
    state = create_turn_input("10001_example", "10001", QUESTION)
    state["messages"].append(plan(("a", QUESTION), ("b", QUESTION)))
    first = await tool_exec_node(state)
    state.update(tool_calls=first["tool_calls"], metadata=first["metadata"])
    state["messages"].extend([*first["messages"], plan(("c", QUESTION))])
    repeat = await tool_exec_node(state)

    knowledge.assert_awaited_once()
    assert public_knowledge_evidence(repeat["metadata"]) == {"status": status, "quote": ""}
    for message in [*first["messages"], *repeat["messages"]]:
        assert json.loads(message.content) == first["metadata"]["knowledge_result"]
        assert not tool_evidence(message.name, message.content)["has_answer"]

    fresh = create_turn_input("10001_example", "10001", QUESTION)
    fresh["messages"].append(plan(("d", QUESTION)))
    assert (await tool_exec_node(fresh))["metadata"]["knowledge_result"] == VERIFIED
    assert knowledge.await_count == 2


@pytest.mark.asyncio
async def test_replay_of_first_query_does_not_overwrite_second_result(knowledge):
    other = "退款申请提交后多久处理？"
    second = {"has_answer": False, "sources": []}
    knowledge.side_effect = [VERIFIED, second]
    state = create_turn_input("10001_example", "10001", QUESTION + other)
    state["messages"].append(plan(("a", QUESTION), ("b", other), ("c", " " + QUESTION + " ")))
    result = await tool_exec_node(state)

    assert [c.args[0]["question"] for c in knowledge.await_args_list] == [QUESTION, other]
    assert [json.loads(m.content) for m in result["messages"]] == [VERIFIED, second, VERIFIED]
    assert result["metadata"]["knowledge_result"] == second
    assert result["metadata"]["sources"] == []


@pytest.mark.asyncio
async def test_graph_finishes_after_repeated_call_and_rechecks_on_next_player_message(knowledge):
    from langgraph.checkpoint.memory import MemorySaver
    from agent.graph import workflow

    graph = workflow.compile(checkpointer=MemorySaver())
    config = {"configurable": {"thread_id": "knowledge-duplicate"}}
    tools = [SimpleNamespace(name="query_knowledge", ainvoke=knowledge)]
    planner = MagicMock()
    planner.bind_tools.return_value.ainvoke = AsyncMock(side_effect=[
        plan(("first", QUESTION)), plan(("new-turn", QUESTION)),
    ])
    answer = MagicMock()
    answer.bind_tools.return_value.ainvoke = AsyncMock(side_effect=[
        plan(("repeat", QUESTION)), AIMessage(content="这次暂时查不到。"),
    ])
    answer.ainvoke = AsyncMock(return_value=AIMessage(content=QUOTE))
    with patch("agent.nodes.reasoning._build_llm_from_settings", return_value=planner), \
         patch("agent.nodes.reasoning.get_all_tools", return_value=tools), \
         patch("agent.nodes.generate.get_chat_model", return_value=answer), \
         patch("agent.nodes.generate.get_all_tools", return_value=tools), \
         patch("app.services.long_term_memory.format_memory_prompt_block", AsyncMock(return_value="")):
        first = await graph.ainvoke(create_turn_input("10001_example", "10001", QUESTION), config)
        assert first["final_response"] == QUOTE
        assert len(first["tool_calls"]) == 1
        knowledge.assert_awaited_once()
        answer.ainvoke.assert_awaited_once()
        knowledge.return_value = {"has_answer": False}
        later = await graph.ainvoke(create_turn_input("10001_example", "10001", QUESTION), config)
        assert knowledge.await_count == 2
        assert later["final_response"] == "这次暂时查不到。"
        assert public_knowledge_evidence(later["metadata"])["status"] == "insufficient"
