"""上下文装配（2.0 Context）：每轮按需组装「恰好够用、不冗余」的上下文。

三层（docs/v2/PLAN_conversation_memory.md §2A）：
- L1 工作记忆：最近 N=6 轮（以用户发言为一轮起点）的完整消息，总条数封顶
  18 条；只收 user / assistant 的 complete 消息，剔除 system、tool、中断片段、
  payload 大字段；正文截到 500 字；
- L2 任务快照：岗位标题 / 公司 / 状态 + JD 摘要（≤150 字）+ 已选简历引用
  （标题取数据库现值，简历删除后引用失效）+ 最近一次产出引用（只带 id）；
- L3 用户上下文：结构化偏好（一行字段）+ 自由文本长期记忆（一句一条）。

装配是**每轮现做**的，不是把整段对话历史原样塞给 LLM。JD 全文只在生成动作
执行时通过 jd_text 参数进入 LLM，上下文里只带摘要，避免多轮重复塞入。
早前轮次只做确定性计数（轮数 + 各动作次数），不做 LLM 总结。
"""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy import case, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timeutils import iso_utc
from app.models.conversation_message import (
    MESSAGE_ROLE_ASSISTANT,
    MESSAGE_ROLE_SYSTEM,
    MESSAGE_ROLE_TOOL,
    MESSAGE_ROLE_USER,
    MESSAGE_STATUS_COMPLETE,
    MESSAGE_STATUS_INTERRUPTED,
    ConversationMessage,
)
from app.models.job import Job
from app.models.master_resume import MasterResume
from app.services.memories import list_memories
from app.services.preferences import get_preferences

# 工作记忆按「轮」计：一条用户发言开启一轮，直到下一条用户发言为止。
CONTEXT_WINDOW_TURNS = 6
# 窗口消息总条数硬上限：防止单轮工具/重试过多时把上下文撑爆；超限丢最早整轮。
MESSAGE_CAP = 18
JD_SUMMARY_CHARS = 150
HISTORY_CONTENT_CHARS = 500
# 早前动作统计只认这三类落库 intent（其余如 interrupted / resume_selected 不计）。
ACTION_INTENTS = ("cover_letter", "match", "final")
ARTIFACT_INTENTS = ("cover_letter", "match")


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


async def _recent_turns(
    db: AsyncSession, user_id: str, job_id: str
) -> list[dict[str, Any]]:
    """L1：最近 CONTEXT_WINDOW_TURNS 轮，条数封顶 MESSAGE_CAP。

    只收 user / assistant 的 complete 消息；system、tool（如 resume_selected
    轨迹已在 L2 体现，不重复占窗口）、interrupted 片段一律不进。倒序取 limit
    再反转保证时间升序；created_at 可能同秒，用 id 作次级排序键稳定顺序。
    取回后裁掉窗口头部被截断的半轮，并在超过 6 轮时从最早的整轮开始丢弃。
    """
    rows = (
        await db.execute(
            select(ConversationMessage)
            .where(
                ConversationMessage.user_id == user_id,
                ConversationMessage.job_id == job_id,
                ConversationMessage.role.in_(
                    (MESSAGE_ROLE_USER, MESSAGE_ROLE_ASSISTANT)
                ),
                ConversationMessage.status == MESSAGE_STATUS_COMPLETE,
            )
            .order_by(
                desc(ConversationMessage.created_at),
                desc(ConversationMessage.id),
            )
            .limit(MESSAGE_CAP)
        )
    ).scalars().all()
    rows = list(rows)
    rows.reverse()
    # 头部不是 user 说明窗口从某一轮中间截断，丢弃这半轮。
    while rows and rows[0].role != MESSAGE_ROLE_USER:
        rows.pop(0)
    user_starts = [i for i, row in enumerate(rows) if row.role == MESSAGE_ROLE_USER]
    if len(user_starts) > CONTEXT_WINDOW_TURNS:
        rows = rows[user_starts[-CONTEXT_WINDOW_TURNS]:]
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
    """L2：从最近一条「已选简历」轨迹恢复简历引用，不重放简历全文。

    标题以简历表现值为准：简历被删除或改名后，记忆里不保留旧引用。
    """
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
    resume_id = payload.get("resume_id")
    if not resume_id:
        return None
    master = await db.get(MasterResume, resume_id)
    if master is None or master.user_id != user_id:
        return None
    return {
        "id": master.id,
        "title": master.title or str(payload.get("title", "")),
        "selected_by": payload.get("selected_by", "auto"),
        "reason": payload.get("reason", ""),
    }


