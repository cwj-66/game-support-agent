"""接手摘要与回复草稿：已核实只来自工具记录，模型失败不影响接待。"""
import json
from unittest.mock import AsyncMock, patch

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from app.services import assist


def tool(name, **data):
    return ToolMessage(name=name, tool_call_id=name, content=json.dumps(data, ensure_ascii=False))


MESSAGES = [
    HumanMessage(content='我充了648没到账'),
    tool('lookup_account', status='recharge_abnormal', abnormal_detail='支付渠道核实中'),
    tool('check_ticket', tickets=[{'ticket_id': 'TK-1', 'status': 'processing', 'agent_reply': '正在核实'},
                                  {'ticket_id': 'TK-2', 'status': 'resolved', 'agent_reply': '已补发'}]),
    tool('query_knowledge', has_answer=True, source_quote='提供商户订单号'),
    AIMessage(content='工单 TK-1 处理中。'),
]


def test_verified_facts_come_only_from_tool_records():
    assert assist.verified_facts(MESSAGES) == ['账号充值异常：支付渠道核实中', '工单 TK-1 处理中：正在核实']
    assert assist.verified_facts([HumanMessage(content='我充了648'), tool('lookup_account', error='timeout')]) == []


@pytest.mark.asyncio
async def test_summary_separates_player_claims():
    ask = AsyncMock(return_value='```json\n{"issue":"充值未到账","unverified":["充值648元"," "]}\n```')
    with patch.object(assist, '_ask', ask):
        result = await assist.handoff_summary(MESSAGES)
    assert result == {'issue': '充值未到账', 'verified': assist.verified_facts(MESSAGES), 'unverified': ['充值648元']}


@pytest.mark.asyncio
@pytest.mark.parametrize('answer', [RuntimeError('quota'), '不是 JSON'])
async def test_summary_survives_model_failure(answer):
    ask = AsyncMock(side_effect=answer) if isinstance(answer, Exception) else AsyncMock(return_value=answer)
    with patch.object(assist, '_ask', ask):
        result = await assist.handoff_summary(MESSAGES)
    assert result['issue'] == '' and result['verified'] and result['unverified'] == []


@pytest.mark.asyncio
async def test_draft_receives_facts_and_rules_but_never_writes_to_the_session():
    ask = AsyncMock(return_value='您好')
    with patch.object(assist, '_ask', ask), patch('app.core.checkpoint_helper.append_session_messages') as write:
        assert await assist.reply_draft(MESSAGES) == '您好'
    assert '提供商户订单号' in ask.await_args.args[1] and '工单 TK-1' in ask.await_args.args[1]
    write.assert_not_called()
