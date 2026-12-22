"""显式偏好 API（2.0 长期记忆的读写入口）。

  GET /api/preferences  读取（未设置时返回默认值，不落库）
  PUT /api/preferences  更新显式传入的字段（传 null = 清空）

偏好是用户可见、可管理、可清空的；系统不做隐式推断。
"""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.database import get_db
from app.models.user import User
from app.schemas.conversation import PreferencesOut, PreferencesUpdate
from app.services.preferences import get_preferences, upsert_preferences

router = APIRouter(prefix="/api/preferences", tags=["preferences"])


@router.get("", summary="读取显式偏好")
async def read_preferences(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return PreferencesOut(**await get_preferences(db, user.id))


@router.put("", summary="更新显式偏好（只改显式传入的字段）")
async def write_preferences(
    payload: PreferencesUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    # exclude_unset 是关键：区分「未传」与「传 null（清空）」。
    changes = payload.model_dump(exclude_unset=True)
    return PreferencesOut(**await upsert_preferences(db, user.id, changes))