async def _earlier_summary(
    db: AsyncSession,
    user_id: str,
    job_id: str,
    history: list[dict[str, Any]],
) -> dict[str, Any]:
    """早前轮次的确定性统计：折叠了多少轮、做过哪几类动作。

    不调 LLM、不额外落库；仅按落库 intent 计数，供决策层知道「之前已完成过什么」。
    """
    total_users = (
        await db.execute(
            select(func.count()).where(
                ConversationMessage.user_id == user_id,
                ConversationMessage.job_id == job_id,
                ConversationMessage.role == MESSAGE_ROLE_USER,
                ConversationMessage.status == MESSAGE_STATUS_COMPLETE,
            )
        )
    ).scalar_one()
    window_users = sum(1 for m in history if m["role"] == MESSAGE_ROLE_USER)

    rows = await db.execute(
        select(ConversationMessage.intent, func.count())
        .where(
            ConversationMessage.user_id == user_id,
            ConversationMessage.job_id == job_id,
            ConversationMessage.role == MESSAGE_ROLE_ASSISTANT,
            ConversationMessage.status == MESSAGE_STATUS_COMPLETE,
            ConversationMessage.intent.in_(ACTION_INTENTS),
        )
        .group_by(ConversationMessage.intent)
    )
    all_counts = {str(intent): int(count) for intent, count in rows.all()}
    window_counts: dict[str, int] = {}
    for m in history:
        if m["role"] == MESSAGE_ROLE_ASSISTANT and m.get("intent") in ACTION_INTENTS:
            intent = str(m["intent"])
            window_counts[intent] = window_counts.get(intent, 0) + 1
    actions: dict[str, int] = {}
    for intent in ACTION_INTENTS:
        earlier = max(all_counts.get(intent, 0) - window_counts.get(intent, 0), 0)
        if earlier > 0:
            actions[intent] = earlier
    return {"turns": max(int(total_users) - window_users, 0), "actions": actions}


