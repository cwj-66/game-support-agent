"""待改进问题的 MySQL 数据访问。"""

import hashlib
import json
from datetime import datetime
from typing import Any, Optional

from app.core.mysql_db import get_mysql_conn
from app.services.demo_tickets import ticket_visitor

CREATE_TABLE = """CREATE TABLE IF NOT EXISTS improvement_items (
    id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    dedupe_key     CHAR(64)     NOT NULL COMMENT '同一会话的同一个问题只记一条',
    visitor        VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '公开演示的访客编号，各看各的',
    source         VARCHAR(16)  NOT NULL COMMENT 'feedback 玩家点没解决 / no_evidence 没查到资料 / handoff 转人工',
    status         VARCHAR(16)  NOT NULL DEFAULT 'open' COMMENT 'open / labeled / resolved / ignored',
    session_id     VARCHAR(128) NOT NULL,
    player_uid     VARCHAR(32)  NOT NULL,
    question       TEXT         NOT NULL,
    ai_answer      TEXT         NULL,
    dialogue       JSON         NULL COMMENT '当时的对话',
    cause          VARCHAR(16)  NULL COMMENT 'missing_doc / wrong_answer / should_handoff / other',
    correct_answer TEXT         NULL,
    reviewer_id    VARCHAR(64)  NULL,
    retest_answer  TEXT         NULL,
    retest_at      DATETIME     NULL,
    created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uk_improvement (dedupe_key),
    KEY idx_improvement_list (visitor, status, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='待改进问题'"""

STATUSES = ("open", "labeled", "resolved", "ignored")


def _visitor() -> str:
    return ticket_visitor.get() or ""


def _public(row: dict) -> dict[str, Any]:
    item = {key: value for key, value in row.items() if key not in ("dedupe_key", "visitor")}
    item["dialogue"] = json.loads(item["dialogue"]) if item.get("dialogue") else []
    for key in ("created_at", "updated_at", "retest_at"):
        if isinstance(item.get(key), datetime):
            # MySQL DATETIME and the retest worker share the application clock.
            # An offset is required for browsers in another time zone.
            dt = item[key]
            item[key] = (dt if dt.tzinfo else dt.astimezone()).isoformat()
    # updated_at has second precision. Two reviewers can submit within the same second.
    item["revision"] = hashlib.sha256(json.dumps(item, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return item


def save_item(source: str, session_id: str, player_uid: str, question: str,
              ai_answer: str, dialogue: list[dict]) -> None:
    """新增一条；同一会话里重复的问题合并。玩家再次点「没解决」会重新打开已解决的记录，客服已填的内容保留。"""
    visitor = _visitor()
    key = hashlib.sha256("\0".join((visitor, session_id, question)).encode()).hexdigest()
    with get_mysql_conn() as conn, conn.cursor() as cur:
        cur.execute(
            """INSERT INTO improvement_items
                   (dedupe_key, visitor, source, session_id, player_uid, question, ai_answer, dialogue)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s)
               ON DUPLICATE KEY UPDATE
                   retest_answer = IF(VALUES(source) = 'feedback', NULL, retest_answer),
                   retest_at = IF(VALUES(source) = 'feedback', NULL, retest_at),
                   status = IF(VALUES(source) = 'feedback' AND status = 'resolved', 'labeled', status),
                   ai_answer = IF(VALUES(source) = 'handoff', ai_answer, VALUES(ai_answer)),
                   dialogue = VALUES(dialogue),
                   source = IF(source = 'no_evidence', VALUES(source), source)""",
            (key, visitor, source, session_id, player_uid, question, ai_answer,
             json.dumps(dialogue, ensure_ascii=False)),
        )


def list_items(status: Optional[str], page: int, page_size: int) -> dict[str, Any]:
    visitor = _visitor()
    where, args = "visitor=%s", [visitor]
    if status:
        where += " AND status=%s"
        args.append(status)
    with get_mysql_conn() as conn, conn.cursor() as cur:
        cur.execute("SELECT status, COUNT(*) AS n FROM improvement_items WHERE visitor=%s GROUP BY status", (visitor,))
        counts = dict.fromkeys(STATUSES, 0) | {row["status"]: row["n"] for row in cur.fetchall()}
        cur.execute(f"SELECT * FROM improvement_items WHERE {where} ORDER BY id DESC LIMIT %s OFFSET %s",
                    (*args, page_size, (page - 1) * page_size))
        items = [_public(row) for row in cur.fetchall()]
    return {"items": items, "counts": counts, "total": counts.get(status, 0) if status else sum(counts.values())}


def get_item(item_id: int) -> Optional[dict[str, Any]]:
    with get_mysql_conn() as conn, conn.cursor() as cur:
        cur.execute("SELECT * FROM improvement_items WHERE id=%s AND visitor=%s", (item_id, _visitor()))
        row = cur.fetchone()
    return _public(row) if row else None


def update_item(item_id: int, *, expected_revision: str, **fields: Any) -> Optional[dict[str, Any]]:
    """字段名只来自服务端代码，不接收请求里的键。"""
    columns = ", ".join(f"{name}=%s" for name in fields)
    read = "SELECT * FROM improvement_items WHERE id=%s AND visitor=%s"
    key = (item_id, _visitor())
    with get_mysql_conn() as conn, conn.cursor() as cur:
        cur.execute(read + " FOR UPDATE", key)
        row = cur.fetchone()
        if not row or _public(row)["revision"] != expected_revision:
            return None
        cur.execute(f"UPDATE improvement_items SET {columns} WHERE id=%s AND visitor=%s",
                    (*fields.values(), *key))
        cur.execute(read, key)
        return _public(cur.fetchone())


def list_cases() -> list[dict[str, Any]]:
    """客服已写出正确答案的问题，用作回归测试题。"""
    with get_mysql_conn() as conn, conn.cursor() as cur:
        cur.execute("SELECT id, player_uid, question, correct_answer, cause FROM improvement_items "
                    "WHERE visitor=%s AND status IN ('labeled','resolved') AND correct_answer<>'' ORDER BY id",
                    (_visitor(),))
        return list(cur.fetchall())
