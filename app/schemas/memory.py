"""用户长期记忆（自由文本）接口契约。"""
from __future__ import annotations

from pydantic import BaseModel, ConfigDict


class MemoryOut(BaseModel):
    id: str
    content: str
    # user = 用户手填；agent = 对话中由工具写入
    source: str = "user"
    created_at: str = ""
    updated_at: str = ""


class MemoryListOut(BaseModel):
    items: list[MemoryOut]
    # 条数上限与单条字数上限：前端据此显示计数与提示
    limit: int
    max_chars: int


class MemoryCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content: str


class MemoryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content: str
