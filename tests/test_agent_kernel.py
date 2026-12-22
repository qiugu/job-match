"""2.0 Agent 内核单测：上下文装配、偏好注入、选简历、工具白名单、状态机、步数上限。

全部 mock LLM 与观测旁路，不触发真实网络请求、不写真实库。
"""

import json
from contextlib import asynccontextmanager

import pytest
from sqlalchemy import func, select

from app.core.timeutils import utcnow
from app.models.conversation_message import (
    MESSAGE_ROLE_SYSTEM,
    MESSAGE_ROLE_USER,
    ConversationMessage,
)
from app.models.job import JOB_STATUS_RESUME_READY, Job
from app.models.job_event import JobStatusEvent
from app.models.master_resume import MasterResume
from app.models.user import User
from app.services.agent import build_cover_letter_prompt
from app.services.context import build_context
from app.services.preferences import render_preference_guidance
from app.services.react import MAX_STEPS, AgentDecision, run_react
from app.services.tools import TOOL_REGISTRY, execute_tool, tool_schemas


async def _make_user(session, uid="u-kernel"):
    user = User(id=uid, username=uid, nickname=uid, password_hash="x", credits=50)
    session.add(user)
    await session.commit()
    return user


async def _make_job(session, user_id, jd="前端工程师 / Vue / TypeScript"):
    job = Job(
        id="job-kernel", user_id=user_id, jd_text=jd * 20,
        title="前端工程师", status="greeting_sent",
    )
    session.add(job)
    await session.commit()
    return job


@asynccontextmanager
async def _noop_track(*args, **kwargs):
    yield


@pytest.mark.asyncio
async def test_build_context_trims_payload_system_and_window(session):
    user = await _make_user(session)
    job = await _make_job(session, user.id)
    for i in range(8):
        session.add(
            ConversationMessage(
                id=f"m{i:02d}", user_id=user.id, job_id=job.id,
                role=MESSAGE_ROLE_SYSTEM if i == 0 else MESSAGE_ROLE_USER,
                content=f"第 {i} 轮",
                payload=json.dumps({"huge": "x" * 5000}) if i > 0 else None,
                created_at=utcnow(),
            )
        )
    await session.commit()

    ctx = await build_context(
        session, user_id=user.id, job_id=job.id, current_message="写话术"
    )
    assert len(ctx["history"]) == 6
    assert all(m["role"] != MESSAGE_ROLE_SYSTEM for m in ctx["history"])
    assert all("payload" not in m for m in ctx["history"])
    assert all("huge" not in m["content"] for m in ctx["history"])
    # system 消息（第 0 轮）被剔除，窗口保留第 2~7 轮
    assert ctx["history"][0]["content"] == "第 2 轮"
    assert len(ctx["job"]["jd_summary"]) <= 151  # 150 字 + 省略号
    assert "Vue" in ctx["job"]["jd_summary"]
    assert ctx["current"] == {"message": "写话术"}
    assert ctx["user"]["tone"] == "formal"


def test_render_preference_guidance_is_deterministic():
    assert render_preference_guidance(None) == ""
    assert "长度" not in render_preference_guidance({"tone": "formal"})
    text = render_preference_guidance(
        {"tone": "concise", "salutation": "李老师", "max_length": 120}
    )
    assert "极简" in text and "李老师" in text and "120" in text


def test_cover_letter_prompt_includes_previous_version_when_present():
    base = build_cover_letter_prompt(
        jd_text="前端", resume_text="简历", scene="greeting"
    )
    assert "上一版话术" not in base

    prev = "上一版内容" * 300  # 超过 800 字上限
    prompt = build_cover_letter_prompt(
        jd_text="前端",
        resume_text="简历",
        scene="followup",
        preferences={"tone": "concise"},
        previous_content=prev,
    )
    assert "上一版话术" in prompt
    assert "不要照抄" in prompt
    assert prev[:800] in prompt
    assert prev[:801] not in prompt
    # 偏好约束仍然生效
    assert "极简" in prompt


@pytest.mark.asyncio
async def test_select_resume_hint_skips_llm_and_single_call(session, monkeypatch):
    import app.services.resume_select as rs

    user = await _make_user(session)
    for rid, title in (("r1", "前端简历"), ("r2", "后端简历")):
        session.add(
            MasterResume(id=rid, user_id=user.id, title=title, raw_text="Vue / TS")
        )
    await session.commit()

    # 用户纠正路径：0 次 LLM 调用
    class _Boom:
        async def ainvoke(self, prompt):
            raise AssertionError("hint 命中时不应调用 LLM")

    monkeypatch.setattr(rs, "model", _Boom())
    monkeypatch.setattr(rs, "is_configured", lambda: True)
    monkeypatch.setattr(rs, "track_llm", _noop_track)
    hinted = await rs.select_resume(
        session, user_id=user.id, jd_text="前端", hint_resume_id="r2"
    )
    assert hinted["resume_id"] == "r2" and hinted["selected_by"] == "user"

    # 正常路径：恰好一次比较式调用（与简历数无关）
    calls = []

    class _FakeModel:
        async def ainvoke(self, prompt):
            calls.append(prompt)
            return type("Resp", (), {"content": '{"resume_id":"r1","reason":"技能匹配"}'})()

    monkeypatch.setattr(rs, "model", _FakeModel())
    chosen = await rs.select_resume(session, user_id=user.id, jd_text="Vue 前端")
    assert len(calls) == 1
    assert chosen["resume_id"] == "r1" and chosen["fallback"] is False
    assert "r2" in calls[0]  # 全部候选一次输入


