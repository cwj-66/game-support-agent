"""工具执行节点：按 tool_calls 分发执行。"""

import asyncio
import json
from datetime import datetime, timezone
from uuid import uuid4
from typing import Dict, Any, List

from langchain_core.messages import AIMessage, ToolMessage

from ..state import AgentState
from ..tools import get_all_tools
from app.core.config import get_settings
from app.core.resilience import guarded_call

MAX_REACT_ROUNDS = 5


def _read_key(name: str, args: dict) -> tuple[str, str]:
    # 与 RAGClient 的缓存键一致，只忽略问题首尾空白，保留原始调用参数。
    if name == "query_knowledge" and isinstance(args.get("question"), str):
        args = {**args, "question": args["question"].strip()}
    return name, json.dumps(args, sort_keys=True, ensure_ascii=False)


def _tool_result_text(result: Any) -> str:
    """将 MCP 文本内容块还原为工具返回的 JSON 文本。"""
    if isinstance(result, list):
        texts = [item["text"] for item in result
                 if isinstance(item, dict) and item.get("type") == "text"]
        if texts:
            return "\n".join(texts)
    if isinstance(result, dict) or isinstance(result, list):
        return json.dumps(result, ensure_ascii=False)
    return str(result)


async def _invoke_query(tool, name, args, settings):
    """Read tools may run concurrently; verified visitor scope stays in contextvars."""
    from app.services.demo_tickets import ticket_visitor
    timeout = (settings.MCP_KNOWLEDGE_TIMEOUT_SECONDS if name == 'query_knowledge'
               else settings.MCP_TOOL_TIMEOUT_SECONDS)
    if name == 'check_ticket' and ticket_visitor.get():
        from app.core.blocking import run_blocking
        from app.services.ticket_service import check_ticket_core
        return await asyncio.wait_for(run_blocking(check_ticket_core, args['user_id'], args.get('ticket_id', '')), timeout)
    return await guarded_call('mcp', lambda: asyncio.wait_for(tool.ainvoke(args), timeout), retries=0)


def _needs_case_evidence(record):
    """Account incident reads require case evidence before suggesting a next action.

    This is a read-tool dependency, not an utterance router or a reply template.
    Profile/login-only projections do not acquire unrelated case records.
    """
    if record.get('tool') != 'lookup_account' or record.get('status') != 'completed' or record.get('duplicate'):
        return False
    fields = record.get('input', {}).get('fields') or ''
    fields = {field.strip() for field in fields.split(',') if field.strip()} if isinstance(fields, str) else set(fields)
    if fields and not fields.intersection({'status', 'recharge', 'ban_reason', 'abnormal_detail'}):
        return False
    try:
        data = json.loads(record.get('output', '{}'))
    except (ValueError, TypeError):
        return False
    if not isinstance(data, dict) or data.get('error'):
        return False
    return bool(data.get('ban_reason') or data.get('abnormal_detail') or
                data.get('status') not in (None, '', 'normal', 'unknown', 'not_found'))


from ..events import emit_event
from app.services.execution_trace import TOOLS


