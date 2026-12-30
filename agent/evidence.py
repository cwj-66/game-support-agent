"""One provenance boundary for planning and answering, independent of question wording.

Dialogue is context, never a ledger. Only tool results enter the evidence list.
Original messages remain in the checkpoint for audit; models receive this view.
"""
import json
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage, SystemMessage
from app.services.human_chat import is_system_event
from .account_facts import STATUS_LABELS, money_text
from .tools.knowledge_answer import _quote_matches_source


def _display_values(value):
    if isinstance(value, list):
        return [_display_values(item) for item in value]
    if not isinstance(value, dict):
        return value
    result = {}
    for key, item in value.items():
        if key == 'status' and isinstance(item, str) and item in STATUS_LABELS:
            result[key] = STATUS_LABELS[item]
        elif key == 'recharge_total' and item is not None:
            result[key] = '¥' + money_text(item)
        else:
            result[key] = _display_values(item)
    return result


def tool_evidence(name, content):
    try:
        data = json.loads(content) if isinstance(content, str) else content
    except (TypeError, ValueError):
        # Offer outcomes can be text; malformed read results are not facts.
        return {'operation_result': content} if name.startswith('propose_') else {'error': '查询未返回有效记录'}
    if not isinstance(data, dict):
        return {'error': '查询未返回有效记录'}
    if name == 'query_knowledge':
        quote = str(data.get('source_quote') or '')
        supported = bool(data.get('has_answer') and _quote_matches_source(quote, data.get('sources') or []))
        return {
            'scope': '已检索的公共知识片段，不是整库穷举；未提及时效或规则不代表系统没有该规定。不能证明个人订单或账号状态。',
            'has_answer': supported,
            'error': data.get('error'),
            # Never promote the extraction model's prose or rejected passages to evidence.
            'verified_quote': quote if supported else '',
        }
    limits = {
        'lookup_account': '账号字段仅证明字段本身。累计充值不是订单；异常说明未关联订单号或金额，不能证明用户所述那一笔已支付。未返回的字段不等于不存在。',
        'check_ticket': '仅证明返回的工单记录；历史已解决工单不代表当前异常已解决。列表可能分页，未返回不等于不存在。',
    }
    return {'scope': limits.get(name, '已执行操作的结果'), 'data': _display_values(data)}


def evidence_context(state):
    messages = state.get('messages', [])
    last_user = max((i for i, m in enumerate(messages) if isinstance(m, HumanMessage)), default=-1)
    calls, evidence, dialogue = {}, [], []
    previous_reply = None

    def append_reply(text):
        dialogue.append({'speaker': 'assistant', 'content': text, 'authority': '仅供理解对话，不是事实证据'})

    for i, message in enumerate(messages):
        if isinstance(message, AIMessage) and message.tool_calls:
            calls.update({call['id']: call for call in message.tool_calls})
        elif isinstance(message, ToolMessage):
            call = calls.get(message.tool_call_id, {})
            request = dict(call.get('args', {}))
            if message.name in ('lookup_account', 'check_ticket'):
                request['user_id'] = state.get('user_id')
            evidence.append({
                'source': message.name,
                'turn': 'current' if i > last_user else 'earlier',
                'request': request,
                'result': tool_evidence(message.name or '', message.content),
            })
        elif isinstance(message, HumanMessage):
            # Only the last plain AI message of a completed turn is the customer reply.
            # Planning messages also use AIMessage, but were never shown to the player.
            if previous_reply is not None:
                append_reply(previous_reply)
            dialogue.append({'speaker': 'user', 'content': message.content, 'authority': '用户陈述，尚未经系统核实'})
            previous_reply = None
        elif isinstance(message, AIMessage) and i < last_user and message.content:
            if is_system_event(message):
                continue
            if (message.additional_kwargs or {}).get('human_source'):
                # 人工可以连续回复多次。每条都是对话上下文，不能作为工具核验结果。
                if previous_reply is not None:
                    append_reply(previous_reply)
                    previous_reply = None
                append_reply(message.content)
            else:
                previous_reply = message.content
    metadata = state.get('metadata') or {}
    # Also support persisted/compact states which retain the validated retrieval result.
    if metadata.get('knowledge_result') is not None and not any(e['source'] == 'query_knowledge' and e['turn'] == 'current' for e in evidence):
        evidence.append({'source': 'query_knowledge', 'turn': 'current', 'result': tool_evidence('query_knowledge', metadata['knowledge_result'])})
    return {
        'current_player_uid': state.get('user_id'),
        'question': state.get('user_query', ''),
        'dialogue_context_not_evidence': dialogue,
        'tool_evidence': evidence,
        'available_confirmation': {'ticket': state.get('ticket_offer'), 'human': state.get('human_offer')},
        'operation_outcome': metadata.get('ticket_resolution_reply'),
    }


def evidence_json(state):
    return json.dumps(evidence_context(state), ensure_ascii=False)


def response_messages(state, system_prompt):
    """Preserve conversational roles while keeping tool evidence explicitly separate."""
    packet = evidence_context(state)
    dialogue = packet.pop('dialogue_context_not_evidence')
    packet['dialogue_context_channel'] = '随后的用户和助手消息仅供理解对话；它们不是工具证据。'
    messages = [SystemMessage(content=system_prompt),
                HumanMessage(content='工具证据与操作结果：\n' + json.dumps(packet, ensure_ascii=False))]
    for turn in dialogue:
        cls = HumanMessage if turn['speaker'] == 'user' else AIMessage
        messages.append(cls(content=turn['content']))
    if not dialogue or dialogue[-1]['speaker'] != 'user' or dialogue[-1]['content'] != state.get('user_query', ''):
        messages.append(HumanMessage(content=state.get('user_query', '')))
    return messages
