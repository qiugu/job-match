"""上下文装配（2.0 Context）：每轮按需组装「恰好够用、不冗余」的上下文。

三层（docs/v2/PLAN_conversation_memory.md §2A）：
- L1 工作记忆：最近 N=6 轮消息（去 payload 大字段、去 system prompt 原文）；
- L2 任务快照：JD 摘要（≤150 字）+ 已选简历引用 + 岗位标题；
- L3 用户上下文：显式偏好（字段级，一行）。

装配是**每轮现做**的，不是把整段对话历史原样塞给 LLM。JD 全文只在生成动作
执行时通过 jd_text 参数进入 LLM，上下文里只带摘要，避免多轮重复塞入。
"""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.conversation_message import (
    MESSAGE_ROLE_SYSTEM,
    ConversationMessage,
)
from app.models.job import Job
from app.services.preferences import get_preferences

CONTEXT_WINDOW = 6
JD_SUMMARY_CHARS = 150
HISTORY_CONTENT_CHARS = 500


def _shorten(text: str, limit: int) -> str:
    text = (text or "").strip()
    return text if len(text) <= limit else text[:limit] + "…"


def _parse_payload(raw: str | None) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        value = json.loads(raw)
        return value if isinstance(value, dict) else {}
    except (TypeError, ValueError):
        return {}


async def _recent_messages(
    db: AsyncSession, user_id: str, job_id: str
) -> list[dict[str, Any]]:
    """L1：最近 N 轮，显式剔除 payload 与 system 消息。

    倒序取 limit 再反转，保证返回的是时间升序；created_at 可能同秒，
    用 id 作次级排序键稳定顺序。
    """
    rows = (
        await db.execute(
            select(ConversationMessage)
            .where(
                ConversationMessage.user_id == user_id,
                ConversationMessage.job_id == job_id,
                ConversationMessage.role != MESSAGE_ROLE_SYSTEM,
            )
            .order_by(
                desc(ConversationMessage.created_at),
                desc(ConversationMessage.id),
            )
            .limit(CONTEXT_WINDOW)
        )
    ).scalars().all()
    rows.reverse()
    return [
        {
            "role": row.role,
            "content": _shorten(row.content, HISTORY_CONTENT_CHARS),
            "message_id": row.id,
            "intent": row.intent,
        }
        for row in rows
    ]


async def _selected_resume(
    db: AsyncSession, user_id: str, job_id: str
) -> dict[str, Any] | None:
    """L2：从最近一条「已选简历」轨迹恢复简历引用，不重放简历全文。"""
    row = (
        await db.execute(
            select(ConversationMessage)
            .where(
                ConversationMessage.user_id == user_id,
                ConversationMessage.job_id == job_id,
                ConversationMessage.intent == "resume_selected",
            )
            .order_by(
                desc(ConversationMessage.created_at),
                desc(ConversationMessage.id),
            )
            .limit(1)
        )
    ).scalars().first()
    if row is None:
        return None
    payload = _parse_payload(row.payload)
    if not payload.get("resume_id"):
        return None
    return {
        "id": payload["resume_id"],
        "title": payload.get("title", ""),
        "selected_by": payload.get("selected_by", "auto"),
    }


async def build_context(
    db: AsyncSession,
    *,
    user_id: str,
    job_id: str,
    current_message: str,
    job: Job | None = None,
    preferences: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """返回传给决策层的精简上下文（结构见规划 §2A.4）。

    job 未显式传入时按 job_id 自行回查（调用方不必记得传，避免 L2 静默丢失）；
    job_id="new" 的首轮上下文最小，仅含偏好与当前消息。偏好未传入时读库一次。
    current 只带 message：intent 与 scene 由决策层 Reason 产出，不预置成分类器。
    """
    # 装配器自己负责取岗位，不把「调用方是否记得传 job」当作隐性前置条件；
    # 漏传时退化为空上下文会让 L2 任务快照静默丢失。job_id="new" 是首轮保留字。
    if job is None and job_id != "new":
        candidate = await db.get(Job, job_id)
        if candidate is not None and candidate.user_id == user_id:
            job = candidate
    if job is not None and job.user_id != user_id:
        # 归属校验由 API 层负责；此处再兜一次，避免把他人 JD 摘要带进上下文。
        raise ValueError("job does not belong to user")

    resolved_pref = (
        preferences if preferences is not None else await get_preferences(db, user_id)
    )
    job_view: dict[str, Any] = {"id": job_id, "title": "", "jd_summary": ""}
    if job is not None:
        job_view = {
            "id": job.id,
            "title": job.title,
            "jd_summary": _shorten(job.jd_text, JD_SUMMARY_CHARS),
        }

    return {
        "user": {
            "tone": resolved_pref.get("tone"),
            "salutation": resolved_pref.get("salutation"),
            "max_length": resolved_pref.get("max_length"),
            "default_resume_id": resolved_pref.get("default_resume_id"),
        },
        "job": job_view,
        "resume": await _selected_resume(db, user_id, job_id),
        "history": await _recent_messages(db, user_id, job_id),
        "current": {"message": current_message},
    }
