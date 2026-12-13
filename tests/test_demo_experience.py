import json
from unittest.mock import AsyncMock, patch

import pytest
from langchain_core.messages import AIMessage, ToolMessage

from agent.state import create_initial_state
from app.models.ticket import Ticket


@pytest.mark.asyncio
async def test_only_model_selected_tools_execute_under_authenticated_player():
    from agent.nodes.tool_exec import tool_exec_node
    state = create_initial_state('demo', '10002', '我的账号为什么被封了？')
    state['messages'] = [AIMessage(content='', tool_calls=[
        {'name': name, 'id': name, 'args': {'user_id': '10003'}}
        for name in ['lookup_account', 'check_ticket']])]
    account = AsyncMock(); account.name = 'lookup_account'
    account.ainvoke.return_value = {'status': 'banned', 'ban_reason': '使用外挂程序'}
    tickets = AsyncMock(); tickets.name = 'check_ticket'
    tickets.ainvoke.return_value = {'tickets': [{'ticket_id': 'TK-20261001-2001', 'status': 'escalated', 'priority': 'P0'}]}
    with patch('agent.nodes.tool_exec.get_all_tools', return_value=[account, tickets]):
        result = await tool_exec_node(state)
    for tool in [account, tickets]:
        assert tool.ainvoke.call_args.args[0]['user_id'] == '10002'
    assert [record['tool'] for record in result['tool_calls']] == ['lookup_account', 'check_ticket']
    assert all(isinstance(m, ToolMessage) for m in result['messages'])
    assert 'ban_context' not in result['metadata']


def test_appeal_query_is_scoped_and_ignores_other_ticket_types():
    from app.services.ticket_service import check_appeal_tickets_core
    tickets = [Ticket(ticket_id=str(index), player_uid=uid, title='申请解封', description='申诉', category=category)
               for index, (uid, category) in enumerate([('10002', 'account_ban'), ('10003', 'account_ban'), ('10002', 'payment')])]
    with patch('app.repositories.database.list_tickets', return_value=(tickets, 3)) as query:
        result = check_appeal_tickets_core('10002')
    query.assert_called_once_with(player_uid='10002', page=1, page_size=100)
    assert [ticket['ticket_id'] for ticket in result['tickets']] == ['0']


def test_chinese_main_answer_uses_translations_and_keeps_english_for_english_users():
    from agent.nodes.generate import _chinese_knowledge_reply
    text = "琉形蜃境（Veluriyam Mirage），完成 Daiya's Three-Day Reverie，打开 Precious Chest。"
    reply = _chinese_knowledge_reply(text, '怎么获得海报？')
    assert reply == '琉形蜃境，完成 黛依阿的三日遐想，打开 珍贵宝箱。'
    assert _chinese_knowledge_reply(text, 'How to obtain the poster?') == text


@pytest.mark.asyncio
async def test_ban_reply_uses_same_model_evidence_pipeline():
    from agent.nodes.generate import generate_response_node
    state = create_initial_state('demo', '10002', '为什么被封？')
    state['messages'] = [
        ToolMessage(name='lookup_account', tool_call_id='account', content=json.dumps({'status':'banned','ban_reason':'使用外挂程序'})),
        ToolMessage(name='check_ticket', tool_call_id='ticket', content=json.dumps({'tickets':[{'ticket_id':'TK-20261001-2001','status':'escalated','priority':'P0'}]})),
    ]
    model = AsyncMock()
    model.ainvoke.return_value = AIMessage(content='您的账号因使用外挂程序被封禁；已有申诉工单 TK-20261001-2001，已升级，优先级 P0。您要查看该工单吗？')
    with patch('agent.nodes.generate.get_chat_model', return_value=model):
        result = await generate_response_node(state)
    model.ainvoke.assert_awaited_once()
    packet = json.loads(model.ainvoke.call_args.args[0][1].content.split('\n',1)[1])
    assert packet['tool_evidence'][0]['result']['data']['ban_reason'] == '使用外挂程序'
    assert packet['tool_evidence'][1]['result']['data']['tickets'][0]['status'] == '已升级'
    assert result['final_response'] == model.ainvoke.return_value.content
