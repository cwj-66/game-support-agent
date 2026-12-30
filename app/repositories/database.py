"""工单 MySQL 数据访问。"""

import hashlib
import json
import random
import time
from datetime import datetime
from typing import Any, Optional, List

from app.models.ticket import Ticket, TicketStats
from app.core.mysql_db import get_mysql_conn
from app.services.demo_tickets import current_store, LEGACY_TICKET_IDS


def _generate_ticket_id() -> str:
    """生成工单号 TK-YYYYMMDD-序号"""
    date_part = time.strftime("%Y%m%d")
    rand_part = random.randint(1000, 9999)
    return f"TK-{date_part}-{rand_part}"


def _dt_to_str(value: Any) -> Optional[str]:
    """将 MySQL DATETIME 转为 ISO 字符串"""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.isoformat()
    return str(value)


def _row_to_ticket(row: dict) -> Ticket:
    """数据库行 → Ticket 模型"""
    tool_ctx = row.get("tool_context")
    if tool_ctx is not None and not isinstance(tool_ctx, str):
        tool_ctx = json.dumps(tool_ctx, ensure_ascii=False)

    return Ticket(
        ticket_id=row["ticket_id"],
        player_uid=row["player_uid"],
        title=row["title"],
        description=row["description"],
        category=row.get("category"),
        priority=row.get("priority") or "P2",
        status=row.get("status") or "pending",
        agent_reply=row.get("agent_reply"),
        human_reviewed=bool(row.get("human_reviewed")),
        reviewer_id=row.get("reviewer_id"),
        interrupt_reason=row.get("interrupt_reason"),
        tool_context=tool_ctx,
        session_id=row.get("session_id"),
        created_at=_dt_to_str(row.get("created_at")) or "",
        resolved_at=_dt_to_str(row.get("resolved_at")),
        routing=json.loads(row['routing_payload']) if row.get('routing_payload') else None,
    )


def init_db() -> None:
    """启动时探测 MySQL（表由 scripts/mysql/init.sql 初始化）"""
    from app.core.mysql_db import ping_mysql

    if not ping_mysql():
        raise RuntimeError(
            "MySQL 不可用，请执行: docker compose up -d mysql"
        )
    from app.repositories.improvements import CREATE_TABLE
    with get_mysql_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(CREATE_TABLE)
            cur.execute('''CREATE TABLE IF NOT EXISTS ticket_routing (
                ticket_id VARCHAR(64) PRIMARY KEY, payload JSON NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4''')
            cur.execute("""CREATE TABLE IF NOT EXISTS ticket_requests (
                request_key CHAR(64) PRIMARY KEY, ticket_id VARCHAR(64) NOT NULL, reused BOOLEAN DEFAULT FALSE
            ) ENGINE=InnoDB""")
            cur.execute("""CREATE TABLE IF NOT EXISTS ticket_player_locks (
                player_uid VARCHAR(64) PRIMARY KEY
            ) ENGINE=InnoDB""")


def save_ticket_routing(ticket_id, routing, *, expected_routing=None) -> bool:
    """Only replace the exact snapshot read by the caller. None means first assignment."""
    if store := current_store():
        return store.update(ticket_id, routing=routing, expected_routing=expected_routing) is not None
    ticket_id = LEGACY_TICKET_IDS.get(ticket_id, ticket_id)
    with get_mysql_conn() as conn:
        with conn.cursor() as cur:
            # Lock the parent too, since a first assignment has no routing row to lock.
            cur.execute('SELECT status FROM support_tickets WHERE ticket_id=%s FOR UPDATE', (ticket_id,))
            parent = cur.fetchone()
            if not parent or parent['status'] == 'resolved':
                return False
            cur.execute('SELECT payload FROM ticket_routing WHERE ticket_id=%s FOR UPDATE', (ticket_id,))
            row = cur.fetchone()
            if (json.loads(row['payload']) if row else None) != expected_routing:
                return False
            cur.execute('INSERT INTO ticket_routing(ticket_id,payload) VALUES (%s,%s) '
                        'ON DUPLICATE KEY UPDATE payload=VALUES(payload)',
                        (ticket_id, json.dumps(routing, ensure_ascii=False)))
    return True