async def tool_exec_node(state: AgentState) -> Dict[str, Any]:
    """执行 AIMessage 中的 tool_calls，写回 ToolMessage。"""
    messages = state.get("messages", [])

    last_ai: AIMessage | None = None
    for msg in reversed(messages):
        if isinstance(msg, AIMessage) and getattr(msg, "tool_calls", None):
            last_ai = msg
            break

    if not last_ai:
        return {"node_trace": ["tool_exec"]}

    settings = get_settings()
    tools_map = {t.name: t for t in get_all_tools(state.get("user_id", ""))}
    tool_messages: List[AIMessage | ToolMessage] = []
    tool_call_records: List[Dict[str, Any]] = []
    metadata = state.get("metadata", {})

    prev_tool_calls = state.get("tool_calls", [])
    current_round = len(prev_tool_calls) + 1

    if current_round >= MAX_REACT_ROUNDS:
        metadata["max_rounds_reached"] = True
        return {
            "messages": [ToolMessage(
                content="已到最大查询轮次。请基于已有信息给用户最终回复。"
                        "如果未能解决问题，请如实说明情况并询问是否需要创建工单由专员跟进。",
                name="system_info",
                tool_call_id="_max_rounds",
            )],
            "tool_calls": prev_tool_calls,
            "metadata": metadata,
            "node_trace": ["tool_exec"],
        }

    for tc in last_ai.tool_calls:
        if tc["name"] == "propose_ticket":
            issue_type = tc["args"].get("issue_type", "other")
            summary = tc["args"].get("summary", "")
            from app.core.blocking import run_blocking
            from app.services.ticket_service import expedite_existing_ticket, existing_ticket_reply, find_existing_ticket
            emit_event({'type': 'tool', 'id': tc['id'], 'name': 'check_ticket', 'label': '检查重复工单', 'status': 'running'})
            try:
                # 重测只看会怎么答，不能真的给玩家的工单加急。
                check = find_existing_ticket if metadata.get("read_only") else expedite_existing_ticket
                existing = await run_blocking(check, state.get('user_id', ''), issue_type, summary)
                reply = existing_ticket_reply(existing.ticket_id) if existing else None
                status = 'completed'
            except Exception:
                existing = None
                reply = '暂时无法核对已有工单，为避免重复提交，本次没有创建工单。请稍后再试。'
                status = 'failed'
            emit_event({'type': 'tool', 'id': tc['id'], 'name': 'check_ticket', 'label': '检查重复工单', 'status': status})
            record = {'tool': 'check_ticket', 'input': {'user_id': state.get('user_id', '')}, 'status': status,
                      'output': reply or '未找到相同问题的未完成工单'}
            if reply:
                metadata['ticket_offer_pending'] = False
                metadata['ticket_resolution_reply'] = reply
                return {'ticket_offer': None, 'metadata': metadata, 'node_trace': ['tool_exec'],
                        'tool_calls': prev_tool_calls + [record],
                        'messages': [ToolMessage(content=reply, name='propose_ticket', tool_call_id=tc['id'])]}
            metadata["ticket_offer_pending"] = True
            return {
                "ticket_offer": {
                    "offer_id": uuid4().hex,
                    "issue_type": issue_type,
                    "summary": summary,
                },
                "messages": [ToolMessage(
                    content="工单尚未提交。界面会在你的回复后面显示工单内容和「创建工单」按钮，由用户自己确认。只回复一句短话，请用户核对后点「创建工单」；不重复工单内容，不描述界面。",
                    name="propose_ticket",
                    tool_call_id=tc["id"],
                )],
                "metadata": metadata,
                "tool_calls": prev_tool_calls + [record],
                "node_trace": ["tool_exec"],
            }

        if tc["name"] == "propose_human_escalation":
            summary = tc["args"].get("summary", "")
            metadata["human_offer_pending"] = True
            return {
                "human_offer": {
                    "offer_id": uuid4().hex,
                    "summary": summary,
                },
                "messages": [ToolMessage(
                    content="目前尚未转接。界面会在你的回复后面显示「转接人工」按钮，由用户自己确认。"
                            "只回复一句短话，例如「好的，点「转接人工」确认就行。」；不说已经发起或正在转接；"
                            "不总结问题，不描述界面。",
                    name="propose_human_escalation",
                    tool_call_id=tc["id"],
                )],
                "metadata": metadata,
                "node_trace": ["tool_exec"],
            }

    # Batch only independent reads selected by the model. Mutations above remain sequential.
    # create_turn_input 每条玩家消息重置 tool_calls。历史消息不参与本轮去重。
    seen = {
        _read_key(r["tool"], r["input"]): r for r in prev_tool_calls
        if r.get("tool") and isinstance(r.get("input"), dict)
    }
    prepared = []
    scheduled, signatures = {}, set(seen)
    for call in last_ai.tool_calls:
        name = call['name']
        args = dict(call['args'])
        # 账号/工单查询强制使用 JWT 验证的 user_id，签名和实际调用共用一份参数。
        if name in ('lookup_account', 'check_ticket'):
            args['user_id'] = state.get('user_id', '')
        signature = _read_key(name, args)
        prepared.append((call["id"], name, args, signature))
        if name in ('lookup_account', 'check_ticket', 'query_knowledge') and name in tools_map and signature not in signatures:
            signatures.add(signature)
            emit_event({'type': 'tool', 'id': call['id'], 'name': name, 'label': TOOLS.get(name, name), 'status': 'running'})
            scheduled[call['id']] = _invoke_query(tools_map[name], name, args, settings)
    completed = dict(zip(scheduled, await asyncio.gather(*scheduled.values(), return_exceptions=True)))

    for tool_call_id, tool_name, tool_args, signature in prepared:
        record = {
            "tool": tool_name,
            "input": tool_args,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "status": "started",
        }

        previous = seen.get(signature)
        if previous is None:
            seen[signature] = record
        elif tool_name == "query_knowledge":
            # 每个调用 ID 都要有 ToolMessage。复用实际原文或失败结果，不重试、
            # 不重复上报执行事件，也不覆盖后续不同问题的证据和来源。
            content = previous.get("output")
            if content is None:
                content = json.dumps({
                    "has_answer": False, "error": previous.get("error") or "知识查询未返回结果",
                }, ensure_ascii=False)
            tool_messages.append(ToolMessage(content=content, name=tool_name, tool_call_id=tool_call_id))
            if not scheduled:
                metadata["tool_repeated_call"] = True
            continue

        if tool_name in TOOLS and tool_call_id not in completed:
            emit_event({"type": "tool", "id": tool_call_id, "name": tool_name, "label": TOOLS[tool_name], "status": "running"})
        tool = tools_map.get(tool_name)
        if tool is None:
            record["status"] = "failed"
            record["error"] = f"未知工具：{tool_name}"
            tool_messages.append(ToolMessage(
                content=json.dumps({"error": f"未知工具：{tool_name}"}, ensure_ascii=False),
                name=tool_name,
                tool_call_id=tool_call_id,
            ))
            if tool_name in TOOLS:
                emit_event({"type": "tool", "id": tool_call_id, "name": tool_name, "label": TOOLS[tool_name], "status": record["status"]})
            tool_call_records.append(record)
            continue

        if previous is not None and tool_name in ("check_ticket", "lookup_account"):
            result_str = json.dumps({
                "status": "duplicate",
                "message": f"已查询过相同内容，结果为最终状态，请勿重复查询。请直接回复用户。",
                "do_not_retry": True,
            }, ensure_ascii=False)
            record["status"] = "completed"
            record["output"] = result_str
            record["duplicate"] = True
            tool_messages.append(ToolMessage(
                content=result_str,
                name=tool_name,
                tool_call_id=tool_call_id,
            ))
            tool_call_records.append(record)
            metadata["tool_repeated_call"] = True
            continue

        try:
            if tool_call_id in completed:
                result = completed[tool_call_id]
                if isinstance(result, BaseException):
                    raise result
            else:
                result = await _invoke_query(tool, tool_name, tool_args, settings)
            result_str = _tool_result_text(result)
            record["status"] = "completed"
            record["output"] = result_str

            if tool_name == "query_knowledge":
                try:
                    knowledge_result = json.loads(result_str)
                    metadata["knowledge_result"] = knowledge_result
                    if isinstance(knowledge_result, dict):
                        metadata["sources"] = knowledge_result.get("sources") or []
                except (json.JSONDecodeError, ValueError):
                    pass

            tool_messages.append(ToolMessage(
                content=result_str,
                name=tool_name,
                tool_call_id=tool_call_id,
            ))

        except Exception as e:
            error_text = "工具调用超时" if isinstance(e, (asyncio.TimeoutError, TimeoutError)) else (str(e) or type(e).__name__)
            record["status"] = "failed"
            record["error"] = error_text
            error_result = {"has_answer": False, "error": error_text}
            if tool_name == "query_knowledge":
                metadata["knowledge_result"] = error_result
                metadata["sources"] = []
            tool_messages.append(ToolMessage(
                content=json.dumps(
                    error_result,
                    ensure_ascii=False,
                ),
                name=tool_name,
                tool_call_id=tool_call_id,
            ))

        if tool_name in TOOLS:
            emit_event({"type": "tool", "id": tool_call_id, "name": tool_name, "label": TOOLS[tool_name], "status": record["status"]})
        tool_call_records.append(record)

    all_records = prev_tool_calls + tool_call_records
    if any(_needs_case_evidence(record) for record in tool_call_records) and not any(record.get('tool') == 'check_ticket' for record in all_records):
        # Preserve the real tool invocation, visitor authorization, failures and audit trail.
        name, call_id = 'check_ticket', 'case_evidence_' + uuid4().hex
        args = {'user_id': state.get('user_id', '')}
        emit_event({'type': 'tool', 'id': call_id, 'name': name, 'label': TOOLS[name], 'status': 'running'})
        try:
            result = await _invoke_query(tools_map[name], name, args, settings)
            output, status = _tool_result_text(result), 'completed'
        except Exception:
            output, status = json.dumps({'error': '相关工单暂时无法查询'}, ensure_ascii=False), 'failed'
        tool_messages.extend([
            AIMessage(content='', tool_calls=[{'name': name, 'id': call_id, 'args': args}]),
            ToolMessage(name=name, tool_call_id=call_id, content=output),
        ])
        tool_call_records.append({'tool': name, 'input': args, 'output': output, 'status': status,
                                  'origin': 'account_case_evidence_dependency',
                                  'timestamp': datetime.now(timezone.utc).isoformat()})
        emit_event({'type': 'tool', 'id': call_id, 'name': name, 'label': TOOLS[name], 'status': status})

    return {
        "messages": tool_messages,
        "tool_calls": state.get("tool_calls", []) + tool_call_records,
        "metadata": metadata,
        "node_trace": ["tool_exec"],
    }
