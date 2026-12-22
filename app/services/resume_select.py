"""自动选简历：生成动作的「参数解析」，单次比较式调用（非工具、非产出）。

MVP 复审（docs/v2/PLAN_conversation_memory.md §2B.5 / §3.4）要点：
- 一次 LLM 调用输入全部候选简历摘要，输出「选中简历 + 理由」，不做逐简历打分；
- 不扣积分（工具/参数解析 0 积分），但计入 llm_usage 观测成本；
- default_resume_id 作为异常 / 平分兜底；结果必须对用户可见、可纠正；
- 不建简历匹配分缓存表（JD 通常每次唯一，命中率天然低）。
"""
from __future__ import annotations

import asyncio
import json
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.llm import is_configured, model
from app.core.logging import get_logger
from app.models.llm_usage import ENDPOINT_CONVERSATION_RESUME_SELECT
from app.models.master_resume import MasterResume
from app.services.llm_text import extract_json_object, to_text
from app.services.usage import track_llm

logger = get_logger("resume_select")

RESUME_SUMMARY_CHARS = 150
DECISION_TIMEOUT_SECONDS = 60

RESUME_SELECT_PROMPT = """你是简历选择助手。根据岗位描述，从候选简历中选出最合适的一份。

只输出一个 JSON 对象，不要解释、不要 Markdown 代码块：
{{"resume_id": "候选简历的 id", "reason": "一句话说明为什么选它（30 字内）"}}

岗位描述（摘要）：
{jd_summary}

候选简历（id / 标题 / 摘要，每份摘要不超过 150 字）：
{resumes}

约束：resume_id 必须取自候选列表；无法判断时选第一份。"""


def _resume_text(row: MasterResume) -> str:
    """优先用 markdown 预览文本，回退 PDF 解析原文；不返回结构化 JSON 大字段。"""
    return row.markdown_content or row.raw_text or ""


def _shorten(text: str, limit: int) -> str:
    text = (text or "").strip()
    return text if len(text) <= limit else text[:limit] + "…"


async def list_resume_summaries(
    db: AsyncSession, user_id: str
) -> list[dict[str, str]]:
    """简历库精简视图（工具 list_resumes 与选简历共用，只查本用户）。"""
    rows = (
        await db.execute(
            select(MasterResume)
            .where(MasterResume.user_id == user_id)
            .order_by(MasterResume.created_at.asc(), MasterResume.id.asc())
        )
    ).scalars().all()
    return [
        {
            "id": row.id,
            "title": row.title,
            "summary": _shorten(_resume_text(row), RESUME_SUMMARY_CHARS),
        }
        for row in rows
    ]


def _fallback(
    candidates: list[dict[str, str]], default_resume_id: str | None, reason: str
) -> dict[str, Any]:
    """兜底顺序：用户默认简历 → 第一份。任何异常都不阻断主流程。"""
    if not candidates:
        # next(..., candidates[0]) 的 default 会立即求值：空列表会抛 IndexError。
        return {
            "resume_id": None,
            "title": "",
            "reason": "简历库为空，请先上传或创建一份简历",
            "fallback": True,
            "selected_by": "none",
        }
    chosen = next(
        (c for c in candidates if c["id"] == default_resume_id), candidates[0]
    )
    return {
        "resume_id": chosen["id"],
        "title": chosen["title"],
        "reason": reason,
        "fallback": True,
        "selected_by": "fallback",
    }


async def select_resume(
    db: AsyncSession,
    *,
    user_id: str,
    jd_text: str,
    hint_resume_id: str | None = None,
    preferences: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """返回 {resume_id, title, reason, fallback, selected_by}。

    hint_resume_id 是用户对上一轮推荐的纠正（「换成后端简历」），命中即直接采用，
    不再发起 LLM 调用——纠正路径必须是 0 成本、0 延迟的。
    """
    candidates = await list_resume_summaries(db, user_id)
    if not candidates:
        return {
            "resume_id": None,
            "title": "",
            "reason": "简历库为空，请先上传或创建一份简历",
            "fallback": True,
            "selected_by": "none",
        }

    if hint_resume_id:
        hit = next((c for c in candidates if c["id"] == hint_resume_id), None)
        if hit is not None:
            return {
                "resume_id": hit["id"],
                "title": hit["title"],
                "reason": "按你指定的简历执行",
                "fallback": False,
                "selected_by": "user",
            }

    default_id = (preferences or {}).get("default_resume_id")
    fallback = _fallback(candidates, default_id, "模型未给出可靠选择，已用默认简历兜底")
    if not is_configured():
        return fallback

    prompt = RESUME_SELECT_PROMPT.format(
        jd_summary=_shorten(jd_text, 600),
        resumes=json.dumps(candidates, ensure_ascii=False),
    )
    try:
        # 决策是短输出，单独设更短超时，避免异常厂商把整轮对话拖死。
        async with track_llm(ENDPOINT_CONVERSATION_RESUME_SELECT, user_id=user_id):
            async with asyncio.timeout(DECISION_TIMEOUT_SECONDS):
                response = await model.ainvoke(prompt)
        choice = extract_json_object(to_text(response.content))
        hit = next(
            (c for c in candidates if c["id"] == choice.get("resume_id")), None
        )
        if hit is None:
            return fallback
        return {
            "resume_id": hit["id"],
            "title": hit["title"],
            "reason": _shorten(str(choice.get("reason") or ""), 60),
            "fallback": False,
            "selected_by": "auto",
        }
    except Exception as exc:  # noqa: BLE001 - 选简历失败必须降级，不能阻断生成动作
        logger.warning("自动选简历失败，走兜底 | error_type=%s", type(exc).__name__)
        return fallback
