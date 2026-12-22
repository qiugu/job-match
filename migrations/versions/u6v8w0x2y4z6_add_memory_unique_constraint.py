"""add unique index on user_memories (user_id, content)

并发写入时「先查后写」的去重存在竞态：给 (user_id, content) 加唯一索引由数据库兜底。
升级前先清理历史重复行（同用户同内容保留 id 最小的一条），避免建索引失败。
"""
from __future__ import annotations

from alembic import op

revision = "u6v8w0x2y4z6"
down_revision = "t5u7v9w1x3y5"
branch_labels = None
depends_on = None

UNIQUE_INDEX = "uq_user_memories_user_content"


def upgrade() -> None:
    # 去重：同用户同内容仅保留 id 最小的一条（历史数据可能已存在重复）。
    op.execute(
        "DELETE FROM user_memories WHERE id NOT IN ("
        "SELECT keep_id FROM ("
        "SELECT MIN(id) AS keep_id FROM user_memories GROUP BY user_id, content"
        ") AS keepers)"
    )
    op.create_index(
        UNIQUE_INDEX,
        "user_memories",
        ["user_id", "content"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index(UNIQUE_INDEX, table_name="user_memories")
