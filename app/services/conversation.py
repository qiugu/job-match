"""对话编排：把 ReAct、工具、生成动作、积分、落库与 SSE 帧串成一条流。

计费口径（docs/v2/PLAN_conversation_memory.md §0.4）：工具 0 积分；生成动作按
现有单价（话术 cover_letter_cost=1 / 匹配 resume_match_cost=5）。每轮最多一个
生成动作，因此单轮最多扣费一次，发起前即可预告积分。

工程约束：
- 所有消息 / 产物落库都走独立短事务；SSE 生成器不在生成期间持有写事务，
  与 quota.py 的预扣/归还同构（SQLite WAL + busy_timeout 下的并发前提）。
- streaming 期间不落库；done 事件前才把完整文本写入 conversation_messages。
- 客户端在 done 前断连：已生成片段以 interrupted 状态落库，不退款（与既有
  regenerate 语义一致），避免「已扣积分 + 内容全丢」。
"""
from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import AsyncGenerator
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core import database as database_module
from app.core.config import settings
from app.core.logging import get_logger
from app.models.conversation_message import (
    MESSAGE_ROLE_ASSISTANT,
    MESSAGE_ROLE_TOOL,
    MESSAGE_ROLE_USER,
    MESSAGE_STATUS_COMPLETE,
    MESSAGE_STATUS_INTERRUPTED,
    ConversationMessage,
)
from app.models.cover_letter import CoverLetter
from app.models.derived_resume import DerivedResume
from app.models.job import JOB_STATUS_DEFAULT, JOB_STATUS_RESUME_READY, Job
from app.models.llm_usage import (
    ENDPOINT_CONVERSATION,
    ENDPOINT_COVER_LETTER,
    ENDPOINT_MATCH,
)
from app.models.master_resume import MasterResume
from app.models.user import UNLIMITED_CREDITS, User
from app.schemas.conversation import ConversationMessageIn
from app.services.agent import run_cover_letter_stream, run_match
from app.services.context import build_context
from app.services.job import attach_or_create_job, promote_for_action
from app.services.memories import list_memories, render_memory_guidance
from app.services.preferences import get_preferences
from app.services.quota import consume_credits, refund_credits
from app.services.react import run_react
from app.services.resume_select import select_resume
from app.services.trace_observability import (
    finish_trace,
    record_span,
    start_trace,
    trace_context,
)
from app.services.usage import track_llm

logger = get_logger("conversation")

# 断连兜底落库是 fire-and-forget task：保留强引用，避免事件循环 GC 掉未完成任务。
_background_tasks: set[asyncio.Task] = set()


def sse_frame(event: str, data: dict[str, Any]) -> str:
    """构造一帧 SSE；data 一律单行 JSON，避免多行 data 破坏解析。"""
    return (
        f"event: {event}\n"
        f"data: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"
    )


async def persist_message(
    *,
    user_id: str,
    job_id: str,
    role: str,
    content: str,
    intent: str | None = None,
    payload: dict[str, Any] | None = None,
    status: str = MESSAGE_STATUS_COMPLETE,
) -> str:
    """独立短事务落一条消息，返回 message_id。流式过程中不调用，只在完成时调用。"""
    message_id = uuid.uuid4().hex
    async with database_module.AsyncSessionLocal() as db:
        db.add(
            ConversationMessage(
                id=message_id,
                user_id=user_id,
                job_id=job_id,
                role=role,
                content=content,
                intent=intent,
                payload=json.dumps(payload, ensure_ascii=False) if payload else None,
                status=status,
            )
        )
        await db.commit()
    return message_id


async def _persist_cover_letter(
    db: AsyncSession,
    *,
    user_id: str,
    job: Job,
    resume_text: str,
    scene: str,
    content: str,
) -> str:
    """话术产物落既有 cover_letters 表（对话消息的 payload 持久化载体）。"""
    cover = CoverLetter(
        user_id=user_id,
        job_id=job.id,
        derived_resume_id=None,
        resume_text=resume_text,
        jd_text=job.jd_text,
        scene=scene,
        content=content,
        model=settings.llm_model,
    )
    db.add(cover)
    await promote_for_action(db, job, JOB_STATUS_DEFAULT)
    await db.commit()
    return cover.id


