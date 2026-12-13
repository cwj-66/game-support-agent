import json
from unittest.mock import AsyncMock, MagicMock, patch
import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from agent.evidence import evidence_context, tool_evidence, response_messages
from agent.state import create_initial_state

ACCOUNT = {'level':52,'vip_level':3,'status':'recharge_abnormal','recharge_total':5000.0,
           'abnormal_detail':'充值订单已支付但未到账，正在核实支付渠道记录'}
TICKETS = {'tickets':[{'ticket_id':'TK-20261003-3001','title':'充值异常核实','category':'payment',
                      'status':'processing','priority':'P0','agent_reply':'正在与支付渠道核实'}], 'total':1}


def test_customer_dialogue_preserves_roles_without_internal_planning_or_promoting_claims():
    state=create_initial_state('s','10003','再确认一下')
    state['messages']=[HumanMessage(content='充值648没到账'),
        AIMessage(content='内部决策：信息齐全，结束查询。'),
        ToolMessage(name='lookup_account',tool_call_id='a',content=json.dumps(ACCOUNT)),
        AIMessage(content='您提到648元，尚无单笔订单明细。'),
        HumanMessage(content=state['user_query']),
        AIMessage(content='内部决策：复用已查询的记录。')]
    messages=response_messages(state,'source rules')
    assert [message.type for message in messages]==['system','human','human','ai','human']
    assert messages[-2].content=='您提到648元，尚无单笔订单明细。'
    assert messages[-1].content==state['user_query']
    assert '内部决策' not in str(messages)
    packet=json.loads(messages[1].content.split('\n',1)[1])
    assert '648' not in json.dumps(packet['tool_evidence'])
    assert packet['tool_evidence'][0]['turn']=='earlier'


@pytest.mark.asyncio
async def test_compiled_graph_repeated_question_still_runs_reply_model_with_prior_customer_reply():
    from agent.graph import workflow
    from langgraph.checkpoint.memory import MemorySaver
    from agent.state import create_turn_input
    graph=workflow.compile(checkpointer=MemorySaver())
    config={'configurable':{'thread_id':'dialogue-regression'}}
    planner=MagicMock();planner.bind_tools.return_value=planner
    planner.ainvoke=AsyncMock(side_effect=[
        AIMessage(content='',tool_calls=[{'name':'lookup_account','args':{'fields':'profile'},'id':'p'}]),
        AIMessage(content='内部决策：证据已足够。')])
    answer=AsyncMock();answer.ainvoke.side_effect=[AIMessage(content='您的等级为52级。'),AIMessage(content='按此前查到的记录，仍是52级。')]
    account=AsyncMock();account.name='lookup_account';account.ainvoke.return_value={'level':52}
    with patch('agent.nodes.reasoning._build_llm_from_settings',return_value=planner), \
         patch('agent.nodes.reasoning.get_all_tools',return_value=[]), \
         patch('agent.nodes.tool_exec.get_all_tools',return_value=[account]), \
         patch('agent.nodes.generate.get_all_tools',return_value=[]), \
         patch('agent.nodes.generate.get_chat_model',return_value=answer), \
         patch('app.services.long_term_memory.format_memory_prompt_block',new=AsyncMock(return_value='')):
        await graph.ainvoke(create_turn_input('s','10003','我的等级？'),config)
        result=await graph.ainvoke(create_turn_input('s','10003','我的等级？'),config)
    assert answer.ainvoke.await_count==2
    assert result['tool_calls']==[]
    assert result['metadata']['reply_generation']['mode']=='grounded_llm'
    assert result['final_response']=='按此前查到的记录，仍是52级。'
    messages=answer.ainvoke.call_args.args[0]
    assert messages[-2].type=='ai' and messages[-2].content=='您的等级为52级。'
    assert '内部决策' not in str(messages)


