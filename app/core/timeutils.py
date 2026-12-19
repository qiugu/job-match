"""时间工具：统一「naive UTC」口径。

SQLite 的 DATETIME 列不保存时区，SQLAlchemy 读回的都是 naive datetime。
凡是与数据库时间字段比较/写入的地方都用它，避免 aware/naive 混用
抛出 `can't compare offset-naive and offset-aware datetimes`。
"""
from __future__ import annotations

from datetime import datetime, timezone


def utcnow() -> datetime:
    """当前 UTC 时间（去掉 tzinfo，与 SQLite 读回的字段口径一致）。"""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso_utc(value: datetime | None) -> str | None:
    """naive/aware datetime → 带 UTC 时区后缀的 ISO 字符串（None 原样返回）。

    SQLite 读回的 datetime 一律是 naive UTC；直接 isoformat() 输出无时区后缀，
    前端 `new Date(...)` 会按浏览器本地时区解析（GMT+8 偏差 8 小时）。
    API 出口统一经此函数补 `+00:00` 后缀。
    """
    if value is None:
        return None
    if value.tzinfo is None:
        return value.isoformat() + "+00:00"
    return value.astimezone(timezone.utc).isoformat()