def create_ticket(
    player_uid: str,
    title: str,
    description: str,
    priority: str = "P2",
    session_id: Optional[str] = None,
    category: Optional[str] = None,
    request_key: Optional[str] = None,
) -> Ticket:
    """创建新工单"""
    if store := current_store():
        ticket = store.create(player_uid, title, description, priority, session_id, category, request_key)
        from app.services.ticket_routing import route_created_ticket
        return route_created_ticket(ticket)
    from app.services.ticket_matching import same_issue

    key = hashlib.sha256(request_key.encode()).hexdigest() if request_key else None
    with get_mysql_conn() as conn:
        with conn.cursor() as cur:
            # Serialize the check and insert even when this player has no tickets yet.
            cur.execute("INSERT INTO ticket_player_locks VALUES (%s) ON DUPLICATE KEY UPDATE player_uid=player_uid",
                        (player_uid,))
            if key:
                cur.execute("SELECT ticket_id,reused FROM ticket_requests WHERE request_key=%s", (key,))
                saved = cur.fetchone()
                if saved:
                    cur.execute("SELECT t.*, r.payload AS routing_payload FROM support_tickets t "
                                "LEFT JOIN ticket_routing r ON t.ticket_id=r.ticket_id "
                                "WHERE t.ticket_id=%s AND t.player_uid=%s", (saved["ticket_id"], player_uid))
                    return _row_to_ticket(cur.fetchone()).model_copy(update={"reused": bool(saved["reused"])})
            ticket = None
            if category:
                cur.execute("SELECT * FROM support_tickets WHERE player_uid=%s AND status!='resolved' "
                            "ORDER BY created_at DESC FOR UPDATE", (player_uid,))
                for row in cur.fetchall():
                    candidate = _row_to_ticket(row)
                    if same_issue(candidate, category, description):
                        cur.execute("UPDATE support_tickets SET priority='P0' WHERE ticket_id=%s", (candidate.ticket_id,))
                        ticket = candidate.model_copy(update={"priority": "P0", "reused": True})
                        break
            if ticket is None:
                ticket_id = _generate_ticket_id()
                cur.execute(
                    """INSERT INTO support_tickets
                        (ticket_id, player_uid, title, description, category, priority, status, session_id)
                        VALUES (%s, %s, %s, %s, %s, %s, 'processing', %s)""",
                    (ticket_id, player_uid, title, description, category, priority, session_id),
                )
                cur.execute("SELECT * FROM support_tickets WHERE ticket_id=%s", (ticket_id,))
                ticket = _row_to_ticket(cur.fetchone())
            if key:
                cur.execute("INSERT INTO ticket_requests VALUES (%s,%s,%s)", (key, ticket.ticket_id, ticket.reused))
    from app.services.ticket_routing import route_created_ticket
    return route_created_ticket(ticket)


def get_ticket(ticket_id: str) -> Optional[Ticket]:
    """根据工单号查询"""
    if store := current_store():
        return store.get(ticket_id)
    ticket_id = LEGACY_TICKET_IDS.get(ticket_id, ticket_id)
    with get_mysql_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT t.*, r.payload AS routing_payload FROM support_tickets t LEFT JOIN ticket_routing r ON t.ticket_id=r.ticket_id WHERE t.ticket_id = %s",
                (ticket_id,),
            )
            row = cur.fetchone()
    return _row_to_ticket(row) if row else None