def test_claims_never_enter_tool_evidence_and_earlier_results_keep_scope():
    state=create_initial_state('s','10003','那一般要等多久？')
    state['messages']=[HumanMessage(content='充值648没到账'),
        ToolMessage(name='lookup_account',tool_call_id='a',content=json.dumps(ACCOUNT)),
        AIMessage(content='经查询648元订单已支付。'),HumanMessage(content=state['user_query'])]
    packet=evidence_context(state)
    assert '648' not in json.dumps(packet['tool_evidence'],ensure_ascii=False)
    assert '648' in json.dumps(packet['dialogue_context_not_evidence'],ensure_ascii=False)
    evidence=packet['tool_evidence'][0]
    assert evidence['turn']=='earlier'
    assert evidence['result']['data']['level']==52
    assert evidence['result']['data']['recharge_total']=='¥5,000'
    assert evidence['result']['data']['status']=='充值异常'
    assert '不是订单' in evidence['result']['scope']


def test_failed_retrieval_cannot_promote_candidate_answer_or_erase_business_facts():
    state=create_initial_state('s','10003','未到账怎么办？')
    state['messages']=[HumanMessage(content=state['user_query']),
        ToolMessage(name='lookup_account',tool_call_id='a',content=json.dumps(ACCOUNT)),
        ToolMessage(name='query_knowledge',tool_call_id='k',content=json.dumps({
            'has_answer':False,'answer':'保证一分钟到账','source_quote':'保证一分钟到账','sources':[{'text':'保证一分钟到账'}]}))]
    packet=evidence_context(state)
    assert packet['tool_evidence'][0]['result']['data']['level']==52
    assert '保证一分钟到账' not in json.dumps(packet,ensure_ascii=False)
    assert packet['tool_evidence'][1]['result']['has_answer'] is False
    assert tool_evidence('check_ticket',{'error':'timeout'})['data']['error']=='timeout'


@pytest.mark.asyncio
async def test_model_decides_tools_even_for_old_template_questions():
    from agent.nodes.reasoning import reasoning_node
    model=MagicMock();model.bind_tools.return_value=model
    model.ainvoke=AsyncMock(return_value=AIMessage(content='',tool_calls=[{
        'name':'lookup_account','args':{'fields':'profile'},'id':'p'}]))
    for query in ['我的等级和VIP是多少？','我现在几级呀','当前人物资料','充值648没到账']:
        state=create_initial_state('s','10003',query)
        with patch('agent.nodes.reasoning._build_llm_from_settings',return_value=model),patch('agent.nodes.reasoning.get_all_tools',return_value=[]):
            result=await reasoning_node(state)
        assert result['messages'][0].tool_calls[0]['args']=={'fields':'profile'}
        assert result['metadata']['reasoning']['intent']=='LLM工具调用决策'
    assert model.ainvoke.await_count==4


@pytest.mark.asyncio
async def test_knowledge_completion_does_not_short_circuit_personal_followup():
    from agent.nodes.reasoning import reasoning_node
    state=create_initial_state('s','10003','那一般多久能到？')
    quote='超过24小时未到账请提供凭证。'
    state['messages']=[HumanMessage(content='我充值648没到账'),HumanMessage(content=state['user_query']),
        ToolMessage(name='query_knowledge',tool_call_id='k',content=json.dumps({
            'has_answer':True,'source_quote':quote,'sources':[{'text':quote}]}))]
    state['tool_calls']=[{'tool':'query_knowledge'}]
    state['metadata']['knowledge_result']={'has_answer':True}
    model=MagicMock();model.bind_tools.return_value=model
    model.ainvoke=AsyncMock(return_value=AIMessage(content='',tool_calls=[{'name':'check_ticket','args':{},'id':'t'}]))
    with patch('agent.nodes.reasoning._build_llm_from_settings',return_value=model),patch('agent.nodes.reasoning.get_all_tools',return_value=[]):
        result=await reasoning_node(state)
    model.ainvoke.assert_awaited_once()
    assert result['messages'][0].tool_calls[0]['name']=='check_ticket'
    packet=json.loads(model.ainvoke.call_args.args[0][-1].content)
    assert '648' in str(packet['dialogue_context_not_evidence'])
    assert packet['tool_evidence'][0]['result']['verified_quote']==quote


