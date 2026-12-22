"""话术（JD 话术）API：与简历匹配解耦的独立资源。

端点前缀 /api/cover-letters：
  POST   /               生成话术（调 run_cover_letter，落库；生成前预扣积分）
  GET    /               话术列表（可按 derived_resume_id 过滤）
  GET    /{id}           话术详情
  PUT    /{id}           更新正文（用户二次编辑，不消耗积分）
  DELETE /{id}           删除话术
  POST   /{id}/regenerate 换措辞重新生成（再次预扣积分）

话术与简历匹配共享 users.credits：每次生成 / 重生成预扣 cover_letter_cost（默认 1）
积分，失败归还，与 create_match 的积分策略一致。关联衍生简历时必须为本人的记录。
"""
from __future__ import annotations

import time
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import settings
from app.core.database import get_db
from app.core.logging import get_logger
from app.core.prompts import COVER_LETTER_SCENES
from app.models.cover_letter import CoverLetter
from app.models.derived_resume import DerivedResume
from app.models.job import JOB_STATUS_DEFAULT
from app.models.llm_usage import ENDPOINT_COVER_LETTER
from app.models.user import UNLIMITED_CREDITS, User
from app.schemas.agent import CoverLetterRequest, CoverLetterResult
from app.services.agent import run_cover_letter
from app.services.jd_images import JDImageError, resolve_jd_text
from app.services.job import attach_or_create_job, promote_for_action
from app.services.memories import list_memories
from app.services.preferences import get_preferences
from app.services.quota import consume_credits, refund_credits
from app.services.trace_observability import finish_trace, record_span, start_trace, trace_context
from app.services.usage import track_llm

logger = get_logger("cover_letter")

router = APIRouter(prefix="/api/cover-letters", tags=["cover-letters"])


class CoverLetterUpdate(BaseModel):
    """用户二次编辑话术正文（仅保存，不触发 LLM、不消耗额度）。"""

    content: str


class CoverLetterRegenerate(BaseModel):
    """重新生成可选覆盖场景；不传则沿用原 scene。"""

    scene: str | None = None


def _to_result(
    c: CoverLetter, remaining_credits: int | None = None, job_id: str | None = None
) -> CoverLetterResult:
    """ORM 行 → 响应模型（datetime 转 iso 字符串）。

    remaining_credits 仅由「生成 / 重生成」端点填充（消耗积分后回查的最新余额），
    其余非消耗型操作传 None，前端据此不刷新配额显示。
    job_id 缺省取 c.job_id（写链路已挂载）；调用方亦可直接覆盖传入。
    """
    return CoverLetterResult(
        id=c.id,
        content=c.content,
        scene=c.scene,
        model=c.model,
        created_at=c.created_at.isoformat(),
        updated_at=c.updated_at.isoformat(),
        remaining_credits=remaining_credits,
        job_id=job_id if job_id is not None else c.job_id,
    )


async def _remaining_credits(db: AsyncSession, user: User) -> int:
    """扣额后回查用户最新剩余积分（绕过 identity map 强制从 DB 重读）。"""
    fresh = await db.get(User, user.id, populate_existing=True)
    if fresh.unlimited_credits:
        return UNLIMITED_CREDITS
    return max(int(fresh.credits), 0)


def _ensure_owner(c: CoverLetter | None, user: User) -> CoverLetter:
    """校验话术归属当前用户：非本人记录返回 404，不暴露资源是否存在。"""
    if c is None or c.user_id != user.id:
        raise HTTPException(status_code=404, detail="话术不存在")
    return c


async def _generate_text(
    user: User,
    jd_text: str,
    resume_text: str,
    scene: str,
    *,
    db: AsyncSession,
) -> str:
    """预扣积分后调用 LLM 生成话术；失败归还积分并转 503。

    抽取为内部函数，供「生成」与「重生成」复用同一套积分 + 错误处理。
    """
    # 场景白名单校验：非法 scene 会让 prompt 静默退化为默认场景，
    # 与用户预期不符，因此在扣积分之前直接拒绝。
    if scene not in COVER_LETTER_SCENES:
        raise HTTPException(
            status_code=400,
            detail=f"场景不合法，仅支持：{'/'.join(COVER_LETTER_SCENES)}",
        )

    # 与对话页口径一致：旧表单入口同样遵守固定偏好与长期记忆，
    # 避免「对话里生效、表单页不生效」的行为差异。
    # 必须在扣积分之前读取：读取失败不应造成「已扣费却未进入退还保护块」。
    preferences = await get_preferences(db, user.id)
    memories = await list_memories(db, user.id)

    reserved = False
    if not user.unlimited_credits:
        if not await consume_credits(user.id, settings.cover_letter_cost):
            raise HTTPException(
                status_code=403,
                detail=(
                    f"积分不足，无法生成话术"
                    f"（每次消耗 {settings.cover_letter_cost} 积分）。"
                    "请联系管理员获取新的注册码或调整积分"
                ),
            )
        reserved = True
    trace_id = await start_trace(user.id, ENDPOINT_COVER_LETTER)
    started = time.perf_counter()
    try:
        # 用量台账（Plan.md R1）：生成与重新生成共用此函数，故埋点放这里一次覆盖
        with trace_context(trace_id):
            async with track_llm(ENDPOINT_COVER_LETTER, user_id=user.id):
                result = await run_cover_letter(
                    jd_text=jd_text,
                    resume_text=resume_text,
                    scene=scene,
                    preferences=preferences,
                    memories=memories,
                )
        await record_span(
            trace_id,
            step_key="cover_letter",
            status="success",
            latency_ms=round((time.perf_counter() - started) * 1000),
        )
        await finish_trace(trace_id, status="success")
        return result
    except RuntimeError as e:
        await finish_trace(trace_id, status="error", error=e)
        # LLM 未配置 / 超时 / 调用失败等可预期错误 → 503
        if reserved:
            await refund_credits(user.id, settings.cover_letter_cost)
        logger.warning("话术生成失败（503）: %s", e)
        raise HTTPException(status_code=503, detail=str(e))
    except Exception:
        await finish_trace(trace_id, status="error")
        # 未预期异常：归还积分后按原样抛出（全局兜底转 500）
        if reserved:
            await refund_credits(user.id, settings.cover_letter_cost)
        raise


