"""Read-only model experiment; overrides are confined to this subprocess."""
import asyncio
import json
import sys
import time
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import httpx
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from app.core.config import get_settings
from app.core.llm import close_llm_clients
from agent.graph import workflow
from agent.state import create_turn_input
from agent.nodes.generate import generate_response_node

QUESTION = '我的充值记录有异常吗'
OUTPUT = Path('/tmp/recharge-model-comparison.json')
FOLLOWUP = '--followup' in sys.argv
if FOLLOWUP:
    OUTPUT = Path('/tmp/recharge-model-followup.json')

# Fixed fictional fixture from scripts/mysql/init.sql; never read a player database.
FIXTURE = {'status':'recharge_abnormal','ban_reason':None,'recharge_total':5000.0,
           'abnormal_detail':'充值订单已支付但未到账，正在核实支付渠道记录'}
def fixture_result(fields):
    groups = {'status':['status','ban_reason'],'recharge':['recharge_total','abnormal_detail']}
    selected = [g.strip() for g in fields.split(',') if g.strip()] if fields else list(groups)
    return {key:FIXTURE[key] for group in selected for key in groups.get(group,[])}

async def fixture_lookup(args):
    return fixture_result(args.get('fields',''))

async def disabled_fixture_tool(args):
    return {'error':'This isolated recharge experiment has no external data tools'}

async def no_visitor_memory(*args, **kwargs):
    return ''

async def main():
    settings = get_settings()
    original = (settings.REASONING_MODEL_NAME, settings.GENERATE_MODEL_NAME)
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.get((settings.LLM_BASE_URL or 'https://dashscope.aliyuncs.com/compatible-mode/v1').rstrip('/') + '/models',
                                    headers={'Authorization':'Bearer '+settings.DASHSCOPE_API_KEY})
        response.raise_for_status()
        available = [m['id'] for m in response.json()['data'] if 'qwen' in m['id'].lower() and 'max' in m['id'].lower()]
    print(json.dumps({'current_reasoning':original[0], 'current_generate':original[1], 'available_max_models':available}, ensure_ascii=False), flush=True)
    if '--list' in sys.argv:
        return
    max_model = next((name for name in ('qwen3.8-max','qwen3.7-max','qwen3-max','qwen-max-latest','qwen-max') if name in available), None)
    assert max_model, 'No available Max model; inspect model list'
    models = {'flash_reasoning': original[0], 'flash_generate': original[1], 'max': max_model}
    graph = workflow.compile()
    from agent.tools import get_all_tools
    from agent.tools.mcp_client import init_mcp_client, close_mcp_client
    await init_mcp_client(settings.MCP_SERVER_URL.rstrip('/') + '/mcp')
    schemas = get_all_tools()
    fixture_tools = [SimpleNamespace(name=t.name, ainvoke=fixture_lookup if t.name=='lookup_account' else disabled_fixture_tool) for t in schemas]
    rows = []
    print('Comparison models: '+json.dumps(models), flush=True)
    try:
        # Change one stage at a time; fresh graph input for every run.
        cases = [(r,g,'fresh') for r,g in ((original[0],original[1]), (max_model,original[1]),
                                         (original[0],max_model), (max_model,max_model))]
        if FOLLOWUP:
            cases = [(r,g,context) for context in ('resolved_history','fresh_streaming')
                     for r,g in ((original[0],original[1]),(max_model,max_model))]
        for reasoning, generate, context in cases:
            settings.REASONING_MODEL_NAME, settings.GENERATE_MODEL_NAME = reasoning, generate
            for repetition in range(3):
                start = time.monotonic()
                try:
                    state = create_turn_input('10003_modelcompare_'+uuid.uuid4().hex[:12], '10003', QUESTION)
                    if context == 'resolved_history':
                        state['messages'] = [HumanMessage(content='我之前的充值工单解决了吗？'),
                            AIMessage(content='',tool_calls=[{'name':'check_ticket','args':{'user_id':'10003','ticket_id':'TK-DEMO-DONE-10003'},'id':'prior_check','type':'tool_call'}]),
                            ToolMessage(name='check_ticket',tool_call_id='prior_check',content=json.dumps({'found':True,'ticket_id':'TK-DEMO-DONE-10003',
                            'status':'resolved','agent_reply':'历史订单已核实并补单完成，玩家已确认到账。'},ensure_ascii=False)),
                            AIMessage(content='此前这笔充值工单已解决，历史订单已经补单到账。'), HumanMessage(content=QUESTION)]
                    with patch('agent.nodes.tool_exec.get_all_tools', return_value=fixture_tools), \
                         patch('app.services.long_term_memory.format_memory_prompt_block', new=no_visitor_memory):
                        result = await graph.ainvoke(state, {'recursion_limit':30,'configurable':{'public_stream':context=='fresh_streaming'}})
                    row = {'phase':'full_flow', 'context':context,'reasoning':reasoning,'generate':generate,'repeat':repetition+1,
                           'reply':result.get('final_response'), 'tools':result.get('tool_calls'),
                           'decision_messages':[{'content':m.content,'tool_calls':m.tool_calls} for m in result['messages'] if isinstance(m,AIMessage)]}
                except Exception as exc:
                    row = {'phase':'full_flow','context':context,'reasoning':reasoning,'generate':generate,'repeat':repetition+1,'error':type(exc).__name__+': '+str(exc)[:200]}
                row['seconds'] = round(time.monotonic()-start,2)
                rows.append(row)
                OUTPUT.write_text(json.dumps({'models':models,'question':QUESTION,'runs':rows},ensure_ascii=False,indent=2))
                print(json.dumps(row,ensure_ascii=False),flush=True)
        # Feed exactly the same authoritative tool evidence to each generator.
        for fields in (() if FOLLOWUP else ('status','recharge','')):
            evidence = fixture_result(fields)
            for generate in (original[1],max_model):
                settings.GENERATE_MODEL_NAME = generate
                content = json.dumps(evidence,ensure_ascii=False)
                state = {'user_id':'10003','user_query':QUESTION,'metadata':{},
                         'messages':[HumanMessage(content=QUESTION),ToolMessage(name='lookup_account',tool_call_id='controlled',content=content),
                                     AIMessage(content='请根据充值查询结果回答玩家。')],
                         'tool_calls':[{'tool':'lookup_account','input':{'user_id':'10003','fields':fields},'output':content,'status':'completed'}]}
                try:
                    result = await generate_response_node(state)
                    row = {'phase':'same_evidence','generate':generate,'fields':fields,'evidence':evidence,'reply':result['final_response']}
                except Exception as exc:
                    row = {'phase':'same_evidence','generate':generate,'fields':fields,'error':type(exc).__name__+': '+str(exc)[:200]}
                rows.append(row)
                OUTPUT.write_text(json.dumps({'models':models,'question':QUESTION,'runs':rows},ensure_ascii=False,indent=2))
                print(json.dumps(row,ensure_ascii=False),flush=True)
    finally:
        settings.REASONING_MODEL_NAME, settings.GENERATE_MODEL_NAME = original
        await close_llm_clients()
        await close_mcp_client()

asyncio.run(main())
