"""对话 API（2.0 对话式入口）。

端点前缀 /api/conversations：
  POST   /resumes/select    单次比较式选简历（供「换份简历」纠正）
  GET    ""                 会话列表（游标分页，只返回有消息的 job）
  GET    /{job_id}          拉取该岗位的完整对话消息流（情景记忆）
  DELETE /{job_id}          删除会话：**仅删 conversation_messages**
  POST   /{job_id}/message  发送一条消息，走 ReAct 循环，响应 SSE 流

⚠ 路由声明顺序：静态子路径 /resumes/select 必须声明在 /{job_id} 系列之前，
否则会被动态段吞掉（与 jobs.py 的 /stats 同类约束）。

删除语义（MVP 复审）：删除会话只清消息，岗位卡 / 话术 / 匹配资产全部保留；
删除岗位卡由 jobs.py 的 purge 链路显式清理消息，两个方向互不影响。
"""
from __future__ import annotations

import json
from typing import Any

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from sqlalchemy import delete as sa_delete, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import settings
from app.core.database import get_db
from app.core.prompts import COVER_LETTER_SCENES
from app.core.ratelimit import SlidingWindowLimiter
from app.core.timeutils import iso_utc
from app.models.conversation_message import ConversationMessage
from app.models.job import Job
from app.models.master_resume import MasterResume
from app.models.user import User
from app.schemas.conversation import (
    ConversationContextOut,
    ConversationHistoryOut,
    ConversationListOut,
    ConversationMessageIn,
    ConversationMessageOut,
    ConversationSummaryOut,
    ResumeSelectOut,
    ResumeSelectRequest,
)
from app.services.conversation import conversation_event_stream
from app.services.context import build_context_detail
from app.services.jd_images import JDImageError, resolve_jd_text
from app.services.preferences import get_preferences
from app.services.resume_select import select_resume

router = APIRouter(prefix="/api/conversations", tags=["conversations"])

# P2：选简历是 0 积分 LLM 端点，加每用户每小时滑动窗口护栏（与 PDF 导出同构）。
resume_select_limiter = SlidingWindowLimiter(
    window_seconds=3600,
    max_hits=settings.resume_select_rate_limit_per_hour,
    detail="选简历请求过于频繁，请稍后再试",
)


def _owned_job(job: Job | None, user: User) -> Job:
    if job is None or job.user_id != user.id:
        raise HTTPException(status_code=404, detail="岗位不存在")
    return job


def _parse_payload(raw: str | None) -> dict[str, Any] | None:
    if not raw:
        return None
    try:
        value = json.loads(raw)
        return value if isinstance(value, dict) else None
    except (TypeError, ValueError):
        return None


def _to_out(row: ConversationMessage) -> ConversationMessageOut:
    return ConversationMessageOut(
        id=row.id,
        role=row.role,
        content=row.content,
        intent=row.intent,
        payload=_parse_payload(row.payload),
        status=row.status,
        # naive UTC 补 +00:00 后缀：前端 new Date 按本地时区解析无后缀字符串会偏差
        created_at=iso_utc(row.created_at) or "",
    )


