"""用户长期记忆条目（2.0 自由文本记忆）。

一行 = 一句跨会话仍然成立的偏好 / 背景 / 硬性要求，例如「简历里不要出现
『精通』二字」「我只考虑远程岗位」。由用户在「记忆与偏好」抽屉手填，
或由 Agent 在对话中调用 remember_memory 工具写入。

设计红线：
- 只存用户明确表达（手填或对话中明说「记住…」）的内容，不从行为隐式推断；
- 用户可见、可改、可删，删掉即不再注入；
- 条数有上限（services/memories.py 的 MEMORY_LIMIT），不存密码、证件号等敏感信息。
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

MEMORY_SOURCE_USER = "user"
MEMORY_SOURCE_AGENT = "agent"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _id() -> str:
    return uuid.uuid4().hex


class UserMemory(Base):
    __tablename__ = "user_memories"
    __table_args__ = (
        Index("ix_user_memories_user_created", "user_id", "created_at"),
        # 并发去重兜底：同用户同内容只能有一条（服务层仍先查后写做幂等快路径）。
        Index(
            "uq_user_memories_user_content",
            "user_id",
            "content",
            unique=True,
        ),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    # 与其他业务表一致：无数据库外键，归属由应用层校验（SQLite 加外键需整表重建）。
    user_id: Mapped[str] = mapped_column(String(32), default="", index=True)
    # 一句话记忆；长度白名单由服务层校验（≤ MEMORY_MAX_CHARS 字），列宽留余量。
    content: Mapped[str] = mapped_column(String(500), default="")
    # user = 用户在抽屉手填；agent = 对话中由 remember_memory 工具写入
    source: Mapped[str] = mapped_column(String(16), default=MEMORY_SOURCE_USER)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_now, onupdate=_now
    )
