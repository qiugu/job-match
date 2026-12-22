"""2.0 会话列表端点与跨会话状态推进回归测试。

覆盖：
- P0-1：生成产物落库后 jobs.status 已推进，且事件末条与状态一致；
- 列表只返回有消息的 job、按 last_message_at 倒序、游标翻页不重不漏；
- 坏游标安全退化为从头开始；跨用户隔离；
- /resumes/select 的每用户小时级限流；时间戳带 UTC 时区后缀。
LLM / 观测 / 积分全部 mock，不发真实网络请求。
"""
import json
from urllib.parse import quote

import pytest
from sqlalchemy import select

from conftest import auth_headers
from app.models.conversation_message import ConversationMessage
from app.models.job import JOB_STATUS_DEFAULT, JOB_STATUS_RESUME_READY, Job
from app.models.job_event import JobStatusEvent
from app.models.master_resume import MasterResume
from app.models.user import User
from app.schemas.conversation import ConversationMessageIn
from app.services.conversation import conversation_event_stream
from tests.test_conversation_stream import (
    _noop_finish_trace,
    _noop_record_span,
    _noop_start_trace,
    _noop_trace_context,
    _noop_track,
    _setup,
    parse_frames,
)


def _patch_match(monkeypatch, action="match"):
    import app.services.conversation as conv

    async def fake_react(*, context, user, db, emit=None, max_steps=5):
        if emit is not None:
            await emit({"type": "reasoning", "text": "需要匹配"})
            await emit({"type": "tool_call", "tool": "get_job", "args": {}})
            await emit({"type": "tool_result", "tool": "get_job", "result": {"ok": True}})
        from app.services.react import AgentDecision, ReactRun

        return ReactRun(
            events=[], decision=AgentDecision(action="generate", generate=action), steps=2
        )

    async def fake_select(db, *, user_id, jd_text, hint_resume_id=None, preferences=None):
        return {
            "resume_id": "r-stream", "title": "前端简历", "reason": "技能匹配",
            "fallback": False, "selected_by": "auto",
        }

    async def fake_consume(user_id, cost):
        return True

    async def fake_refund(user_id, cost):
        return None

    async def fake_match(master_text, jd_text, **kwargs):
        return (["Vue"], "# 优化简历", {"score": 80})

    monkeypatch.setattr(conv, "run_react", fake_react)
    monkeypatch.setattr(conv, "select_resume", fake_select)
    monkeypatch.setattr(conv, "consume_credits", fake_consume)
    monkeypatch.setattr(conv, "refund_credits", fake_refund)
    monkeypatch.setattr(conv, "run_match", fake_match)
    monkeypatch.setattr(conv, "track_llm", _noop_track)
    monkeypatch.setattr(conv, "trace_context", _noop_trace_context)
    monkeypatch.setattr(conv, "start_trace", _noop_start_trace)
    monkeypatch.setattr(conv, "finish_trace", _noop_finish_trace)
    monkeypatch.setattr(conv, "record_span", _noop_record_span)


@pytest.mark.asyncio
async def test_status_persists_and_event_matches_after_generation(session, monkeypatch):
    """P0-1：跨会话对象归属修复后，状态落库与事件末条恒一致。"""
    user, job, _ = await _setup(session)
    _patch_match(monkeypatch)
    req = ConversationMessageIn(content="帮我匹配简历")

    chunks = [c async for c in conversation_event_stream(user=user, job=job, req=req)]
    events = parse_frames("".join(chunks))
    assert events[-1][0] == "done"
    assert events[-1][1]["steps"] == 2
    # 采纳闭环：done 帧必须带产物 id，前端才能「存为我的简历」
    assert events[-1][1]["artifact_id"]

    # 用 populate_existing 强制穿透 identity map，模拟另一个请求读回落库值
    fresh = (
        await session.execute(
            select(Job).where(Job.id == job.id).execution_options(populate_existing=True)
        )
    ).scalars().one()
    assert fresh.status == JOB_STATUS_RESUME_READY

    evs = (
        await session.execute(
            select(JobStatusEvent)
            .where(JobStatusEvent.job_id == job.id)
            .order_by(JobStatusEvent.occurred_at.asc())
        )
    ).scalars().all()
    assert evs, "状态事件表为空"
    assert evs[-1].to_status == fresh.status