async def _persist_derived(
    db: AsyncSession,
    *,
    user_id: str,
    job: Job,
    keywords: list[str],
    markdown_content: str,
    analysis: dict[str, Any] | None,
) -> str:
    """匹配产物落既有 derived_resumes 表；状态推进统一经 promote_for_action。"""
    derived_id = uuid.uuid4().hex
    db.add(
        DerivedResume(
            id=derived_id,
            user_id=user_id,
            job_id=job.id,
            title=f"匹配简历·{job.title or '未命名岗位'}",
            jd_text=job.jd_text,
            markdown_content=markdown_content,
            keywords=json.dumps(keywords, ensure_ascii=False),
            analysis_json=json.dumps(analysis, ensure_ascii=False)
            if analysis is not None
            else None,
        )
    )
    await promote_for_action(db, job, JOB_STATUS_RESUME_READY)
    await db.commit()
    return derived_id


async def _remaining_credits(db: AsyncSession, user_id: str, user: User) -> int:
    fresh = await db.get(User, user_id, populate_existing=True)
    return (
        UNLIMITED_CREDITS
        if fresh.unlimited_credits
        else max(int(fresh.credits), 0)
    )


def _spawn(coro) -> None:
    """fire-and-forget 落库 / 退款：断连时生成器已被取消，不能就地 await。"""
    task = asyncio.create_task(coro)
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)