@router.post("/resumes/select", summary="按 JD 单次比较式选简历（0 积分）")
async def select_resume_endpoint(
    req: ResumeSelectRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    resume_select_limiter.check(user.id)
    preferences = await get_preferences(db, user.id)
    result = await select_resume(
        db, user_id=user.id, jd_text=req.jd_text, preferences=preferences
    )
    return ResumeSelectOut(**result)


def _decode_cursor(cursor: str | None) -> tuple[datetime | None, str | None]:
    """游标格式 ``<last_message_at>|<job_id>``；坏游标一律退化为从头开始。

    兼容带时区后缀（+00:00）的新游标：统一折回 naive UTC，与 DB 读回的
    naive datetime 口径一致，避免 aware/naive 比较产生错位。
    """
    if not cursor or "|" not in cursor:
        return None, None
    raw_at, raw_id = cursor.split("|", 1)
    if not raw_id:
        return None, None
    try:
        parsed = datetime.fromisoformat(raw_at)
    except ValueError:
        return None, None
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed, raw_id


def _last_preview(content: str) -> str:
    """末条消息预览：单行、截 80 字，避免长产物撑爆侧栏行。"""
    flat = " ".join((content or "").split())
    return flat[:80]


@router.get("", summary="会话列表（游标分页，只返回有消息的岗位）")
async def list_conversations(
    limit: int = Query(30, ge=1, le=100),
    cursor: str | None = Query(None, description="<last_message_at>|<job_id>"),
    q: str | None = Query(None, max_length=100, description="搜索关键词：岗位 / 公司 / 消息内容，不区分大小写"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """侧栏数据源：按 last_message_at 倒序，游标分页。

    与 ``/api/jobs`` 的区别是**只返回有消息的 job**——删会话只删消息（M13），
    看板（全部岗位）与列表（有消息的线程）必然不重合，这是设计稿 §1.4 的语义。
    游标用 (last_message_at, job_id) 复合键，避免同一时间戳的多行重复/遗漏；
    不用 offset 是因为新消息会让列表持续重排。

    ``q``：服务端全量搜索（岗位名 / 公司 / 消息内容），只作用于当前用户的会话，
    与游标分页正交（先过滤再翻页）。
    """
    cursor_at, cursor_id = _decode_cursor(cursor)

    # 分组聚合 + JOIN 岗位：一次查询拿到分页页，子查询取末条消息与步数，
    # 避免应用层按 job 循环查询（与 get_jobs_aggregates 同构）。
    grouped = (
        select(
            ConversationMessage.job_id.label("job_id"),
            func.max(ConversationMessage.created_at).label("last_at"),
            func.count().label("msg_count"),
        )
        .where(ConversationMessage.user_id == user.id)
        .group_by(ConversationMessage.job_id)
        .subquery()
    )
    stmt = (
        select(
            Job.id,
            Job.title,
            Job.company,
            Job.status,
            grouped.c.last_at,
            grouped.c.msg_count,
            select(ConversationMessage.content)
            .where(
                ConversationMessage.user_id == user.id,
                ConversationMessage.job_id == grouped.c.job_id,
            )
            .order_by(
                ConversationMessage.created_at.desc(), ConversationMessage.id.desc()
            )
            .limit(1)
            .scalar_subquery()
            .label("last_preview"),
            select(ConversationMessage.payload)
            .where(
                ConversationMessage.user_id == user.id,
                ConversationMessage.job_id == grouped.c.job_id,
                ConversationMessage.role == "assistant",
            )
            .order_by(
                ConversationMessage.created_at.desc(), ConversationMessage.id.desc()
            )
            .limit(1)
            .scalar_subquery()
            .label("steps_payload"),
        )
        .join(grouped, grouped.c.job_id == Job.id)
        .where(Job.user_id == user.id)
    )
    # 搜索：岗位名 / 公司 / 任意消息内容（不区分大小写），在 SQL 侧全量匹配，
    # 不受客户端已加载分页的限制；游标分页在过滤后的结果集上继续工作。
    term = (q or "").strip()
    if term:
        escaped = (
            term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        )
        pattern = f"%{escaped}%"
        stmt = stmt.where(
            or_(
                Job.title.ilike(pattern, escape="\\"),
                Job.company.ilike(pattern, escape="\\"),
                exists(
                    select(ConversationMessage.id).where(
                        ConversationMessage.user_id == user.id,
                        ConversationMessage.job_id == Job.id,
                        ConversationMessage.content.ilike(pattern, escape="\\"),
                    )
                ),
            )
        )
    if cursor_at is not None and cursor_id is not None:
        stmt = stmt.where(
            (grouped.c.last_at < cursor_at)
            | (
                (grouped.c.last_at == cursor_at)
                & (Job.id < cursor_id)
            )
        )
    rows = (
        await db.execute(
            stmt.order_by(grouped.c.last_at.desc(), Job.id.desc()).limit(limit + 1)
        )
    ).all()

    items: list[ConversationSummaryOut] = []
    for row in rows[:limit]:
        steps = 0
        raw = _parse_payload(row.steps_payload)
        if raw is not None and isinstance(raw.get("steps"), int):
            steps = max(raw["steps"], 0)
        items.append(
            ConversationSummaryOut(
                job_id=row.id,
                title=row.title or "未命名岗位",
                company=row.company or "",
                status=row.status,
                last_message_at=iso_utc(row.last_at) or "",
                last_preview=_last_preview(row.last_preview or ""),
                step_count=steps,
                msg_count=int(row.msg_count or 0),
            )
        )

    next_cursor = None
    if len(rows) > limit and rows[limit - 1].last_at is not None:
        # 游标以原始字符串放入 JSON 响应，不再 quote：前端发送时会统一
        # encodeURIComponent 编码一次，此前 quote+前端编码双重转义导致
        # 服务端永远解不出游标（翻页被静默退化回第一页）。
        next_cursor = f"{iso_utc(rows[limit - 1].last_at)}|{rows[limit - 1].id}"
    return ConversationListOut(items=items, next_cursor=next_cursor)


@router.get("/{job_id}", summary="拉取岗位的完整对话消息流")
async def get_conversation(
    job_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    _owned_job(await db.get(Job, job_id), user)
    rows = (
        await db.execute(
            select(ConversationMessage)
            .where(
                ConversationMessage.user_id == user.id,
                ConversationMessage.job_id == job_id,
            )
            .order_by(
                ConversationMessage.created_at.asc(), ConversationMessage.id.asc()
            )
        )
    ).scalars().all()
    return ConversationHistoryOut(
        job_id=job_id, messages=[_to_out(row) for row in rows]
    )


@router.get("/{job_id}/context", summary="查看当前会话的上下文装配明细")
async def get_conversation_context(
    job_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """上下文抽屉数据源：与 build_context() 同一装配口径。

    返回三层内容（L3 固定偏好 + 长期记忆 / L2 岗位快照 + 选中简历 + 最近产出引用 / L1 最近 6 轮
    工作记忆）与早前轮次统计、剔除计数；含岗位 JD 原文供展示；不返回 system
    prompt 原文、工具 schema 与模型名。tokens 为已装配历史的粗估，不含本轮待发送输入。
    """
    job = _owned_job(await db.get(Job, job_id), user)
    detail = await build_context_detail(db, user_id=user.id, job=job)
    return ConversationContextOut(**detail)


@router.delete("/{job_id}", summary="删除会话（仅清消息，岗位资产保留）")
async def delete_conversation(
    job_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    _owned_job(await db.get(Job, job_id), user)
    result = await db.execute(
        sa_delete(ConversationMessage).where(
            ConversationMessage.user_id == user.id,
            ConversationMessage.job_id == job_id,
        )
    )
    await db.commit()
    return {
        "job_id": job_id,
        "deleted_messages": result.rowcount or 0,
        "assets_preserved": True,
    }


@router.post(
    "/{job_id}/message",
    summary="发送对话消息（ReAct + SSE 流式）",
    response_class=StreamingResponse,
)
async def post_conversation_message(
    job_id: str,
    req: ConversationMessageIn,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    if req.scene not in COVER_LETTER_SCENES:
        raise HTTPException(
            status_code=400,
            detail=f"场景不合法，仅支持：{'/'.join(COVER_LETTER_SCENES)}",
        )

    # 1.x 的 JD 截图能力迁移进对话入口：首轮建档前做一次多模态识别，把
    # 识别文本并入 jd_text。已有岗位卡时沿用 job.jd_text，绝不重复 OCR。
    if job_id == "new" and req.jd_images:
        try:
            resolved = await resolve_jd_text(req.jd_text or "", req.jd_images)
        except JDImageError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except RuntimeError as e:
            raise HTTPException(status_code=503, detail=str(e))
        req = req.model_copy(update={"jd_text": resolved})

    job: Job | None = None
    if job_id == "new":
        # 首轮：一会话必须绑定一岗位，由编排层用 create_job 确定性建档。
        if not (req.jd_text or "").strip():
            raise HTTPException(
                status_code=400, detail="首次对话需要提供岗位描述（jd_text 或 JD 截图）"
            )
    else:
        job = _owned_job(await db.get(Job, job_id), user)

    if req.resume_id:
        resume = await db.get(MasterResume, req.resume_id)
        if resume is None or resume.user_id != user.id:
            raise HTTPException(status_code=404, detail="简历不存在")

    return StreamingResponse(
        conversation_event_stream(user=user, job=job, req=req),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",  # 禁止 Nginx 缓冲 SSE
            "Connection": "keep-alive",
        },
    )