# 2.0 strangler：前端仅暴露对话式入口，本 POST 生成路由保留一个迭代作为
# 回滚通道；下一迭代按产品级验收数据决定是否移除（规划 §4.2 / §7.1）。
@router.post("", summary="生成话术（JD 话术匹配）", deprecated=True)
async def create_cover_letter(
    req: CoverLetterRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    # JD 截图 → 文本：先识别再校验，允许「只传截图、不填文本」的纯图片 JD。
    try:
        jd_text = await resolve_jd_text(req.jd_text, req.jd_images)
    except JDImageError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))

    if not req.resume_text.strip() or not jd_text.strip():
        raise HTTPException(status_code=400, detail="简历文本与岗位描述均不能为空")

    # 归属校验：若关联衍生简历，必须是本人记录（不存在 / 他人记录统一 404）
    if req.derived_resume_id:
        dr = await db.get(DerivedResume, req.derived_resume_id)
        if dr is None or dr.user_id != user.id:
            raise HTTPException(status_code=404, detail="关联的衍生简历不存在")

    content = await _generate_text(user, jd_text, req.resume_text, req.scene, db=db)
    user_id = user.id
    should_refund = not user.unlimited_credits
    result_committed = False
    try:
        # attach 会 flush 候选卡以原子处理并发，因此必须在 LLM/独立预扣事务结束后执行，
        # 避免生成期间占用 SQLite 写锁。
        job = await attach_or_create_job(
            db, user_id, jd_text, initial_status=JOB_STATUS_DEFAULT
        )
        cover = CoverLetter(
            user_id=user_id,
            derived_resume_id=req.derived_resume_id,
            job_id=job.id,
            resume_text=req.resume_text,
            jd_text=jd_text,
            scene=req.scene,
            content=content,
            model=settings.llm_model,
        )
        db.add(cover)
        await promote_for_action(db, job, JOB_STATUS_DEFAULT)
        await db.commit()
        result_committed = True
        await db.refresh(cover)
    except Exception:
        if not result_committed:
            await db.rollback()
            if should_refund:
                await refund_credits(user_id, settings.cover_letter_cost)
        raise
    # 生成消耗了积分：回查最新余额供前端刷新侧边栏显示
    remaining = await _remaining_credits(db, user)
    return _to_result(cover, remaining_credits=remaining)


@router.get("", summary="话术列表")
async def list_cover_letters(
    derived_resume_id: str | None = None,
    job_id: str | None = None,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    stmt = select(CoverLetter).where(CoverLetter.user_id == user.id)
    if derived_resume_id:
        stmt = stmt.where(CoverLetter.derived_resume_id == derived_resume_id)
    if job_id:
        stmt = stmt.where(CoverLetter.job_id == job_id)
    stmt = stmt.order_by(CoverLetter.created_at.desc())
    rows = (await db.execute(stmt)).scalars().all()
    return [_to_result(c) for c in rows]


@router.get("/{cover_id}", summary="话术详情")
async def get_cover_letter(
    cover_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    cover = await db.get(CoverLetter, cover_id)
    _ensure_owner(cover, user)
    return _to_result(cover)


@router.put("/{cover_id}", summary="更新话术正文（用户二次编辑）")
async def update_cover_letter(
    cover_id: str,
    payload: CoverLetterUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    cover = await db.get(CoverLetter, cover_id)
    _ensure_owner(cover, user)
    # 仅保存用户编辑，不触发 LLM、不消耗额度
    cover.content = payload.content
    await db.commit()
    await db.refresh(cover)
    return _to_result(cover)


@router.delete("/{cover_id}", summary="删除话术")
async def delete_cover_letter(
    cover_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    cover = await db.get(CoverLetter, cover_id)
    _ensure_owner(cover, user)
    await db.delete(cover)
    await db.commit()
    return {"id": cover.id, "deleted": True}


@router.post("/{cover_id}/regenerate", summary="重新生成话术")
async def regenerate_cover_letter(
    cover_id: str,
    payload: CoverLetterRegenerate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    cover = await db.get(CoverLetter, cover_id)
    _ensure_owner(cover, user)
    # 重生成用原快照的 resume_text / jd_text，scene 可被本次请求覆盖
    scene = payload.scene or cover.scene
    content = await _generate_text(user, cover.jd_text, cover.resume_text, scene, db=db)
    cover.content = content
    cover.scene = scene
    cover.model = settings.llm_model
    # updated_at 由模型 onupdate 自动刷新
    try:
        await db.commit()
        await db.refresh(cover)
    except Exception:
        if not user.unlimited_credits:
            await refund_credits(user.id, settings.cover_letter_cost)
        raise
    # 重生成同样消耗积分：回查最新余额供前端刷新
    remaining = await _remaining_credits(db, user)
    return _to_result(cover, remaining_credits=remaining)
