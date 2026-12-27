"""待接待队列和会话锁共用协调后端，保留现有 Redis 键和过期时间。"""
from app.core.exceptions import CapacityUnavailableException
from app.services.coordination import CoordinationUnavailable, get_coordination

_PREFIX = "pending:"


async def add_pending(session_id: str, payload: dict) -> None:
    try:
        await get_coordination().set_json(_PREFIX + session_id, payload, 86_400_000)
    except CoordinationUnavailable as exc:
        raise CapacityUnavailableException() from exc


async def remove_pending(session_id: str) -> None:
    try:
        await get_coordination().delete(_PREFIX + session_id)
    except CoordinationUnavailable as exc:
        raise CapacityUnavailableException() from exc


async def get_pending(session_id: str) -> dict | None:
    try:
        return await get_coordination().get_json(_PREFIX + session_id)
    except CoordinationUnavailable as exc:
        raise CapacityUnavailableException() from exc


async def get_all_pending() -> dict[str, dict]:
    try:
        rows = await get_coordination().scan_json(_PREFIX)
    except CoordinationUnavailable as exc:
        raise CapacityUnavailableException() from exc
    return {key[len(_PREFIX):]: value for key, value in rows.items()}