@pytest.mark.asyncio
async def test_list_only_conversations_with_messages_and_pagination(client, session):
    """列表只含有消息的 job，按 last_message_at 倒序，游标翻页不重不漏。"""
    from datetime import timedelta

    from app.core.timeutils import utcnow

    user = User(id="u-list", username="list-user", password_hash="x", credits=50)
    session.add(user)
    await session.commit()
    h = auth_headers(_token_for(user))

    jobs = []
    for i in range(3):
        j = Job(
            id=f"job-list-{i}", user_id=user.id, jd_text=f"JD {i}",
            title=f"岗位{i}", company=f"公司{i}", status=JOB_STATUS_DEFAULT,
        )
        jobs.append(j)
    session.add_all(jobs)
    await session.commit()

    # 只有 job-0 / job-1 有消息；job-2 是「看板有岗、列表无会话」的典型
    for i, content in ((0, "第一条"), (0, "第二条"), (1, "另一条")):
        session.add(
            ConversationMessage(
                id=f"msg-list-{i}-{content}", user_id=user.id,
                job_id=f"job-list-{i}", role="user", content=content,
                created_at=utcnow() - timedelta(minutes=10 - i),
            )
        )
    await session.commit()

    r = await client.get("/api/conversations", headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    ids = [x["job_id"] for x in body["items"]]
    assert "job-list-2" not in ids
    assert set(ids) == {"job-list-0", "job-list-1"}
    # last_message_at 倒序：job-1 的消息更新（10-1=9 分钟前 vs 10-0=10 分钟前）
    assert ids == ["job-list-1", "job-list-0"], ids
    assert body["items"][0]["msg_count"] == 1
    assert body["items"][1]["msg_count"] == 2
    assert body["items"][1]["last_preview"] == "第二条"
    assert body["items"][1]["step_count"] == 0
    # P2：时间戳必须带 UTC 时区后缀，否则前端按本地时区解析偏差 8 小时
    assert body["items"][0]["last_message_at"].endswith("+00:00")


@pytest.mark.asyncio
async def test_list_cursor_no_overlap_and_bad_cursor_falls_back(client, session):
    from datetime import timedelta

    from app.core.timeutils import utcnow

    user = User(id="u-cursor", username="cursor-user", password_hash="x", credits=50)
    session.add(user)
    await session.commit()
    h = auth_headers(_token_for(user))

    for i in range(3):
        session.add(
            Job(id=f"jc-{i}", user_id=user.id, jd_text=f"JD{i}", title=f"岗位{i}",
                status=JOB_STATUS_DEFAULT)
        )
        session.add(
            ConversationMessage(
                id=f"m-{i}", user_id=user.id, job_id=f"jc-{i}", role="user",
                content=f"内容{i}", created_at=utcnow() - timedelta(minutes=10 - i),
            )
        )
    await session.commit()

    seen = []
    cursor = None
    for _ in range(5):
        url = "/api/conversations?limit=1"
        if cursor:
            # 与前端一致：游标发送前统一 URL 编码（isoformat 的 +00:00 中的
            # 裸 + 在 query 里会被解析成空格）
            url += "&cursor=" + quote(cursor, safe="")
        r = await client.get(url, headers=h)
        assert r.status_code == 200, r.text
        body = r.json()
        seen.extend(x["job_id"] for x in body["items"])
        cursor = body["next_cursor"]
        if not cursor:
            break
    assert seen == ["jc-2", "jc-1", "jc-0"], seen

    r = await client.get("/api/conversations?cursor=garbage", headers=h)
    assert r.status_code == 200, r.text
    assert len(r.json()["items"]) == 3


@pytest.mark.asyncio
async def test_list_cross_user_isolation(client, session):
    from app.core.timeutils import utcnow

    me = User(id="u-me", username="me-user", password_hash="x", credits=50)
    other = User(id="u-other", username="other-user", password_hash="x", credits=50)
    session.add_all([me, other])
    session.add(Job(id="j-me", user_id=me.id, jd_text="JD", title="我的", status=JOB_STATUS_DEFAULT))
    session.add(Job(id="j-other", user_id=other.id, jd_text="JD", title="他人", status=JOB_STATUS_DEFAULT))
    session.add(ConversationMessage(id="m-me", user_id=me.id, job_id="j-me", role="user", content="我的消息", created_at=utcnow()))
    session.add(ConversationMessage(id="m-other", user_id=other.id, job_id="j-other", role="user", content="他人消息", created_at=utcnow()))
    await session.commit()

    r = await client.get("/api/conversations", headers=auth_headers(_token_for(me)))
    assert r.status_code == 200, r.text
    assert [x["job_id"] for x in r.json()["items"]] == ["j-me"]


@pytest.mark.asyncio
async def test_list_search_q_matches_title_company_message(client, session):
    """q 在 SQL 侧全量搜索：岗位名 / 公司 / 消息内容，大小写不敏感、跨用户隔离、通配符转义。"""
    from datetime import timedelta

    from app.core.timeutils import utcnow

    me = User(id="u-s-me", username="search-me", password_hash="x", credits=50)
    other = User(id="u-s-other", username="search-other", password_hash="x", credits=50)
    session.add_all([me, other])
    await session.commit()
    h_me = auth_headers(_token_for(me))

    session.add_all([
        Job(id="s-title", user_id=me.id, jd_text="JD-title", title="高级 React 工程师", company="甲", status=JOB_STATUS_DEFAULT),
        Job(id="s-company", user_id=me.id, jd_text="JD-company", title="产品经理", company="React Lab", status=JOB_STATUS_DEFAULT),
        Job(id="s-msg", user_id=me.id, jd_text="JD-msg", title="后端工程师", company="乙", status=JOB_STATUS_DEFAULT),
        Job(id="s-none", user_id=me.id, jd_text="JD-none", title="设计师", company="丙", status=JOB_STATUS_DEFAULT),
        Job(id="s-other", user_id=other.id, jd_text="JD-other", title="React 工程师", company="他人公司", status=JOB_STATUS_DEFAULT),
    ])
    for i, (jid, content) in enumerate([
        ("s-title", "普通消息"),
        ("s-company", "普通消息"),
        ("s-msg", "请用 react hooks 重写"),
        ("s-none", "与关键词无关"),
        ("s-other", "react 内容"),
    ]):
        session.add(
            ConversationMessage(
                id=f"ms-{i}", user_id=me.id if jid != "s-other" else other.id,
                job_id=jid, role="user", content=content,
                created_at=utcnow() - timedelta(minutes=10 - i),
            )
        )
    await session.commit()

    r = await client.get("/api/conversations?q=REACT", headers=h_me)
    assert r.status_code == 200, r.text
    ids = [x["job_id"] for x in r.json()["items"]]
    # 标题 / 公司 / 消息内容命中，大小写不敏感；不匹配与跨用户的都被排除
    assert set(ids) == {"s-title", "s-company", "s-msg"}, ids

    # 中文关键词与通配符转义：% 不应变成「匹配所有」
    r = await client.get("/api/conversations?q=%E4%BA%A7%E5%93%81", headers=h_me)  # 产品
    assert [x["job_id"] for x in r.json()["items"]] == ["s-company"]
    r = await client.get("/api/conversations?q=%25", headers=h_me)
    assert r.status_code == 200 and r.json()["items"] == []

    # 搜索 + 游标翻页：先过滤再翻页（游标经 URL 编码，与前端 encodeURIComponent 一致）
    r = await client.get("/api/conversations?q=react&limit=1", headers=h_me)
    body = r.json()
    assert len(body["items"]) == 1 and body["next_cursor"]
    r2 = await client.get(
        "/api/conversations?q=react&limit=1&cursor="
        + quote(body["next_cursor"], safe=""),
        headers=h_me,
    )
    assert len(r2.json()["items"]) == 1
    assert r2.json()["items"][0]["job_id"] != body["items"][0]["job_id"]


@pytest.mark.asyncio
async def test_resume_select_endpoint_rate_limited(client, session):
    """0 积分 LLM 端点 /resumes/select 有每用户小时级滑动窗口护栏。"""
    from app.api.conversations import resume_select_limiter

    user = User(id="u-select", username="select-user", password_hash="x", credits=50)
    session.add(user)
    await session.commit()
    h = auth_headers(_token_for(user))
    payload = {"jd_text": "React 前端岗位，负责组件库建设"}

    resume_select_limiter.reset()
    try:
        for _ in range(resume_select_limiter.max_hits):
            r = await client.post(
                "/api/conversations/resumes/select", json=payload, headers=h
            )
            # LLM 未配置时走兜底路径，仍是 200；此处只验证不提前被限流
            assert r.status_code == 200, r.text
        r = await client.post(
            "/api/conversations/resumes/select", json=payload, headers=h
        )
        assert r.status_code == 429, r.text
        assert "Retry-After" in (r.headers or {})
    finally:
        # 进程内限流器跨用例共享，务必复位避免污染后续用例
        resume_select_limiter.reset()


def _token_for(user):
    """签发一个测试 JWT，避免依赖注册码。"""
    from app.core.security import create_access_token

    token, _ = create_access_token(user.id, user.token_version)
    return token
