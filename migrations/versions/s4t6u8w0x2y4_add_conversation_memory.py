"""add 2.0 conversation memory tables (user_preferences + conversation_messages)

按 docs/v2/PLAN_conversation_memory.md §2.1 新增两张 append-friendly 表：
- user_preferences：显式长期记忆，一用户一行（唯一约束）；
- conversation_messages：工作记忆 + 情景记忆的同一载体，一会话 = 一岗位。

MVP 复审已移除 resume_match_scores 缓存表，本迁移不包含该表。
删除语义由应用层实现（项目无 DB 级级联）：删除会话只删消息，删除岗位卡
purge 时由 jobs 路由显式清理该 job_id 的消息，二者互不影响。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "s4t6u8w0x2y4"
down_revision = "r3s5t7u9v1w3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "user_preferences",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.Column("default_resume_id", sa.String(length=32), nullable=True),
        sa.Column("tone", sa.String(length=16), nullable=False),
        sa.Column("salutation", sa.String(length=64), nullable=False),
        sa.Column("max_length", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", name="uq_user_preferences_user_id"),
    )
    op.create_index(
        "ix_user_preferences_user_id", "user_preferences", ["user_id"]
    )

    op.create_table(
        "conversation_messages",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.Column("job_id", sa.String(length=32), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("intent", sa.String(length=16), nullable=True),
        sa.Column("payload", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_conversation_messages_user_id", "conversation_messages", ["user_id"]
    )
    op.create_index(
        "ix_conversation_messages_job_id", "conversation_messages", ["job_id"]
    )
    op.create_index(
        "ix_conv_messages_user_job_created",
        "conversation_messages",
        ["user_id", "job_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_conv_messages_user_job_created", table_name="conversation_messages"
    )
    op.drop_index(
        "ix_conversation_messages_job_id", table_name="conversation_messages"
    )
    op.drop_index(
        "ix_conversation_messages_user_id", table_name="conversation_messages"
    )
    op.drop_table("conversation_messages")
    op.drop_index("ix_user_preferences_user_id", table_name="user_preferences")
    op.drop_table("user_preferences")
