import json
from unittest.mock import AsyncMock, patch
import pytest
from langchain_core.messages import AIMessage, ToolMessage
from agent.tools.knowledge_answer import answer_from_sources
from agent.state import create_initial_state

@pytest.mark.asyncio
@pytest.mark.parametrize('quote,verdict,expected',[
 ('Complete the quest.','yes',True),
 ('Invented instructions.','yes',False),
 ('Complete the quest.','no',False),
])
async def test_low_rank_requires_relevance_and_exact_evidence(quote,verdict,expected):
    model=AsyncMock()
    model.ainvoke.return_value=AIMessage(content=f'<QUOTE>{quote}</QUOTE><ANSWER>完成任务。</ANSWER><SUPPORTED>{verdict}</SUPPORTED>')
    with patch('agent.tools.knowledge_answer.get_chat_model',return_value=model):
        result=await answer_from_sources('怎么获得？',[{'text':'Complete the quest. Then open the chest.','score':0.23}])
    assert result['has_answer'] is expected
    assert result['evidence_status']==('verified' if expected else 'insufficient')

@pytest.mark.asyncio
async def test_nonadjacent_quotes_are_individually_verified():
    model=AsyncMock()
    model.ainvoke.return_value=AIMessage(content='<QUOTE>Complete the quest.</QUOTE><QUOTE>Open the chest.</QUOTE><ANSWER>完成任务，再开宝箱。</ANSWER><SUPPORTED>yes</SUPPORTED>')
    with patch('agent.tools.knowledge_answer.get_chat_model',return_value=model):
        result=await answer_from_sources('怎么获得？',[{'text':'Complete the quest. Other detail. Open the chest.','score':0.23}])
    assert result['has_answer']

@pytest.mark.asyncio
async def test_one_garbled_quote_does_not_discard_the_valid_one():
    model=AsyncMock()
    model.ainvoke.return_value=AIMessage(content='<SUPPORTED>yes</SUPPORTED><QUOTE>Complete the quest.</QUOTE><QUOTE>Garbled column text.</QUOTE>')
    with patch('agent.tools.knowledge_answer.get_chat_model',return_value=model):
        result=await answer_from_sources('怎么获得？',[{'text':'Complete the quest. Then open the chest.','score':0.23}])
    assert result['has_answer'] and result['source_quote']=='Complete the quest.'

@pytest.mark.asyncio
async def test_failed_knowledge_does_not_override_account_facts():
    from agent.nodes.reasoning import reasoning_node
    from agent.nodes.generate import generate_response_node
    state=create_initial_state('10002_regression','10002','为什么封禁，申诉流程是什么？')
    state['tool_calls']=[{'tool':'lookup_account','status':'completed'},{'tool':'query_knowledge','status':'completed'}]
    state['messages']=[ToolMessage(name='lookup_account',tool_call_id='a',content=json.dumps({'status':'banned','ban_reason':'使用外挂程序'},ensure_ascii=False)),ToolMessage(name='query_knowledge',tool_call_id='b',content=json.dumps({'has_answer':False}))]
    state['metadata']={'knowledge_result':{'has_answer':False}}
    model=AsyncMock();model.bind_tools=lambda tools:model
    model.ainvoke.return_value=AIMessage(content='查询显示因使用外挂程序被封禁；申诉流程暂无足够依据。')
    with patch('agent.nodes.reasoning.get_chat_model',return_value=model),patch('agent.nodes.reasoning.get_all_tools',return_value=[]):
        result=await reasoning_node(state)
    assert 'knowledge_terminal' not in result['metadata']
    with patch('agent.nodes.generate.get_chat_model',return_value=model):
        generated=await generate_response_node(state)
    assert '使用外挂程序' in generated['final_response']
    assert '使用外挂程序' in str(model.ainvoke.call_args.args[0])

@pytest.mark.asyncio
async def test_verified_public_answer_cache_is_bounded_and_copied():
    from agent.tools.rag_client import RAGClient
    client=RAGClient(base_url='http://unused')
    retrieve=AsyncMock(return_value={'sources':[{'text':'Evidence'}]})
    answer=AsyncMock(return_value={'has_answer':True,'sources':[{'text':'Evidence'}]})
    with patch.object(client,'retrieve',retrieve),patch('agent.tools.knowledge_answer.answer_from_sources',answer):
        first=await client.query_knowledge('同一个问题')
        first['sources'][0]['text']='mutated'
        second=await client.query_knowledge('同一个问题')
        assert second['cache_hit'] and second['sources'][0]['text']=='Evidence'
        assert retrieve.await_count==answer.await_count==1


def test_ticket_seed_dates_and_legacy_lookup(tmp_path,monkeypatch):
    from app.services.demo_tickets import DemoTicketStore
    monkeypatch.setenv('DEMO_TICKET_DB_PATH',str(tmp_path/'tickets.db'))
    store=DemoTicketStore('regression')
    ticket=store.get('TK-20260410-2001')
    assert ticket.ticket_id=='TK-20261001-2001'
    assert ticket.created_at.startswith('2026-10-01')
    for ticket in store.list()[0]:
        date=ticket.ticket_id.split('-')[1]
        if date.isdigit():assert date==ticket.created_at[:10].replace('-','')

def test_saved_live_reply_cannot_invent_confirmation_buttons():
    from agent.nodes.generate import _remove_nonexistent_button_instructions
    text='您的账号因使用外挂程序被封禁。请点按钮确认，我会为您整理工单并转交人工客服。还有其他问题可以继续问我。'
    result=_remove_nonexistent_button_instructions(text,False)
    assert '使用外挂程序' in result and '按钮' not in result and '整理工单' not in result
    assert _remove_nonexistent_button_instructions(text,True)==text
