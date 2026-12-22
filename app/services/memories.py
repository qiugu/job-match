"""用户长期记忆（自由文本）的唯一读写入口。

与固定偏好（services/preferences.py）的分工：
- 固定偏好：语气 / 称呼 / 字数 / 默认简历，结构化字段，程序可直接判断；
- 自由记忆：一句一条的文本，承载「不要用感叹号」「别推需要 5 年经验的岗位」
  这类长尾要求，由用户手填或 Agent 在对话中写入。

不做向量检索、不做自动总结、不做分类体系：个人记忆量小（上限 50 条），
每轮全量注入决策上下文与生成提示词即可。写入前按原文精确去重（幂等）。
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException
from sqlalchemy import desc, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timeutils import iso_utc
from app.models.user_memory import (
    MEMORY_SOURCE_AGENT,
    MEMORY_SOURCE_USER,
    UserMemory,
)

MEMORY_MAX_CHARS = 200
MEMORY_LIMIT = 50
ALLOWED_SOURCES = (MEMORY_SOURCE_USER, MEMORY_SOURCE_AGENT)


def _normalize(content: str | None) -> str:
    """去掉首尾空白并压缩连续空白，避免「同一句话多个空格」被当成两条。"""
    return " ".join((content or "").split())


def _validate_content(content: str | None) -> str:
    text = _normalize(content)
    if not text:
        raise HTTPException(status_code=400, detail="记忆内容不能为空")
    if len(text) > MEMORY_MAX_CHARS:
        raise HTTPException(
            status_code=400,
            detail=f"记忆内容不能超过 {MEMORY_MAX_CHARS} 字",
        )
    return text


def _to_dict(row: UserMemory) -> dict[str, Any]:
    return {
        "id": row.id,
        "content": row.content,
        "source": row.source,
        "created_at": iso_utc(row.created_at) or "",
        "updated_at": iso_utc(row.updated_at) or "",
    }


async def list_memories(db: AsyncSession, user_id: str) -> list[dict[str, Any]]:
    """按创建时间倒序返回当前用户全部记忆（最新在前）。"""
    rows = (
        await db.execute(
            select(UserMemory)
            .where(UserMemory.user_id == user_id)
            .order_by(desc(UserMemory.created_at), desc(UserMemory.id))
        )
    ).scalars().all()
    return [_to_dict(row) for row in rows]


async def _find_by_content(
    db: AsyncSession, user_id: str, text: str
) -> UserMemory | None:
    return (
        await db.execute(
            select(UserMemory).where(
                UserMemory.user_id == user_id,
                UserMemory.content == text,
            )
        )
    ).scalars().first()


async def add_memory(
    db: AsyncSession,
    user_id: str,
    content: str | None,
    *,
    source: str = MEMORY_SOURCE_USER,
) -> dict[str, Any]:
    """新增一条记忆；同用户已有完全相同内容时幂等返回既有条目。

    并发安全：去重由 (user_id, content) 唯一索引兜底（冲突时回滚并回查既有条目）；
    条数上限在 flush 之后复核——SQLite 单写者串行化，同一时刻只有一个写事务，
    并发超额插入会被回滚，不会把条数顶过上限。
    """
    text = _validate_content(content)
    safe_source = source if source in ALLOWED_SOURCES else MEMORY_SOURCE_USER
    existing = await _find_by_content(db, user_id, text)
    if existing is not None:
        return _to_dict(existing)
    row = UserMemory(user_id=user_id, content=text, source=safe_source)
    db.add(row)
    try:
        await db.flush()
    except IntegrityError:
        # 并发写入同内容：回滚本次插入，返回已存在的那条（幂等语义不变）
        await db.rollback()
        existing = await _find_by_content(db, user_id, text)
        if existing is not None:
            return _to_dict(existing)
        raise
    count = int(
        (
            await db.execute(
                select(func.count())
                .select_from(UserMemory)
                .where(UserMemory.user_id == user_id)
            )
        ).scalar_one()
    )
    if count > MEMORY_LIMIT:
        await db.rollback()
        raise HTTPException(
            status_code=400,
            detail=f"记忆条数已达上限（{MEMORY_LIMIT} 条），请先删除不用的记忆",
        )
    await db.commit()
    await db.refresh(row)
    return _to_dict(row)


async def _owned_memory(
    db: AsyncSession, user_id: str, memory_id: str
) -> UserMemory:
    row = await db.get(UserMemory, memory_id)
    if row is None or row.user_id != user_id:
        # 非本人 / 不存在统一 404，不暴露资源存在性（与偏好 / 简历接口同口径）
        raise HTTPException(status_code=404, detail="记忆不存在")
    return row


async def update_memory(
    db: AsyncSession, user_id: str, memory_id: str, content: str | None
) -> dict[str, Any]:
    row = await _owned_memory(db, user_id, memory_id)
    text = _validate_content(content)
    duplicate = (
        await db.execute(
            select(UserMemory).where(
                UserMemory.user_id == user_id,
                UserMemory.content == text,
                UserMemory.id != memory_id,
            )
        )
    ).scalars().first()
    if duplicate is not None:
        raise HTTPException(status_code=400, detail="已存在相同记忆")
    row.content = text
    try:
        await db.commit()
    except IntegrityError:
        # 并发修改成同一内容：唯一索引兜底，转成与预检一致的 400
        await db.rollback()
        raise HTTPException(status_code=400, detail="已存在相同记忆")
    await db.refresh(row)
    return _to_dict(row)


async def delete_memory(
    db: AsyncSession, user_id: str, memory_id: str
) -> dict[str, Any]:
    row = await _owned_memory(db, user_id, memory_id)
    await db.delete(row)
    await db.commit()
    return {"id": memory_id, "deleted": True}


def render_memory_guidance(memories: list[dict[str, Any]] | None) -> str:
    """把自由记忆渲染为确定性约束文本，追加到决策/生成提示词。

    空列表或全部为空时返回空串，保证无记忆时提示词与旧版完全一致。
    """
    lines: list[str] = []
    for item in memories or []:
        if isinstance(item, dict):
            content = _normalize(str(item.get("content") or ""))
        else:
            content = _normalize(str(item))
        if content:
            lines.append(f"- {content}")
    if not lines:
        return ""
    return (
        "\n\n用户长期记忆（跨会话生效，必须遵守；与本次明确要求冲突时以本次为准）：\n"
        + "\n".join(lines)
    )