async def _last_artifact(
    db: AsyncSession, user_id: str, job_id: str
) -> dict[str, Any] | None:
    """L2：最近一次生成产出（话术 / 匹配简历）的引用，不带全文。"""
    row = (
        await db.execute(
            select(ConversationMessage)
            .where(
                ConversationMessage.user_id == user_id,
                ConversationMessage.job_id == job_id,
                ConversationMessage.role == MESSAGE_ROLE_ASSISTANT,
                ConversationMessage.status == MESSAGE_STATUS_COMPLETE,
                ConversationMessage.intent.in_(ARTIFACT_INTENTS),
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
    key = "cover_letter_id" if row.intent == "cover_letter" else "derived_resume_id"
    artifact_id = payload.get(key)
    if not artifact_id:
        return None
    return {
        "type": row.intent,
        "id": str(artifact_id),
        "created_at": iso_utc(row.created_at) or "",
    }


async def build_context(
    db: AsyncSession,
    *,
    user_id: str,
    job_id: str,
    current_message: str,
    job: Job | None = None,
    preferences: dict[str, Any] | None = None,
    memories: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """返回传给决策层的精简上下文（结构见规划 §2A.4 + L2 补齐）。

    job 未显式传入时按 job_id 自行回查（调用方不必记得传，避免 L2 静默丢失）；
    job_id="new" 的首轮上下文最小，仅含偏好、长期记忆与当前消息。
    偏好 / 记忆未传入时各自读库一次。
    current 只带 message：intent 与 scene 由决策层 Reason 产出，不预置成分类器。
    """
    if job is None and job_id != "new":
        candidate = await db.get(Job, job_id)
        if candidate is not None and candidate.user_id == user_id:
            job = candidate
    if job is not None and job.user_id != user_id:
        raise ValueError("job does not belong to user")

    resolved_pref = (
        preferences if preferences is not None else await get_preferences(db, user_id)
    )
    resolved_memories = (
        memories if memories is not None else await list_memories(db, user_id)
    )
    job_view: dict[str, Any] = {
        "id": job_id,
        "title": "",
        "company": "",
        "status": "",
        "jd_summary": "",
    }
    if job is not None:
        job_view = {
            "id": job.id,
            "title": job.title,
            "company": job.company or "",
            "status": job.status or "",
            "jd_summary": _shorten(job.jd_text, JD_SUMMARY_CHARS),
        }

    history = await _recent_turns(db, user_id, job_id)
    return {
        "user": {
            "tone": resolved_pref.get("tone"),
            "salutation": resolved_pref.get("salutation"),
            "max_length": resolved_pref.get("max_length"),
            "default_resume_id": resolved_pref.get("default_resume_id"),
            "memories": [
                {
                    "id": str(m.get("id", "")),
                    "content": str(m.get("content", "")),
                    "source": str(m.get("source", "user")),
                }
                for m in resolved_memories
                if isinstance(m, dict) and m.get("content")
            ],
        },
        "job": job_view,
        "resume": await _selected_resume(db, user_id, job_id),
        "last_artifact": await _last_artifact(db, user_id, job_id),
        "earlier": await _earlier_summary(db, user_id, job_id, history),
        "history": history,
        "current": {"message": current_message},
    }


def _estimate_tokens(value: Any) -> int:
    """粗估上下文 token：CJK 约 1 字 1 token，其余按 4 字符 1 token。"""
    text = json.dumps(value, ensure_ascii=False, default=str)
    cjk = sum(1 for ch in text if ord(ch) >= 0x2E80)
    other = len(text) - cjk
    return max(1, cjk + (other + 3) // 4)


async def build_context_detail(
    db: AsyncSession,
    *,
    user_id: str,
    job: Job,
    current_message: str = "",
) -> dict[str, Any]:
    """把「实际装配的上下文」整理成上下文抽屉可展示的结构。

    各层内容直接取自 build_context() 的返回值，保证抽屉展示的就是真正交给
    决策层的内容（同一装配口径）；JD 全文仅用于展示，会明确标注全文不入上下文。
    """
    preferences = await get_preferences(db, user_id)
    context = await build_context(
        db,
        user_id=user_id,
        job_id=job.id,
        current_message=current_message,
        job=job,
        preferences=preferences,
    )

    stats = (
        await db.execute(
            select(
                func.count().label("total"),
                func.coalesce(
                    func.sum(
                        case(
                            (ConversationMessage.role == MESSAGE_ROLE_SYSTEM, 1),
                            else_=0,
                        )
                    ),
                    0,
                ).label("system"),
                func.coalesce(
                    func.sum(
                        case(
                            (ConversationMessage.role == MESSAGE_ROLE_TOOL, 1),
                            else_=0,
                        )
                    ),
                    0,
                ).label("tool"),
                func.coalesce(
                    func.sum(
                        case(
                            (
                                ConversationMessage.status == MESSAGE_STATUS_INTERRUPTED,
                                1,
                            ),
                            else_=0,
                        )
                    ),
                    0,
                ).label("interrupted"),
                func.coalesce(
                    func.sum(
                        case(
                            (
                                ConversationMessage.role.in_(
                                    (MESSAGE_ROLE_USER, MESSAGE_ROLE_ASSISTANT)
                                )
                                & (
                                    ConversationMessage.status
                                    == MESSAGE_STATUS_COMPLETE
                                ),
                                1,
                            ),
                            else_=0,
                        )
                    ),
                    0,
                ).label("eligible"),
            ).where(
                ConversationMessage.user_id == user_id,
                ConversationMessage.job_id == job.id,
            )
        )
    ).one()

    history = [m for m in (context.get("history") or []) if isinstance(m, dict)]
    # payload 剔除计数只算窗口内保留的消息：tool / interrupted / 窗口外消息本就整体
    # 不进上下文，再计一次 payload 会与 tool / interrupted / out_of_window 重复。
    history_ids = [str(m.get("message_id") or "") for m in history]
    history_ids = [mid for mid in history_ids if mid]
    payload_count = 0
    if history_ids:
        payload_count = int(
            (
                await db.execute(
                    select(func.count()).where(
                        ConversationMessage.user_id == user_id,
                        ConversationMessage.job_id == job.id,
                        ConversationMessage.id.in_(history_ids),
                        ConversationMessage.payload.is_not(None),
                        ConversationMessage.payload != "",
                    )
                )
            ).scalar_one()
        )

    pref_view = context.get("user") or {}
    memory_view = [
        {
            "id": str(m.get("id", "")),
            "content": str(m.get("content", "")),
            "source": str(m.get("source", "user")),
        }
        for m in (pref_view.get("memories") or [])
        if isinstance(m, dict) and m.get("content")
    ]
    default_resume_id = pref_view.get("default_resume_id")
    default_resume_title: str | None = None
    if default_resume_id:
        resume_row = await db.get(MasterResume, default_resume_id)
        if resume_row is not None and resume_row.user_id == user_id:
            default_resume_title = resume_row.title

    resume = context.get("resume")
    resume_view = (
        {
            "id": str(resume.get("id", "")),
            "title": str(resume.get("title", "")),
            "selected_by": str(resume.get("selected_by", "auto")),
            "reason": str(resume.get("reason", "")),
        }
        if isinstance(resume, dict) and resume.get("id")
        else None
    )

    last_artifact = context.get("last_artifact")
    artifact_view = (
        {
            "type": str(last_artifact.get("type", "")),
            "id": str(last_artifact.get("id", "")),
            "created_at": str(last_artifact.get("created_at", "")),
        }
        if isinstance(last_artifact, dict) and last_artifact.get("id")
        else None
    )

    earlier = context.get("earlier") or {}
    earlier_actions = {
        str(k): int(v)
        for k, v in (earlier.get("actions") or {}).items()
        if isinstance(v, int) and v > 0
    }

    system_count = int(stats.system or 0)
    tool_count = int(stats.tool or 0)
    interrupted_count = int(stats.interrupted or 0)
    eligible_total = int(stats.eligible or 0)
    job_view = context.get("job") or {}
    jd_text = job.jd_text or ""
    turns_in_window = sum(1 for m in history if m.get("role") == MESSAGE_ROLE_USER)

    return {
        "job_id": job.id,
        "job": {
            "id": job.id,
            "title": job.title or "",
            "company": job.company or "",
            "status": job.status or "",
            "jd_text": jd_text,
            "jd_summary": str(job_view.get("jd_summary") or ""),
            "jd_total_chars": len(jd_text.strip()),
        },
        "resume": resume_view,
        "last_artifact": artifact_view,
        "preferences": {
            "tone": pref_view.get("tone"),
            "salutation": pref_view.get("salutation"),
            "max_length": pref_view.get("max_length"),
            "default_resume_id": default_resume_id,
            "default_resume_title": default_resume_title,
        },
        "memories": memory_view,
        "earlier": {
            "turns": int(earlier.get("turns") or 0),
            "actions": earlier_actions,
        },
        "history": [
            {
                "role": str(m.get("role", "")),
                "content": str(m.get("content", "")),
                "intent": m.get("intent"),
                "message_id": str(m.get("message_id", "")),
            }
            for m in history
        ],
        "window": {
            "turn_limit": CONTEXT_WINDOW_TURNS,
            "message_cap": MESSAGE_CAP,
            "turns_in_window": turns_in_window,
            "messages_in_window": len(history),
            "messages_total": eligible_total,
        },
        "excluded": {
            "system": system_count,
            "tool": tool_count,
            "interrupted": interrupted_count,
            "payload": payload_count,
            "out_of_window": max(eligible_total - len(history), 0),
        },
        "tokens": _estimate_tokens(context),
    }