@pytest.mark.asyncio
async def test_select_resume_falls_back_on_llm_error(session, monkeypatch):
    import app.services.resume_select as rs

    user = await _make_user(session)
    session.add(MasterResume(id="r1", user_id=user.id, title="前端简历", raw_text="Vue"))
    await session.commit()

    class _Broken:
        async def ainvoke(self, prompt):
            raise RuntimeError("provider down")

    monkeypatch.setattr(rs, "model", _Broken())
    monkeypatch.setattr(rs, "is_configured", lambda: True)
    monkeypatch.setattr(rs, "track_llm", _noop_track)
    result = await rs.select_resume(
        session, user_id=user.id, jd_text="前端",
        preferences={"default_resume_id": "r1"},
    )
    assert result["fallback"] is True and result["resume_id"] == "r1"


def test_tool_registry_is_closed_and_has_function_calling_schemas():
    assert len(TOOL_REGISTRY) == 9
    assert "remember_memory" in TOOL_REGISTRY
    schemas = tool_schemas()
    assert len(schemas) == 9
    assert all("parameters" in s and s["name"] for s in schemas)


@pytest.mark.asyncio
async def test_execute_tool_rejects_unknown_and_bad_args(session):
    user = await _make_user(session)
    out = await execute_tool("rm_rf", {}, db=session, user=user)
    assert out["ok"] is False and out["error"] == "tool_not_allowed"

    out = await execute_tool("get_job", {"unexpected": 1}, db=session, user=user)
    assert out["ok"] is False and out["error"] == "invalid_args"

    out = await execute_tool("mark_job", {"job_id": "x", "outcome": "bogus"}, db=session, user=user)
    assert out["ok"] is False and out["error"] == "invalid_args"


@pytest.mark.asyncio
async def test_mark_job_goes_through_transition(session):
    """状态变更必须经 transition()：状态 + 事件台账同事务落地。"""
    user = await _make_user(session)
    job = await _make_job(session, user.id)
    job.status = JOB_STATUS_RESUME_READY
    await session.commit()

    out = await execute_tool(
        "mark_job", {"job_id": job.id, "outcome": "applied"}, db=session, user=user
    )
    assert out["ok"] is True, out
    assert out["result"]["status"] == "applied"
    count = (
        await session.execute(
            select(func.count())
            .select_from(JobStatusEvent)
            .where(JobStatusEvent.job_id == job.id)
        )
    ).scalar_one()
    assert count == 1  # 幂等由 transition 同态返回 False 保证


@pytest.mark.asyncio
async def test_react_stops_at_max_steps(session, monkeypatch):
    import app.services.react as react_module

    user = await _make_user(session)

    async def always_tool(context, observations, *, user_id=""):
        return AgentDecision(
            action="tool", reasoning="继续查", tool="get_quota", args={}
        )

    async def fake_execute(name, args, *, db, user):
        return {"ok": True, "result": {"credits": 50}}

    monkeypatch.setattr(react_module, "decide_next_step", always_tool)
    monkeypatch.setattr(react_module, "execute_tool", fake_execute)
    run = await run_react(context={"current": {"message": "查"}}, user=user, db=session)
    assert run.steps == MAX_STEPS == 5
    assert run.limit_reached is True
    assert run.decision is not None and run.decision.action == "final"
    assert len([e for e in run.events if e["type"] == "tool_call"]) == 5


def test_heuristic_decision_picks_scene():
    """决策层按用户措辞产出 scene，不再由请求方写死 greeting。"""
    from app.services.react import heuristic_decision

    def decide(text):
        return heuristic_decision({"current": {"message": text}, "job": {"id": "j1"}})

    assert decide("帮我写打招呼话术").scene == "greeting"
    assert decide("帮我写一段跟进话术，催一下 HR").scene == "followup"
    assert decide("写一段面试回复话术").scene == "interview"

    # 英文界面的建议短语在 LLM 降级路径也须命中同一意图，避免点了只回引导语。
    assert decide("Write a greeting note for me").scene == "greeting"
    assert decide("Write a follow-up note").scene == "followup"
    assert decide("Write a cover letter for the interview").scene == "interview"
    assert decide("Tailor my resume to this job").generate == "match"
    assert decide("List my resumes").tool == "list_resumes"


def test_heuristic_mark_job_requires_explicit_confirmation():
    """降级路径只有显式确认措辞才触发 applied；过去时陈述不得静默改状态。"""
    from app.services.react import heuristic_decision

    def decide(text):
        return heuristic_decision({"current": {"message": text}, "job": {"id": "j1"}})

    # 确认带按钮填入的话术（zh / en）必须仍能命中：
    assert decide("我已经投递了这个岗位，记一笔").tool == "mark_job"
    assert (
        decide("I have applied to this job, mark it as applied").tool == "mark_job"
    )
    assert decide("我已经投递了这个岗位，记一笔").args["outcome"] == "applied"

    # 过去时陈述/回忆不再静默推进 applied（此前「投了」子串会误命中）：
    assert decide("我之前投了这家公司，没下文了").tool != "mark_job"
    assert decide("还没投，先帮我优化简历").tool != "mark_job"
    assert decide("我记得已经投递过一次了").tool != "mark_job"


def test_resume_select_fallback_handles_empty_candidates():
    """空候选时 _fallback 不得因 next(..., candidates[0]) 抛 IndexError。"""
    from app.services.resume_select import _fallback

    out = _fallback([], None, "无候选")
    assert out["resume_id"] is None and out["selected_by"] == "none"
