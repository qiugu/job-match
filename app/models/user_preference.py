"""用户显式偏好（2.0 长期记忆 / Semantic Memory）。

一用户一行，承载跨会话稳定的字段级偏好：默认简历、语气、称呼、话术长度。
设计红线（见 docs/v2/PLAN_conversation_memory.md §2C.4）：
- 只存用户显式设置的值，绝不从行为隐式推断；
- 全部字段可在「偏好设置」页查看 / 修改 / 清空；
- 不存 JD 原文、简历全文等敏感内容（避免与既有表重复落库）。
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _id() -> str:
    return uuid.uuid4().hex


class UserPreference(Base):
    __tablename__ = "user_preferences"
    __table_args__ = (
        UniqueConstraint("user_id", name="uq_user_preferences_user_id"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    # 与其他业务表一致：无数据库外键，归属由应用层校验（SQLite 加外键需整表重建）。
    user_id: Mapped[str] = mapped_column(String(32), default="", index=True)
    # 自动选简历的「平分 / 异常」兜底；指向 master_resumes.id，删除简历后由偏好服务置空。
    default_resume_id: Mapped[str | None] = mapped_column(
        String(32), nullable=True, default=None
    )
    # formal / friendly / concise，白名单校验在 app/services/preferences.py
    tone: Mapped[str] = mapped_column(String(16), default="formal")
    salutation: Mapped[str] = mapped_column(String(64), default="您好")
    # 话术字数上限；None 表示不限制
    max_length: Mapped[int | None] = mapped_column(
        Integer, nullable=True, default=None
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=_now, onupdate=_now
    )