async def conversation_event_stream(
    *, user: User, job: Job | None, req: ConversationMessageIn
) -> AsyncGenerator[str, None]:
    """SSE 事件生成器。可脱离 HTTP 直接驱动，便于断连兜底单测。

    事件：reasoning / tool_call / tool_result / resume_selected / message /
    stage / done / error（协议见规划 §4.1）。
    """
    user_id = user.id
    effective_job_id = job.id if job is not None else "new"
    buffer: list[str] = []
    done_emitted = False
    reserved = False
    cost = 0
    trace_id = ""
    driver: asyncio.Task | None = None

    try:
        # 生成器自管会话，不依赖 FastAPI yield 依赖的生命周期（streaming 场景下
        # 依赖清理发生在响应结束之后，显式自建更可控，也便于测试 monkeypatch）。
        async with database_module.AsyncSessionLocal() as db:
            # 首轮（job_id="new"）：确定性建档，等价于 create_job 工具轨迹。
            # 一会话必须绑定一岗位，这一步不能交给 LLM 自主决定。
            if job is None:
                job = await attach_or_create_job(db, user_id, req.jd_text or "")
                await db.commit()
                effective_job_id = job.id
                yield sse_frame(
                    "tool_call", {"tool": "create_job", "args": {"jd_text": "（用户提供）"}}
                )
                yield sse_frame(
                    "tool_result",
                    {
                        "tool": "create_job",
                        "result": {
                            "ok": True,
                            "result": {"job_id": job.id, "title": job.title},
                        },
                    },
                )
            else:
                # P0-1：job 实例由 API 请求会话取出，而本生成器自管会话。
                # transition() 里 job.status 的 ORM 属性赋值只属于创建它的会话，
                # 不在本会话重取就 commit 会「只落事件、不落状态」。
                job = await db.get(Job, job.id, populate_existing=True)

            await persist_message(
                user_id=user_id,
                job_id=effective_job_id,
                role=MESSAGE_ROLE_USER,
                content=req.content,
            )

            preferences = await get_preferences(db, user_id)
            memories = await list_memories(db, user_id)
            context = await build_context(
                db,
                user_id=user_id,
                job_id=effective_job_id,
                current_message=req.content,
                job=job,
                preferences=preferences,
                memories=memories,
            )

            # trace 覆盖 ReAct + 生成两段：工具的 record_span("") 依赖 ContextVar
            # 归属，若等到生成前才 start_trace，工具 span 全部无主（规划 §7.1）。
            trace_id = await start_trace(
                user_id, ENDPOINT_CONVERSATION, context_id=effective_job_id
            )

            # ReAct 轨迹实时推送：emit 写入无界队列，主生成器边消费边 yield。
            # 这样决策 LLM 的等待期间前端已有 reasoning / stage 反馈，不会白屏。
            queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

            async def emit(event: dict[str, Any]) -> None:
                await queue.put(event)

            async def drive():
                try:
                    with trace_context(trace_id):
                        return await run_react(
                            context=context, user=user, db=db, emit=emit
                        )
                finally:
                    await queue.put(None)

            driver = asyncio.create_task(drive())
            while True:
                event = await queue.get()
                if event is None:
                    break
                yield sse_frame(
                    event["type"],
                    {k: v for k, v in event.items() if k != "type"},
                )
            run = await driver
            # ReAct 期间工具可能改写了偏好或新增记忆（remember_memory /
            # update_preferences）：生成动作前重读一次，让本轮写入同轮生效。
            preferences = await get_preferences(db, user_id)
            memories = await list_memories(db, user_id)

            decision = run.decision
            if decision is None or decision.action == "final":
                reply = decision.reply if decision is not None else "本轮未完成，请重试。"
                message_id = await persist_message(
                    user_id=user_id,
                    job_id=effective_job_id,
                    role=MESSAGE_ROLE_ASSISTANT,
                    content=reply,
                    intent="final",
                    payload={"steps": run.steps, "action": "final"},
                )
                done_emitted = True
                yield sse_frame(
                    "done",
                    {
                        "message_id": message_id,
                        "content": reply,
                        "action": "final",
                        "job_id": effective_job_id,
                        "limit_reached": run.limit_reached,
                        "steps": run.steps,
                    },
                )
                await finish_trace(
                    trace_id, status="success", context_id=effective_job_id
                )
                return

            action = decision.generate or "cover_letter"
            # 场景取决策层结论，请求里的 scene 只是前端/旧客户端的兜底默认值。
            scene = decision.scene or req.scene
            cost = (
                settings.cover_letter_cost
                if action == "cover_letter"
                else settings.resume_match_cost
            )

            # 选简历（生成动作的参数解析）：用户指定 > 单次比较式 LLM > 默认兜底。
            selected = await select_resume(
                db,
                user_id=user_id,
                jd_text=job.jd_text,
                hint_resume_id=req.resume_id,
                preferences=preferences,
            )
            if not selected.get("resume_id"):
                await finish_trace(trace_id, status="error")
                yield sse_frame(
                    "error",
                    {
                        "code": "no_resume",
                        "message": selected.get("reason") or "没有可用简历",
                        "job_id": effective_job_id,
                    },
                )
                return
            yield sse_frame(
                "resume_selected",
                {
                    "resume_id": selected["resume_id"],
                    "title": selected["title"],
                    "reason": selected["reason"],
                    "selected_by": selected.get("selected_by", "auto"),
                },
            )
            await persist_message(
                user_id=user_id,
                job_id=effective_job_id,
                role=MESSAGE_ROLE_TOOL,
                content=f"已选《{selected['title']}》：{selected['reason']}",
                intent="resume_selected",
                payload=selected,
            )
            master = await db.get(MasterResume, selected["resume_id"])
            resume_text = (
                (master.markdown_content or master.raw_text or "")
                if master is not None
                else ""
            )

            # 计费：生成前原子预扣，工具与选简历均不扣。
            if not user.unlimited_credits:
                if not await consume_credits(user_id, cost):
                    await finish_trace(trace_id, status="error")
                    yield sse_frame(
                        "error",
                        {
                            "code": "insufficient_credits",
                            "message": f"积分不足，本次生成需要 {cost} 积分",
                            "job_id": effective_job_id,
                        },
                    )
                    return
                reserved = True

            payload: dict[str, Any] = {
                "action": action,
                "resume_id": selected["resume_id"],
                "scene": scene if action == "cover_letter" else None,
                "steps": run.steps,
                "cost": 0 if user.unlimited_credits else cost,
            }
            # 本会话上一版话术（仅话术生成用）：按 L2 的最近产出引用取现值，
            # 作为改写参考带入生成 prompt；不新建版本表，旧版在 cover_letters 里。
            previous_cover_text = ""
            last_artifact = context.get("last_artifact") or {}
            if action == "cover_letter" and last_artifact.get("type") == "cover_letter":
                previous_row = await db.get(
                    CoverLetter, str(last_artifact.get("id") or "")
                )
                if previous_row is not None and previous_row.user_id == user_id:
                    previous_cover_text = previous_row.content or ""
            generation_started = time.perf_counter()
            try:
                with trace_context(trace_id):
                    if action == "cover_letter":
                        yield sse_frame("stage", {"text": "正在生成求职话术…"})
                        async with track_llm(ENDPOINT_COVER_LETTER, user_id=user_id):
                            async for delta in run_cover_letter_stream(
                                jd_text=job.jd_text,
                                resume_text=resume_text,
                                scene=scene,
                                preferences=preferences,
                                memories=memories,
                                previous_content=previous_cover_text,
                            ):
                                buffer.append(delta)
                                yield sse_frame("message", {"delta": delta})
                        content = "".join(buffer).strip()
                        cover_id = await _persist_cover_letter(
                            db,
                            user_id=user_id,
                            job=job,
                            resume_text=resume_text,
                            scene=scene,
                            content=content,
                        )
                        payload["cover_letter_id"] = cover_id
                    else:
                        # 匹配产出结构化 JSON，不逐字流式；用 stage 进度事件等价反馈。
                        for text in ("正在解析 JD…", "正在分析匹配度…", "正在优化简历…"):
                            yield sse_frame("stage", {"text": text})
                        async with track_llm(ENDPOINT_MATCH, user_id=user_id):
                            keywords, resume_md, analysis = await run_match(
                                master_text=resume_text,
                                jd_text=job.jd_text,
                                guidance=render_memory_guidance(memories),
                            )
                        derived_id = await _persist_derived(
                            db,
                            user_id=user_id,
                            job=job,
                            keywords=keywords,
                            markdown_content=resume_md,
                            analysis=analysis,
                        )
                        # 对话内直接交付匹配结果：summary 作为简短回复，
                        # 完整匹配项/关键词/优化后简历随 done 帧下发，
                        # 前端不再需要跳去岗位卡才能看到内容。
                        summary = ""
                        if isinstance(analysis, dict):
                            summary = str(analysis.get("summary") or "").strip()
                        content = summary or "已生成定制简历。"
                        yield sse_frame("message", {"delta": content})
                        buffer.append(content)
                        payload.update(
                            {
                                "derived_resume_id": derived_id,
                                "keywords": keywords,
                                "match_analysis": analysis,
                                "resume_title": selected["title"],
                            }
                        )

                await record_span(
                    trace_id,
                    step_key=f"generate.{action}",
                    status="success",
                    latency_ms=round((time.perf_counter() - generation_started) * 1000),
                )
                message_id = await persist_message(
                    user_id=user_id,
                    job_id=effective_job_id,
                    role=MESSAGE_ROLE_ASSISTANT,
                    content="".join(buffer).strip() or content,
                    intent=action,
                    payload=payload,
                )
                # 先标完成再推 done：done 帧传输中断连不重复落 interrupted 片段。
                done_emitted = True
                done_payload: dict[str, Any] = {
                    "message_id": message_id,
                    "content": "".join(buffer).strip() or content,
                    "action": action,
                    "job_id": effective_job_id,
                    "cost": 0 if user.unlimited_credits else cost,
                    "remaining_credits": await _remaining_credits(db, user_id, user),
                    "steps": run.steps,
                    "limit_reached": run.limit_reached,
                    # 采纳闭环 P1-3：前端「存为我的简历」需要 derived id，
                    # 不再靠二次请求拉详情匹配。话术动作给 cover id。
                    "artifact_id": (
                        payload.get("derived_resume_id")
                        or payload.get("cover_letter_id")
                    ),
                }
                if action == "match":
                    # 匹配产物在会话内直接展示（分数/匹配项/优化理由/简历/改动），
                    # 与岗位卡侧 DerivedResume 同一份数据，不再要求用户跳页查看。
                    done_payload.update(
                        {
                            "match_analysis": analysis,
                            "keywords": keywords,
                            "markdown_content": resume_md,
                            "derived_resume_id": derived_id,
                            "resume_id": selected["resume_id"],
                            "resume_title": selected["title"],
                        }
                    )
                yield sse_frame("done", done_payload)
                await finish_trace(
                    trace_id, status="success", context_id=effective_job_id
                )
            except Exception as exc:  # noqa: BLE001 - 生成失败统一转 error 帧 + 退款
                if reserved:
                    await refund_credits(user_id, cost)
                    reserved = False
                await finish_trace(trace_id, status="error", error=exc)
                # 内部异常（厂商报错、堆栈片段、路径）只进服务端日志，不回传浏览器。
                logger.warning(
                    "对话生成失败 | action=%s error_type=%s error=%s",
                    action, type(exc).__name__, exc,
                )
                yield sse_frame(
                    "error",
                    {
                        "code": "generation_failed",
                        "message": "生成失败，请稍后重试（本次积分已退还）",
                        "job_id": effective_job_id,
                    },
                )
    except (asyncio.CancelledError, GeneratorExit):
        # 客户端断连：保留已生成片段，已扣积分不退还（规划 §4.1）。
        raise
    except Exception as exc:  # noqa: BLE001 - 编排层异常也必须以 error 帧收尾
        logger.exception("对话编排异常 | error_type=%s error=%s", type(exc).__name__, exc)
        yield sse_frame(
            "error",
            {"code": "internal_error", "message": "服务暂时不可用，请稍后重试"},
        )
    finally:
        if driver is not None and not driver.done():
            driver.cancel()
        partial = "".join(buffer).strip()
        if not done_emitted and partial:
            _spawn(
                persist_message(
                    user_id=user_id,
                    job_id=effective_job_id,
                    role=MESSAGE_ROLE_ASSISTANT,
                    content=partial,
                    intent="interrupted",
                    status=MESSAGE_STATUS_INTERRUPTED,
                )
            )
        elif not done_emitted and reserved:
            # 生成尚未产出任何内容就断连：没有可用产出，按失败退款。
            _spawn(refund_credits(user_id, cost))
