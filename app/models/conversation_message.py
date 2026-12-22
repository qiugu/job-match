"""对话消息（2.0 工作记忆 + 情景记忆的同一载体）。

一会话 = 一岗位（job_id）：
- 工作记忆：build_context() 取最近 6 轮（条数封顶 18，去 payload 大字段）；
- 情景记忆：按 job_id 拉取全量消息，供「对话历史」回看。

删除语义（MVP 复审已解耦，见 docs/v2/PLAN_conversation_memory.md §4）：
- 删除会话 → 仅删本表该 job_id 的行，岗位卡 / 话术 / 匹配资产不动；
- 删除岗位卡（purge）→ 由 jobs 路由显式清本表行（项目无 DB 级级联）。

status 列是 §4.1「SSE 断连兜底」的落地载体：客户端在 done 事件前断开时，
已生成片段落库为 interrupted，避免「积分已扣 + 内容全丢」。
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _id() -> str:
    return uuid.uuid4().hex


MESSAGE_ROLE_USER = "user"
MESSAGE_ROLE_ASSISTANT = "assistant"
MESSAGE_ROLE_SYSTEM = "system"
MESSAGE_ROLE_TOOL = "tool"
MESSAGE_ROLES = (
    MESSAGE_ROLE_USER,
    MESSAGE_ROLE_ASSISTANT,
    MESSAGE_ROLE_SYSTEM,
    MESSAGE_ROLE_TOOL,
)

MESSAGE_STATUS_COMPLETE = "complete"
MESSAGE_STATUS_INTERRUPTED = "interrupted"


class ConversationMessage(Base):
    __tablename__ = "conversation_messages"
    __table_args__ = (
        # 主查询是「某用户某岗位按时间升序」，复合索引避免全表扫描。
        Index("ix_conv_messages_user_job_created", "user_id", "job_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_id)
    user_id: Mapped[str] = mapped_column(String(32), default="", index=True)
    job_id: Mapped[str] = mapped_column(String(32), default="", index=True)
    role: Mapped[str] = mapped_column(String(16), default=MESSAGE_ROLE_USER)
    content: Mapped[str] = mapped_column(Text, default="")
    # 意图由 ReAct 决策结果回填（不是独立意图分类器，见规划 §3.3）
    intent: Mapped[str | None] = mapped_column(String(16), nullable=True, default=None)
    # 结构化附件 JSON（匹配结果快照、工具轨迹等）；工作记忆装配时显式剔除
    payload: Mapped[str | None] = mapped_column(Text, nullable=True, default=None)
    status: Mapped[str] = mapped_column(
        String(16), default=MESSAGE_STATUS_COMPLETE
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)
