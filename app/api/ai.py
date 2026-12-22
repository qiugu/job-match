"""前端 AI 能力代理路由：润色 / 语法检查 / 简历导入 / 简历翻译。

前端不再持有 api_key，所有请求转发到这里，由后端使用环境变量中的
LLM_API_KEY 调用大模型。接口契约与前端 src/routes/api/*.ts 对齐。
"""
from __future__ import annotations

import json
import time
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_db
from app.core.logging import get_logger
from app.models.llm_usage import (
    ENDPOINT_AI_GRAMMAR,
    ENDPOINT_AI_POLISH,
    ENDPOINT_AI_RESUME_IMPORT,
    ENDPOINT_AI_TRANSLATE,
)
from app.models.user import User
from app.services import ai_proxy, ai_stats
from app.services.trace_observability import finish_trace, record_span, start_trace, trace_context
from app.services.usage import track_llm

router = APIRouter(prefix="/api/ai", tags=["ai"])

logger = get_logger("ai")


class PolishRequest(BaseModel):
    content: str
    customInstructions: Optional[str] = None


class GrammarRequest(BaseModel):
    content: str


class ResumeImportRequest(BaseModel):
    content: Optional[str] = None
    images: Optional[List[str]] = Field(default_factory=list)
    locale: str = "zh"


class TranslateRequest(BaseModel):
    """简历文本字段翻译请求。

    fields 为「字段路径 → 待译文本」映射（前端 lib/resumeTranslate.ts 提取），
    只含可翻译文本；id/模板/排版/日期等非文本配置从不上传。
    """

    targetLang: str = "en"
    fields: dict[str, str] = Field(default_factory=dict)


# 单次请求的字段文本总长度上限（防滥用；256KB 足够覆盖超长简历 + markdown 正文）
TRANSLATE_MAX_TOTAL_CHARS = 256 * 1024

# 通用 `except Exception` 兜底分支的固定文案：这类异常的文本可能含 SDK 报错、
# 文件路径、内网地址等内部细节，只写入日志（logger.exception），不下发前端。
# 服务层主动抛出的 RuntimeError / ValueError 是固定的用户文案，仍可原样回传。
INTERNAL_ERROR_MESSAGE = "AI 服务暂时不可用，请稍后重试"


@router.post("/polish")
async def polish(req: PolishRequest, user: User = Depends(get_current_user)):
    """流式润色，返回 text/event-stream 纯文本流。

    需要登录：每次调用都会消耗后端 LLM 额度。
    """
    if not req.content or not req.content.strip():
        return StreamingResponse(iter([b""]), media_type="text/plain")

    async def event_stream():
        trace_id = await start_trace(user.id, ENDPOINT_AI_POLISH)
        started = time.perf_counter()
        try:
            # 用量台账（Plan.md R1）：流式接口的 token 取决于厂商是否在流末回传 usage，
            # 缺失时 token 记 0，但调用次数与耗时仍会留痕（够 R2 按次限流用）。
            with trace_context(trace_id):
                async with track_llm(ENDPOINT_AI_POLISH, user_id=user.id):
                    async for chunk in ai_proxy.stream_polish(req.content, req.customInstructions):
                        yield chunk
            await record_span(
                trace_id,
                step_key="polish",
                status="success",
                latency_ms=round((time.perf_counter() - started) * 1000),
            )
            await finish_trace(trace_id, status="success")
        except RuntimeError as e:
            await finish_trace(trace_id, status="error", error=e)
            logger.warning("润色失败（可预期）: %s", e)
            yield f"[错误] {e}"
        except Exception as e:  # noqa: BLE001
            await finish_trace(trace_id, status="error", error=e)
            logger.exception("润色流式调用失败: %s", e)
            yield f"[错误] {INTERNAL_ERROR_MESSAGE}"

    return StreamingResponse(event_stream(), media_type="text/plain; charset=utf-8")


@router.post("/grammar")
async def grammar(req: GrammarRequest, user: User = Depends(get_current_user)):
    """语法/错别字检查，返回 { choices:[{ message:{ content } }] }，content 为 errors JSON。

    需要登录：每次调用都会消耗后端 LLM 额度。
    """
    if not req.content or not req.content.strip():
        return {"choices": [{"message": {"content": json.dumps({"errors": []}, ensure_ascii=False)}}]}
    trace_id = await start_trace(user.id, ENDPOINT_AI_GRAMMAR)
    started = time.perf_counter()
    try:
        with trace_context(trace_id):
            async with track_llm(ENDPOINT_AI_GRAMMAR, user_id=user.id):
                text = await ai_proxy.grammar_check(req.content)
        await record_span(
            trace_id,
            step_key="grammar",
            status="success",
            latency_ms=round((time.perf_counter() - started) * 1000),
        )
        await finish_trace(trace_id, status="success")
    except RuntimeError as e:
        await finish_trace(trace_id, status="error", error=e)
        logger.warning("语法检查失败（可预期）: %s", e)
        return {"error": {"message": str(e), "code": "ConfigError"}}
    except Exception as e:  # noqa: BLE001
        await finish_trace(trace_id, status="error", error=e)
        logger.exception("语法检查调用失败: %s", e)
        return {"error": {"message": INTERNAL_ERROR_MESSAGE}}
    return {"choices": [{"message": {"content": text}}]}