@pytest.mark.asyncio
@pytest.mark.parametrize('name,data,reply',[
 ('lookup_account',ACCOUNT,'您的等级是52级，VIP等级为VIP3。'),
 ('check_ticket',{'tickets':[{'ticket_id':'TK-1','status':'pending'}]},'工单TK-1目前待处理。'),
 ('lookup_account',{'level':77,'vip_level':8},'您的等级是77级，VIP8。'),
])
async def test_all_business_replies_use_model_and_preserve_its_relevance_selection(name,data,reply):
    from agent.nodes.generate import generate_response_node
    state=create_initial_state('s','10003','请告诉我相关信息')
    state['messages']=[HumanMessage(content=state['user_query']),ToolMessage(name=name,tool_call_id='a',content=json.dumps(data))]
    model=AsyncMock();model.ainvoke.return_value=AIMessage(content=reply)
    with patch('agent.nodes.generate.get_chat_model',return_value=model):
        result=await generate_response_node(state)
    model.ainvoke.assert_awaited_once()
    assert result['final_response']==reply
    assert result['metadata']['reply_generation']['mode']=='grounded_llm'


@pytest.mark.asyncio
async def test_reads_run_concurrently_without_injecting_unrequested_tools_and_uid_is_trusted():
    import asyncio
    from agent.nodes.tool_exec import tool_exec_node
    entered=set();both=asyncio.Event()
    def make_tool(name,result):
        tool=AsyncMock();tool.name=name
        async def invoke(args):
            assert args['user_id']=='10003'
            entered.add(name)
            if len(entered)==2: both.set()
            await asyncio.wait_for(both.wait(),1)
            return result
        tool.ainvoke.side_effect=invoke
        return tool
    state=create_initial_state('s','10003','请查询')
    state['messages']=[AIMessage(content='',tool_calls=[{'name':n,'args':{'user_id':'10002'},'id':n} for n in ['lookup_account','check_ticket']])]
    with patch('agent.nodes.tool_exec.get_all_tools',return_value=[make_tool('lookup_account',ACCOUNT),make_tool('check_ticket',TICKETS)]):
        result=await tool_exec_node(state)
    assert len(result['tool_calls'])==2
    assert all(t['status']=='completed' for t in result['tool_calls'])
    assert 'account_facts' not in result['metadata']


def test_filtered_fields_support_profile_and_individual_columns():
    from app.services.account_service import _filter_fields
    assert _filter_fields(ACCOUNT,'profile')['level']==52
    assert _filter_fields(ACCOUNT,'level,vip_level')=={'level':52,'vip_level':3}
    assert 'error' in _filter_fields(ACCOUNT,'not_supported')


@pytest.mark.asyncio
async def test_answer_stream_is_model_tokens_not_a_synthetic_full_reply():
    from agent.nodes.generate import generate_response_node
    state=create_initial_state('s','10003','我的等级？')
    state['messages']=[HumanMessage(content=state['user_query'])]
    async def stream(model,messages,on_text):
        on_text('您的等级')
        on_text('是52级。')
        return '您的等级是52级。'
    with patch('agent.nodes.generate.get_chat_model'), \
         patch('agent.nodes.generate.get_config',return_value={'configurable':{'public_stream':True}}), \
         patch('agent.nodes.generate.llm_stream',side_effect=stream) as model_stream, \
         patch('agent.nodes.generate.emit_event') as events:
        result=await generate_response_node(state)
    model_stream.assert_awaited_once()
    assert [call.args[0]['text'] for call in events.call_args_list]==['您的等级','是52级。']
    assert result['final_response']=='您的等级是52级。'