def list_tickets(
    status: Optional[str] = None,
    player_uid: Optional[str] = None,
    page: int = 1,
    page_size: int = 20,
    queue: Optional[str] = None,
) -> tuple[List[Ticket], int]:
    """分页查询工单"""
    if store := current_store():
        return store.list(status, player_uid, page, page_size, queue=queue)
    conditions: list[str] = []
    params: list[Any] = []

    if status:
        conditions.append("status = %s")
        params.append(status)
    if player_uid:
        conditions.append("player_uid = %s")
        params.append(player_uid)

    if queue == 'unassigned':
        conditions.append("t.status != 'resolved' AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.status')), '') != 'assigned'")
    elif queue:
        conditions.append("JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.category')) = %s AND JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.status')) = 'assigned'")
        params.append(queue)

    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    offset = (page - 1) * page_size

    with get_mysql_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""
                SELECT t.*, r.payload AS routing_payload FROM support_tickets t LEFT JOIN ticket_routing r ON t.ticket_id=r.ticket_id {where}
                ORDER BY t.created_at DESC, t.ticket_id DESC
                LIMIT %s OFFSET %s
                """,
                params + [page_size, offset],
            )
            rows = cur.fetchall()
            cur.execute(
                f"SELECT COUNT(*) AS cnt FROM support_tickets t LEFT JOIN ticket_routing r ON t.ticket_id=r.ticket_id {where}",
                params,
            )
            total = int(cur.fetchone()["cnt"])

    return [_row_to_ticket(r) for r in rows], total


def update_ticket(
    ticket_id: str,
    status: Optional[str] = None,
    priority: Optional[str] = None,
    category: Optional[str] = None,
    agent_reply: Optional[str] = None,
    human_reviewed: Optional[bool] = None,
    reviewer_id: Optional[str] = None,
    interrupt_reason: Optional[str] = None,
    tool_context: Optional[str] = None,
    expected_status: Optional[str] = None,
    expected_reply: Optional[str] = None,
) -> Optional[Ticket]:
    """更新工单字段"""
    if store := current_store():
        return store.update(ticket_id, expected_status=expected_status, expected_reply=expected_reply,
                            status=status, priority=priority, category=category,
                            agent_reply=agent_reply, human_reviewed=human_reviewed,
                            reviewer_id=reviewer_id, interrupt_reason=interrupt_reason, tool_context=tool_context)
    ticket_id = LEGACY_TICKET_IDS.get(ticket_id, ticket_id)
    sets: list[str] = []
    params: list[Any] = []

    if status is not None:
        sets.append("status = %s")
        params.append(status)
        if status == "resolved":
            sets.append("resolved_at = COALESCE(resolved_at, NOW())")
        else:
            sets.append("resolved_at = NULL")
    if priority is not None:
        sets.append("priority = %s")
        params.append(priority)
    if category is not None:
        sets.append("category = %s")
        params.append(category)
    if agent_reply is not None:
        sets.append("agent_reply = %s")
        params.append(agent_reply)
    if human_reviewed is not None:
        sets.append("human_reviewed = %s")
        params.append(1 if human_reviewed else 0)
    if reviewer_id is not None:
        sets.append("reviewer_id = %s")
        params.append(reviewer_id)
    if interrupt_reason is not None:
        sets.append("interrupt_reason = %s")
        params.append(interrupt_reason)
    if tool_context is not None:
        sets.append("tool_context = %s")
        params.append(tool_context)

    if not sets:
        return get_ticket(ticket_id)

    params.append(ticket_id)
    with get_mysql_conn() as conn:
        with conn.cursor() as cur:
            if expected_status is not None:
                cur.execute("SELECT status,agent_reply FROM support_tickets WHERE ticket_id=%s FOR UPDATE", (ticket_id,))
                row = cur.fetchone()
                if not row or (row["status"], row["agent_reply"]) != (expected_status, expected_reply):
                    return None
            cur.execute(
                f"UPDATE support_tickets SET {', '.join(sets)} WHERE ticket_id = %s",
                params,
            )
    return get_ticket(ticket_id)


def get_ticket_stats() -> TicketStats:
    """工单统计（客服后台用）"""
    if store := current_store():
        return store.stats()
    with get_mysql_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) AS cnt FROM support_tickets")
            total = cur.fetchone()["cnt"]
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM support_tickets WHERE status='pending'"
            )
            pending = cur.fetchone()["cnt"]
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM support_tickets WHERE status='processing'"
            )
            processing = cur.fetchone()["cnt"]
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM support_tickets WHERE status='resolved'"
            )
            resolved = cur.fetchone()["cnt"]
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM support_tickets WHERE status='escalated'"
            )
            escalated = cur.fetchone()["cnt"]
            cur.execute(
                """
                SELECT COUNT(*) AS cnt FROM support_tickets
                WHERE status='resolved' AND human_reviewed=0
                """
            )
            auto = cur.fetchone()["cnt"]
            cur.execute(
                "SELECT COUNT(*) AS cnt FROM support_tickets WHERE human_reviewed=1"
            )
            human = cur.fetchone()["cnt"]
            cur.execute(
                """
                SELECT category, COUNT(*) AS cnt FROM support_tickets
                WHERE category IS NOT NULL GROUP BY category
                """
            )
            by_category = {r["category"]: r["cnt"] for r in cur.fetchall()}
            cur.execute(
                "SELECT priority, COUNT(*) AS cnt FROM support_tickets GROUP BY priority"
            )
            by_priority = {r["priority"]: r["cnt"] for r in cur.fetchall()}

    return TicketStats(
        total=total,
        pending=pending,
        processing=processing,
        resolved=resolved,
        escalated=escalated,
        auto_resolved=auto,
        human_reviewed=human,
        by_category=by_category,
        by_priority=by_priority,
    )
