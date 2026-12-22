"""add user_memories table (2.0 free-text long-term memory)

按方案 A：保留 user_preferences 的结构化偏好，新增用户自由文本记忆表。
一条记忆 = 一句跨会话仍然成立的偏好 / 背景 / 硬性要求，由用户手填或
Agent 在对话中写入；无数据库外键，归属由应用层校验。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "t5u7v9w1x3y5"
down_revision = "s4t6u8w0x2y4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "user_memories",
        sa.Column("id", sa.String(length=32), nullable=False),
        sa.Column("user_id", sa.String(length=32), nullable=False),
        sa.Column("content", sa.String(length=500), nullable=False),
        sa.Column("source", sa.String(length=16), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_user_memories_user_id", "user_memories", ["user_id"])
    op.create_index(
        "ix_user_memories_user_created",
        "user_memories",
        ["user_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_user_memories_user_created", table_name="user_memories")
    op.drop_index("ix_user_memories_user_id", table_name="user_memories")
    op.drop_table("user_memories")