@pytest.mark.asyncio
async def test_abnormal_account_does_not_trigger_an_unrequested_ticket_dump():
    from agent.nodes.tool_exec import tool_exec_node
    state=create_initial_state('s','10003','我的等级？')
    state['messages']=[AIMessage(content='',tool_calls=[{'name':'lookup_account','args':{'fields':'profile'},'id':'a'}])]
    tool=AsyncMock();tool.name='lookup_account';tool.ainvoke.return_value=ACCOUNT
    with patch('agent.nodes.tool_exec.get_all_tools',return_value=[tool]), \
         patch('app.services.ticket_service.check_ticket_core') as tickets:
        result=await tool_exec_node(state)
    tickets.assert_not_called()
    assert [call['tool'] for call in result['tool_calls']]==['lookup_account']


@pytest.mark.asyncio
@pytest.mark.parametrize('status',['banned','recharge_abnormal','login_abnormal'])
async def test_incident_evidence_dependency_is_based_on_data_not_question_words(status):
    from agent.nodes.tool_exec import tool_exec_node
    state=create_initial_state('s','10003','请核实刚才的事情')
    state['messages']=[AIMessage(content='',tool_calls=[{'name':'lookup_account','args':{'fields':'status','user_id':'10002'},'id':'a'}])]
    account=AsyncMock();account.name='lookup_account';account.ainvoke.return_value={'status':status}
    tickets=AsyncMock();tickets.name='check_ticket';tickets.ainvoke.return_value=TICKETS
    with patch('agent.nodes.tool_exec.get_all_tools',return_value=[account,tickets]):
        result=await tool_exec_node(state)
    assert tickets.ainvoke.call_args.args[0]['user_id']=='10003'
    assert result['tool_calls'][-1]['origin']=='account_case_evidence_dependency'
    assert result['messages'][-2].tool_calls[0]['id']==result['messages'][-1].tool_call_id


@pytest.mark.asyncio
async def test_reply_model_can_request_missing_evidence_before_answering():
    from agent.nodes.generate import generate_response_node
    from agent.graph import route_from_generation
    state=create_initial_state('s','10003','那多久能到账？')
    state['messages']=[HumanMessage(content=state['user_query'])]
    model=MagicMock();model.bind_tools.return_value=model
    model.ainvoke=AsyncMock(return_value=AIMessage(content='',tool_calls=[{'name':'check_ticket','args':{},'id':'t'}]))
    with patch('agent.nodes.generate.get_chat_model',return_value=model),patch('agent.nodes.generate.get_all_tools',return_value=['tool']):
        result=await generate_response_node(state)
    assert 'final_response' not in result
    state['messages']+=result['messages']
    assert await route_from_generation(state)=='tool_exec'
    model.ainvoke.return_value=AIMessage(content='您的工单仍在处理中，暂无确切到账时限。')
    with patch('agent.nodes.generate.get_chat_model',return_value=model),patch('agent.nodes.generate.get_all_tools',return_value=['tool']):
        result=await generate_response_node(state)
    state['messages']+=result['messages']
    assert await route_from_generation(state)=='finish'
    assert result['final_response']==model.ainvoke.return_value.content


@pytest.mark.asyncio
async def test_stream_preserves_split_tool_arguments_and_does_not_fake_text():
    from langchain_core.messages import AIMessageChunk
    from app.core.llm import llm_stream_message
    model=MagicMock()
    async def chunks(messages):
        yield AIMessageChunk(content='',tool_call_chunks=[{'name':'lookup_account','args':'{"fields":','id':'a','index':0}])
        yield AIMessageChunk(content='',tool_call_chunks=[{'name':None,'args':'"profile"}','id':None,'index':0}])
    model.astream=chunks
    emitted=[]
    result=await llm_stream_message(model,[],emitted.append)
    assert result.tool_calls[0]['args']=={'fields':'profile'}
    assert emitted==[]
