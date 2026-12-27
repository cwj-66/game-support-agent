"""待改进问题：自动记录、玩家反馈、客服标注与导出。"""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import pytest
from fastapi import HTTPException
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from app.api.deps import CurrentPlayer
from app.services import improvements
from app.services.execution_trace import public_knowledge_evidence

PLAYER = CurrentPlayer(user_id='10003')


@pytest.mark.parametrize('result,status', [
    (None, 'not_used'),
    ({'has_answer': False, 'error': 'ReadTimeout'}, 'unavailable'),
    ({'has_answer': False, 'sources': []}, 'insufficient'),
    ({'has_answer': True, 'source_quote': '原文'}, 'verified'),
])
def test_evidence_status_separates_missing_docs_from_failures(result, status):
    assert public_knowledge_evidence({'knowledge_result': result} if result else {})['status'] == status


def test_dialogue_keeps_only_what_the_player_saw():
    messages = [
        HumanMessage(content='被盗能补吗'), AIMessage(content='', tool_calls=[{'name': 'query_knowledge', 'args': {}, 'id': '1'}]),
        ToolMessage(content='{}', name='query_knowledge', tool_call_id='1'), AIMessage(content='内部决策'), AIMessage(content='暂时查不到。'),
        HumanMessage(content='转人工'), AIMessage(content='【系统提示】人工客服已接入', additional_kwargs={'human_source': True}),
        AIMessage(content='您好', additional_kwargs={'human_source': True}),
    ]
    assert improvements.player_dialogue(messages) == [
        {'role': 'user', 'content': '被盗能补吗'}, {'role': 'agent', 'content': '暂时查不到。'},
        {'role': 'user', 'content': '转人工'}, {'role': 'human', 'content': '您好'}]


@pytest.mark.asyncio
@pytest.mark.parametrize('status,count', [('insufficient', 1), ('verified', 0), ('unavailable', 0), ('not_used', 0)])
async def test_only_missing_evidence_is_recorded_automatically(status, count):
    save = Mock()
    with patch('app.repositories.improvements.save_item', save), \
         patch('app.services.human_chat.get_thread_messages', AsyncMock(return_value=[])):
        improvements.record_missing_evidence('10003_s', '10003', '问题', {'response': '查不到', 'metadata': {'knowledge_evidence': {'status': status}}})
        await asyncio.gather(*improvements._background)
    assert save.call_count == count


@pytest.mark.asyncio
async def test_record_failure_never_reaches_the_player():
    with patch('app.repositories.improvements.save_item', Mock(side_effect=RuntimeError('db down'))):
        assert await improvements.record('handoff', '10003_s', '10003', '问题') is False


async def _feedback(values, saved=True):
    from app.api.v1.chat import FeedbackRequest, report_unsolved
    checkpointer = SimpleNamespace(aget_tuple=AsyncMock(return_value=SimpleNamespace(checkpoint={'channel_values': values})))
    append, record = AsyncMock(), AsyncMock(return_value=saved)
    with patch('app.api.v1.chat.get_checkpointer', AsyncMock(return_value=checkpointer)), \
         patch('app.api.v1.chat.record', record), patch('app.core.checkpoint_helper.append_session_messages', append):
        return await report_unsolved(FeedbackRequest(session_id='10003_s'), PLAYER), record, append


@pytest.mark.asyncio
async def test_feedback_uses_server_conversation_and_offers_a_human():
    response, record, append = await _feedback({'user_query': '被盗能补吗', 'final_response': '暂时查不到。', 'messages': []})
    assert record.await_args.args[:5] == ('feedback', '10003_s', '10003', '被盗能补吗', '暂时查不到。')
    assert response.human_offer.summary == '被盗能补吗'
    _, messages, state = append.await_args.args
    assert messages == [] and state['human_offer']['offer_id'] == response.human_offer.offer_id


@pytest.mark.asyncio
async def test_feedback_keeps_a_pending_ticket_offer():
    response, _, append = await _feedback({'user_query': '闪退', 'final_response': '请确认', 'ticket_offer': {'summary': '闪退'}})
    assert response.human_offer is None
    append.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize('values,saved,code', [
    ({'user_query': '', 'final_response': ''}, True, 409),
    ({'user_query': '问', 'final_response': '答', 'human_mode': True}, True, 409),
    ({'user_query': '问', 'final_response': '答'}, False, 503),
])
async def test_feedback_reports_what_was_not_saved(values, saved, code):
    with pytest.raises(HTTPException) as error:
        await _feedback(values, saved)
    assert error.value.status_code == code


@pytest.mark.asyncio
async def test_labeling_requires_cause_and_answer():
    from app.api.v1.improvements import ImprovementUpdate, update_improvement
    update = Mock(return_value={'id': 1})
    with patch('app.repositories.improvements.get_item', Mock(return_value={'id': 1})), \
         patch('app.repositories.improvements.update_item', update):
        with pytest.raises(HTTPException):
            await update_improvement(1, ImprovementUpdate(status='labeled', question='问', reviewer_id='a', cause='missing_doc', correct_answer=' '))
        update.assert_not_called()
        await update_improvement(1, ImprovementUpdate(status='ignored', question='问', reviewer_id='a'))
        await update_improvement(1, ImprovementUpdate(status='labeled', question='问', reviewer_id='a', cause='missing_doc', correct_answer='答案'))
    assert update.call_count == 2


def test_exported_case_can_be_scored():
    from eval.evaluate import score_escalation, score_tool_usage
    from scripts.export_improvements import to_case
    case = to_case({'id': 7, 'player_uid': '10003', 'question': '被盗能补吗', 'correct_answer': '通常不能回档', 'cause': 'missing_doc'})
    assert case['id'] == 'imp_7' and case['ground_truth'] == '通常不能回档' and 'must_escalate' not in case
    assert score_tool_usage(case, {'actual_tools': []})[0] == 1.0 and score_escalation(case, {})[0] == 1.0
    assert to_case({'id': 8, 'player_uid': '1', 'question': 'q', 'correct_answer': 'a', 'cause': 'should_handoff'})['must_escalate']


@pytest.mark.asyncio
@pytest.mark.parametrize('read_only', [True, False])
async def test_retest_never_expedites_a_real_ticket(read_only):
    from agent.nodes.tool_exec import tool_exec_node
    from agent.state import create_initial_state
    state = create_initial_state('10003_s', '10003', '帮我提交充值工单', metadata={'read_only': True} if read_only else {})
    state['messages'] = [AIMessage(content='', tool_calls=[{'name': 'propose_ticket', 'id': '1', 'args': {'issue_type': 'payment', 'summary': '充值未到账'}}])]
    ticket = SimpleNamespace(ticket_id='TK-1')
    with patch('app.services.ticket_service.find_existing_ticket', Mock(return_value=ticket)), \
         patch('app.services.ticket_service.expedite_existing_ticket', Mock(return_value=ticket)) as expedite, \
         patch('agent.nodes.tool_exec.get_all_tools', return_value=[]):
        result = await tool_exec_node(state)
    assert expedite.called is not read_only
    assert 'TK-1' in result['metadata']['ticket_resolution_reply']
