"""用户长期记忆 API（自由文本条目的增删改查）。

  GET    /api/memories           列出我的全部记忆（含上限 / 单条字数上限）
  POST   /api/memories           手动新增一条（同内容幂等返回既有条目）
  PATCH  /api/memories/{id}      修改一条内容
  DELETE /api/memories/{id}      删除一条

记忆由用户可见、可管理、可清空；非本人 / 不存在统一 404。
对话中 Agent 的写入走内建工具 remember_memory（同一服务层入口）。
"""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.user import User
from app.models.user_memory import MEMORY_SOURCE_USER
from app.schemas.memory import MemoryCreate, MemoryListOut, MemoryOut, MemoryUpdate
from app.services.memories import (
    MEMORY_LIMIT,
    MEMORY_MAX_CHARS,
    add_memory,
    delete_memory,
    list_memories,
    update_memory,
)

router = APIRouter(prefix="/api/memories", tags=["memories"])


@router.get("", summary="列出我的长期记忆")
async def read_memories(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    items = await list_memories(db, user.id)
    return MemoryListOut(
        items=[MemoryOut(**item) for item in items],
        limit=MEMORY_LIMIT,
        max_chars=MEMORY_MAX_CHARS,
    )


@router.post("", summary="新增一条长期记忆", status_code=201)
async def create_memory(
    payload: MemoryCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    memory = await add_memory(
        db, user.id, payload.content, source=MEMORY_SOURCE_USER
    )
    return MemoryOut(**memory)


@router.patch("/{memory_id}", summary="修改一条长期记忆")
async def write_memory(
    memory_id: str,
    payload: MemoryUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    memory = await update_memory(db, user.id, memory_id, payload.content)
    return MemoryOut(**memory)


@router.delete("/{memory_id}", summary="删除一条长期记忆")
async def remove_memory(
    memory_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return await delete_memory(db, user.id, memory_id)
