"""显式偏好服务：2.0 长期记忆（Semantic Memory）的唯一读写入口。

红线（docs/v2/PLAN_conversation_memory.md §2C.4 / §3.5）：
- 只存用户显式设置、可一键修改/清空的字段，绝不从行为隐式推断；
- 偏好只在「生成动作执行层」注入 prompt，是确定性约束，不参与 ReAct 决策；
- 不存 JD 原文 / 简历全文，避免与既有表重复落库。
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timeutils import iso_utc
from app.models.master_resume import MasterResume
from app.models.user_preference import UserPreference

ALLOWED_TONES = ("formal", "friendly", "concise")
DEFAULT_TONE = "formal"
DEFAULT_SALUTATION = "您好"
SALUTATION_MAX_CHARS = 64
MAX_LENGTH_MIN = 30
MAX_LENGTH_MAX = 2000

# 注入 prompt 时用的中文说明；与 ALLOWED_TONES 一一对应，新增语气必须同步。
TONE_GUIDANCE = {
    "formal": "正式、克制，使用书面语",
    "friendly": "友好、自然，语气亲切但不轻佻",
    "concise": "极简，直给重点，去掉铺垫与客套",
}


def default_preferences() -> dict[str, Any]:
    """未设置偏好时返回的默认值（不落库，避免给每个历史用户批量造行）。"""
    return {
        "default_resume_id": None,
        "tone": DEFAULT_TONE,
        "salutation": DEFAULT_SALUTATION,
        "max_length": None,
        "updated_at": None,
    }


def _to_dict(row: UserPreference) -> dict[str, Any]:
    return {
        "default_resume_id": row.default_resume_id,
        "tone": row.tone,
        "salutation": row.salutation,
        "max_length": row.max_length,
        # naive UTC 补 +00:00：前端按本地时区显示，无后缀会偏差（与对话时间戳同口径）
        "updated_at": iso_utc(row.updated_at),
    }


async def get_preferences(db: AsyncSession, user_id: str) -> dict[str, Any]:
    row = (
        await db.execute(
            select(UserPreference).where(UserPreference.user_id == user_id)
        )
    ).scalars().first()
    return _to_dict(row) if row is not None else default_preferences()


async def _validate_resume(db: AsyncSession, user_id: str, resume_id: str) -> None:
    """默认简历必须是本人的：非本人 / 不存在统一 404，不暴露资源存在性。"""
    resume = await db.get(MasterResume, resume_id)
    if resume is None or resume.user_id != user_id:
        raise HTTPException(status_code=404, detail="默认简历不存在")


async def upsert_preferences(
    db: AsyncSession, user_id: str, changes: dict[str, Any]
) -> dict[str, Any]:
    """按显式传入字段更新；校验失败抛 400/404，成功即提交。

    changes 由调用方用 Pydantic 的 model_fields_set 构造，保证「未传」不会被
    误判为「清空」。tone / salutation 不允许为 null（只能设值或恢复默认）。
    """
    if "tone" in changes:
        tone = changes["tone"]
        if tone not in ALLOWED_TONES:
            raise HTTPException(
                status_code=400,
                detail=f"语气不合法，仅支持：{'/'.join(ALLOWED_TONES)}",
            )
    if "salutation" in changes:
        salutation = changes["salutation"] or ""
        if len(salutation) > SALUTATION_MAX_CHARS:
            raise HTTPException(
                status_code=400,
                detail=f"称呼长度不能超过 {SALUTATION_MAX_CHARS} 字",
            )
        changes["salutation"] = salutation
    if "max_length" in changes and changes["max_length"] is not None:
        value = changes["max_length"]
        if isinstance(value, bool) or not isinstance(value, int):
            raise HTTPException(status_code=400, detail="话术长度必须是整数或 null")
        if not MAX_LENGTH_MIN <= value <= MAX_LENGTH_MAX:
            raise HTTPException(
                status_code=400,
                detail=f"话术长度需在 {MAX_LENGTH_MIN}~{MAX_LENGTH_MAX} 字之间",
            )
    if "default_resume_id" in changes and changes["default_resume_id"]:
        await _validate_resume(db, user_id, changes["default_resume_id"])

    row = (
        await db.execute(
            select(UserPreference).where(UserPreference.user_id == user_id)
        )
    ).scalars().first()
    if row is None:
        # 从未设置过：用默认值奠基，再覆盖本次显式字段，避免半行脏数据。
        row = UserPreference(
            user_id=user_id,
            tone=DEFAULT_TONE,
            salutation=DEFAULT_SALUTATION,
        )
        db.add(row)
    for key, value in changes.items():
        setattr(row, key, value)
    await db.commit()
    await db.refresh(row)
    return _to_dict(row)


def render_preference_guidance(preferences: dict[str, Any] | None) -> str:
    """把偏好渲染为「确定性约束」文本，追加到话术 prompt 末尾。

    只描述用户显式设置的内容：默认语气始终有值但也属于系统默认，
    因此只在与默认不同、或存在称呼/长度约束时输出，避免给模型塞无意义指令。
    """
    if not preferences:
        return ""
    lines: list[str] = []
    tone = preferences.get("tone")
    if tone and tone in TONE_GUIDANCE and tone != DEFAULT_TONE:
        lines.append(f"- 语气：{TONE_GUIDANCE[tone]}")
    salutation = (preferences.get("salutation") or "").strip()
    if salutation and salutation != DEFAULT_SALUTATION:
        lines.append(f"- 称呼：以「{salutation}」开头")
    max_length = preferences.get("max_length")
    if isinstance(max_length, int) and max_length > 0:
        lines.append(f"- 长度：不超过 {max_length} 字")
    if not lines:
        return ""
    return "\n\n写作偏好（必须遵守）：\n" + "\n".join(lines)
