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
    tool('query_knowledge', has_answer=True, source_quote='提供商户订单号', sources=[{'text': '提供商户订单号'}]),
    AIMessage(content='工单 TK-1 处理中。'),
]


def test_verified_facts_come_only_from_tool_records():
    assert assist.verified_facts(MESSAGES) == ['账号充值异常（未关联具体订单）', '工单 TK-1 处理中：正在核实']
    assert assist.verified_facts([HumanMessage(content='我充了648'), tool('lookup_account', error='timeout')]) == []


@pytest.mark.asyncio
@pytest.mark.parametrize('status', [None, 'recharge_abnormal'])
async def test_ambiguous_account_note_does_not_certify_a_payment_in_handoff_or_draft(status):
    fields = {'abnormal_detail': '充值订单已支付但未到账，正在核实支付渠道记录', 'recharge_total': 5000.0}
    if status:
        fields['status'] = status
    history = [
        HumanMessage(content='累计充值能证明我的 5000 元订单已经扣款成功吗？'),
        tool('lookup_account', **fields),
        tool('check_ticket', tickets=[
            {'ticket_id': 'TK-10003', 'status': 'processing', 'agent_reply': '正在与支付渠道核实'},
            {'ticket_id': 'TK-PAST', 'status': 'resolved', 'agent_reply': '历史订单已补单'},
        ]),
    ]
    ask = AsyncMock(side_effect=['{"issue":"核对付款结果","unverified":["这笔付款是否成功"]}', '付款结果尚待核实'])
    with patch.object(assist, '_ask', ask):
        summary = await assist.handoff_summary(history)
        await assist.reply_draft(history)
    for facts in [' '.join(summary['verified']), *[call.args[1].split('【对话】')[0] for call in ask.await_args_list]]:
        assert '累计充值 ¥5,000' in facts and '未关联具体订单' in facts
        assert '已支付' not in facts and '历史订单已补单' not in facts and '扣款成功' not in facts
        assert 'TK-10003 处理中' in facts and '正在与支付渠道核实' in facts


def test_exact_history_lookup_keeps_requested_ticket_separate_from_current_case():
    past = dict(ticket_id='TK-PAST', status='resolved', agent_reply='历史订单已补单')
    active = dict(ticket_id='TK-ACTIVE', status='processing', agent_reply='正在核查')
    recent = tool('check_ticket', tickets=[active, past])
    exact = tool('check_ticket', found=True, **past)
    assert assist.verified_facts([recent]) == ['工单 TK-ACTIVE 处理中：正在核查']
    assert assist.verified_facts([recent, exact]) == ['历史工单 TK-PAST 已解决：历史订单已补单', '工单 TK-ACTIVE 处理中：正在核查']
    assert assist.verified_facts([exact, recent]).count('历史工单 TK-PAST 已解决：历史订单已补单') == 1
    assert assist.verified_facts([tool('check_ticket', found=False, **past)]) == []


def test_latest_direct_ticket_is_not_lost_among_an_earlier_full_list():
    many = [{'ticket_id': f'TK-{n}', 'status': 'pending'} for n in range(5)]
    history = [tool('check_ticket', tickets=many),
               tool('check_ticket', found=True, ticket_id='TK-4', status='processing', agent_reply='正在核查')]
    lines = assist.verified_facts(history)
    assert len(lines) == 4 and lines[0] == '工单 TK-4 处理中：正在核查'
    assert 'TK-4 待处理' not in ' '.join(lines)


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


@pytest.mark.asyncio
@pytest.mark.parametrize("lookups", [
    [dict(level=45, recharge_total=1280.0)],
    [dict(level=45, nickname='玩家1', vip_level=0), dict(recharge_total=1280.0)],
    [dict(status='normal', level=31, recharge_total=10), dict(level=45), dict(recharge_total='1280.00'),
     dict(status='duplicate'), dict(error='timeout')],
])
async def test_reviewer_gets_account_fields_even_when_status_was_not_requested(lookups):
    history = [HumanMessage(content='我的等级和累计充值？'),
               *[tool('lookup_account', **lookup) for lookup in lookups],
               AIMessage(content='未经核实的旧回复 88 级，648 元已到账。')]
    ask = AsyncMock(side_effect=[RuntimeError('offline'), '草稿'])
    with patch.object(assist, '_ask', ask):
        summary = await assist.handoff_summary(history)
        await assist.reply_draft(history)
    for text in [' '.join(summary['verified']), ask.await_args.args[1].split('【规定原文】')[0]]:
        assert '45 级' in text and '累计充值 ¥1,280' in text
        assert '88' not in text and '648' not in text and 'duplicate' not in text and '31 级' not in text
    if lookups[0].get('status') == 'normal':
        assert '账号正常' in ' '.join(summary['verified'])


def test_profile_preserves_zero_and_forgets_invalidated_or_missing_values():
    history = [tool('lookup_account', vip_level=0, level=5, server_id='一区', recharge_total=0),
               tool('lookup_account', last_login='2026-01-15T13:22:00Z')]
    text = ' '.join(assist.verified_facts(history))
    assert all(key in text for key in ('VIP 0', '5 级', '一区', '累计充值 ¥0', '2026-01-15'))
    assert '累计充值' not in ' '.join(assist.verified_facts(history + [tool('lookup_account', recharge_total=None)]))
    assert '¥' not in ' '.join(assist.verified_facts([tool('lookup_account', recharge_total='NaN')]))
    assert assist.verified_facts(history + [tool('lookup_account', status='unknown')]) == ['账号暂未查到']
    assert assist.verified_facts([HumanMessage(content='45 级'), AIMessage(content='累计充值 1280 元')]) == []


@pytest.mark.asyncio
async def test_draft_does_not_promote_unverified_quote_or_claims():
    ask = AsyncMock(return_value='仍需核对')
    history = [HumanMessage(content='我充了648没到账'),
               tool('lookup_account', recharge_total=5000.50),
               tool('query_knowledge', has_answer=True, source_quote='到账保证', sources=[{'text': '其他内容'}]),
               tool('query_knowledge', has_answer=True, source_quote='直接解封')]
    with patch.object(assist, '_ask', ask):
        await assist.reply_draft(history)
    prompt, content = ask.await_args.args
    assert '5,000.50' in content and '单笔' in prompt and '648' not in content.split('【对话】')[0]
    assert '到账保证' not in content and '直接解封' not in content
