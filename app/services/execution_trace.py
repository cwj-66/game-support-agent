"""Public execution summary: allowlisted stages and tool status only."""

STAGES = {
    "reasoning": "分析请求",
    "tool_exec": "执行工具",
    "generate": "组织回复",
    "finish": "完成回复",
}
TOOLS = {
    "lookup_account": "查询账号",
    "check_ticket": "查询工单",
    "query_knowledge": "检索知识库",
    "propose_ticket": "提议创建工单",
    "propose_human": "提议转人工",
}


def public_knowledge_evidence(metadata: dict) -> dict:
    """not_used 没查文档 / unavailable 检索失败 / insufficient 查了但没有依据 / verified 有原文依据。"""
    result = (metadata or {}).get("knowledge_result") or {}
    if not result:
        return {"status": "not_used", "quote": ""}
    if result.get("error"):
        return {"status": "unavailable", "quote": ""}
    if not result.get("has_answer"):
        return {"status": "insufficient", "quote": ""}
    return {"status": "verified", "quote": result.get("source_quote", "")}


def public_execution_trace(result: dict) -> dict:
    nodes = list(result.get("node_trace") or [])
    # The checkpoint reducer accumulates node_trace across turns.
    previous_ends = [i for i, node in enumerate(nodes[:-1]) if node == "finish"]
    if previous_ends:
        nodes = nodes[previous_ends[-1] + 1:]
    tools = []
    for call in result.get("tool_calls") or []:
        name = call.get("tool")
        if name in TOOLS:
            tools.append({
                "name": name,
                "label": TOOLS[name],
                "status": "failed" if call.get("status") == "failed" else "completed",
            })
    return {
        "stages": [{"name": node, "label": STAGES[node]} for node in nodes if node in STAGES],
        "tools": tools,
        "source_count": len((result.get("metadata") or {}).get("sources") or []),
    }