@router.post("/resume-import")
async def resume_import(
    req: ResumeImportRequest, user: User = Depends(get_current_user)
):
    """从文本/图片结构化解析简历，返回 { resume: {...} }。

    需要登录：每次调用都会消耗后端 LLM 额度。
    """
    if not req.content and not req.images:
        return {"error": "Missing resume content or images"}
    trace_id = await start_trace(user.id, ENDPOINT_AI_RESUME_IMPORT)
    started = time.perf_counter()
    try:
        with trace_context(trace_id):
            async with track_llm(ENDPOINT_AI_RESUME_IMPORT, user_id=user.id):
                parsed = await ai_proxy.resume_import(req.content, req.images, req.locale)
        await record_span(
            trace_id,
            step_key="resume_import",
            status="success",
            latency_ms=round((time.perf_counter() - started) * 1000),
        )
        await finish_trace(trace_id, status="success")
    except RuntimeError as e:
        await finish_trace(trace_id, status="error", error=e)
        logger.warning("简历导入失败（可预期）: %s", e)
        return {"error": str(e)}
    except Exception as e:  # noqa: BLE001
        await finish_trace(trace_id, status="error", error=e)
        logger.exception("简历导入调用失败: %s", e)
        return {"error": f"AI 解析失败：{INTERNAL_ERROR_MESSAGE}"}
    return {"resume": parsed}


@router.post("/translate")
async def translate(req: TranslateRequest, user: User = Depends(get_current_user)):
    """把简历文本字段映射翻译为目标语言，返回 { fields: {同 key: 译文} }。

    契约（PLAN_resume_translate.md）：LLM 只译值、原样回传 key；响应中缺失的
    key 由前端合并时回退原文（部分成功可用）。多余 key 在服务层已丢弃。

    需要登录：每次调用都会消耗后端 LLM 额度（只记用量台账，不扣积分）。
    """
    if not req.fields:
        return {"error": {"message": "fields 不能为空", "code": "BadRequest"}}
    # 值类型已由 Pydantic（dict[str, str]）在 422 层校验，这里只做长度防护
    total_chars = sum(len(v) for v in req.fields.values())
    if total_chars > TRANSLATE_MAX_TOTAL_CHARS:
        return {"error": {"message": "fields 总长度超限", "code": "BadRequest"}}
    # 统计在调用之后才知道，所以先备一个可变容器，由台账在 finally 统一落库
    stats: dict = {}
    # 统一执行链台账（PLAN_unified_observability）：翻译是一次单步 trace + 一个 span
    trace_id = await start_trace(user.id, ENDPOINT_AI_TRANSLATE)
    started = time.perf_counter()
    try:
        with trace_context(trace_id):
            async with track_llm(
                ENDPOINT_AI_TRANSLATE,
                user_id=user.id,
                prompt_version=ai_proxy.TRANSLATE_PROMPT_VERSION,
                detail_ref=stats,
            ):
                translated = await ai_proxy.translate_fields(req.fields, req.targetLang)
                stats.update(
                    ai_proxy.summarize_translation(req.fields, translated, req.targetLang)
                )
        await record_span(
            trace_id,
            step_key="translate",
            status="success",
            latency_ms=round((time.perf_counter() - started) * 1000),
        )
        await finish_trace(
            trace_id,
            status="success",
            prompt_version=ai_proxy.TRANSLATE_PROMPT_VERSION,
            detail=stats,
        )
    except ValueError as e:
        await finish_trace(trace_id, status="error", error=e)
        return {"error": {"message": str(e), "code": "BadRequest"}}
    except RuntimeError as e:
        await record_span(
            trace_id,
            step_key="translate",
            status="error",
            latency_ms=round((time.perf_counter() - started) * 1000),
            error_type=type(e).__name__,
        )
        await finish_trace(trace_id, status="error", error=e)
        logger.warning("简历翻译失败（可预期）: %s", e)
        return {"error": {"message": str(e), "code": "ConfigError"}}
    except Exception as e:  # noqa: BLE001
        await finish_trace(trace_id, status="error", error=e)
        logger.exception("简历翻译调用失败: %s", e)
        return {"error": {"message": INTERNAL_ERROR_MESSAGE}}
    return {"fields": translated}


# ---------- 观测：把翻译台账读回页面 ----------
#
# 台账写进了 llm_usage，但如果没人读，「哪个字段没译、哪类字段整组没译」依然要靠猜。
# 这两个端点只读不写，且只返回字段路径与计数（无简历正文）。


@router.get("/translate/observability", summary="翻译端点可观测性统计")
async def translate_observability(
    days: int = 30,
    tz_offset: int = 480,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """当前用户自己的翻译记录（KPI / 按日趋势 / 未变化分组 / 最近调用）。"""
    return await ai_stats.compute_translation_observability(
        db, days=days, tz_offset=tz_offset, user_id=user.id
    )


@router.get("/translate/observability/calls/{call_id}", summary="单次翻译调用详情")
async def translate_call_detail(
    call_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """单次明细；他人记录与学生无关的统一返回 404（不泄露存在性）。"""
    result = await ai_stats.get_translation_call_detail(db, call_id, user_id=user.id)
    if result is None:
        raise HTTPException(status_code=404, detail="翻译记录不存在")
    return result
