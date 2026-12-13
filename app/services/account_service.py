"""账号查询业务逻辑。"""

from typing import Any, Optional

from app.core.mysql_db import get_mysql_conn

DEMO_PLAYER_IDS = ("10001", "10002", "10003", "10004", "10005")

# 可查询的字段分组
FIELD_GROUPS = {
    "status": ["status", "ban_reason"],
    "recharge": ["recharge_total", "abnormal_detail"],
    "login": ["last_login"],
    "profile": ["nickname", "server_id", "level", "vip_level"],
}


def _row_to_player(row: dict[str, Any]) -> dict[str, Any]:
    """将 game_players 行转为前端可用的档案字典"""
    last_login = row.get("last_login")
    if last_login is not None and hasattr(last_login, "strftime"):
        last_login = last_login.strftime("%Y-%m-%dT%H:%M:%SZ")

    return {
        "uid": row["uid"],
        "nickname": row.get("nickname"),
        "server_id": row.get("server_id"),
        "level": row.get("level"),
        "vip_level": row.get("vip_level"),
        "status": row.get("status"),
        "ban_reason": row.get("ban_reason"),
        "recharge_total": float(row.get("recharge_total") or 0),
        "abnormal_detail": row.get("abnormal_detail"),
        "last_login": last_login,
    }


def _fetch_player_mysql(user_id: str) -> Optional[dict[str, Any]]:
    """从 MySQL game_players 读取一条记录"""
    with get_mysql_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM game_players WHERE uid = %s",
                (user_id,),
            )
            row = cur.fetchone()
    if not row:
        return None
    return _row_to_player(row)


def list_demo_players() -> list[dict[str, Any]]:
    """列出全部 Mock 玩家，供测试页选择登录"""
    with get_mysql_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT * FROM game_players WHERE uid IN (%s, %s, %s, %s, %s) ORDER BY uid",
                DEMO_PLAYER_IDS,
            )
            rows = cur.fetchall()
    return [_row_to_player(row) for row in rows]


def _filter_fields(record: dict[str, Any], fields: str) -> dict[str, Any]:
    """按 fields 分组过滤返回字段"""
    groups = [g.strip() for g in fields.split(",") if g.strip()] if fields else []

    if groups:
        result: dict[str, Any] = {}
        for group in groups:
            requested = FIELD_GROUPS.get(group, [group] if group in record else [])
            for f in requested:
                if f in record:
                    result[f] = record[f]
        if not result:
            return {'error': '查询字段不受支持，请使用 profile、status、recharge 或 login。'}
        return result

    result = {}
    for group_fields in FIELD_GROUPS.values():
        for f in group_fields:
            if f in record:
                result[f] = record[f]
    return result


def get_player(user_id: str) -> Optional[dict[str, Any]]:
    """按 UID 读取玩家档案；不存在则返回 None。"""
    return _fetch_player_mysql(user_id)


def lookup_account_core(user_id: str, fields: str = "") -> dict:
    """账号查询：只读 MySQL。"""
    try:
        record = _fetch_player_mysql(user_id)
    except Exception as e:
        return {"error": f"账号数据库不可用: {e}"}

    if record is None:
        return {"status": "unknown", "ban_reason": None}

    return _filter_fields(record, fields)
