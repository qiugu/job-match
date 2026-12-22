"""2.0 SSE 编排单测：帧协议、积分口径、生成产物落库、断连片段兜底。

直接驱动 conversation_event_stream 生成器（可精确模拟断连），并用一个 HTTP
用例验证 media_type 与鉴权。LLM / 观测 / 积分全部 mock，不发真实请求。
"""

import asyncio
import json
from contextlib import asynccontextmanager, contextmanager

import pytest
from sqlalchemy import select

from conftest import auth_headers
from app.core.timeutils import utcnow
from app.models.conversation_message import (
    MESSAGE_STATUS_INTERRUPTED,
    ConversationMessage,
)
from app.models.cover_letter import CoverLetter
from app.models.derived_resume import DerivedResume
from app.models.job import JOB_STATUS_DEFAULT, Job
from app.models.master_resume import MasterResume
from app.models.registration_code import RegistrationCode
from app.models.user import User
from app.schemas.conversation import ConversationMessageIn
from app.services.conversation import conversation_event_stream, sse_frame
from app.services.react import AgentDecision, ReactRun


@asynccontextmanager
async def _noop_track(*args, **kwargs):
    yield


@contextmanager
def _noop_trace_context(*args, **kwargs):
    yield ""


async def _noop_start_trace(*args, **kwargs):
    return "trace-test"


async def _noop_finish_trace(*args, **kwargs):
    return None


async def _noop_record_span(*args, **kwargs):
    return "span-test"


def parse_frames(text):
    events = []
    for block in text.strip().split("\n\n"):
        if not block.strip():
            continue
        name, data = "message", None
        for line in block.split("\n"):
            if line.startswith("event: "):
                name = line[7:]
            elif line.startswith("data: "):
                data = json.loads(line[6:])
        events.append((name, data))
    return events


async def _setup(session):
    user = User(
        id="u-stream", username="stream-user", nickname="stream-user",
        password_hash="x", credits=50,
    )
    job = Job(
        id="job-stream", user_id=user.id, jd_text="前端工程师 / Vue / TypeScript",
        title="前端工程师", status=JOB_STATUS_DEFAULT,
    )
    resume = MasterResume(
        id="r-stream", user_id=user.id, title="前端简历",
        raw_text="Vue / TypeScript", markdown_content="# 前端简历",
    )
    session.add_all([user, job, resume])
    await session.commit()
    return user, job, resume


def _patch_common(monkeypatch, action="cover_letter", stream_fn=None):
    import app.services.conversation as conv

    credit_calls: list[tuple[str, int]] = []

    async def fake_react(*, context, user, db, emit=None, max_steps=5):
        if emit is not None:
            await emit({"type": "reasoning", "text": "需要生成"})
        return ReactRun(
            events=[{"type": "reasoning", "text": "需要生成"}],
            decision=AgentDecision(action="generate", generate=action),
            steps=1,
        )

    async def fake_select(db, *, user_id, jd_text, hint_resume_id=None, preferences=None):
        return {
            "resume_id": "r-stream", "title": "前端简历", "reason": "技能匹配",
            "fallback": False, "selected_by": "auto",
        }

    async def fake_consume(user_id, cost):
        credit_calls.append((user_id, cost))
        return True

    async def fake_refund(user_id, cost):
        credit_calls.append((user_id, -cost))

    async def default_stream(**kwargs):
        yield "您好，"
        yield "我对这个岗位很感兴趣。"

    monkeypatch.setattr(conv, "run_react", fake_react)
    monkeypatch.setattr(conv, "select_resume", fake_select)
    monkeypatch.setattr(conv, "run_cover_letter_stream", stream_fn or default_stream)
    monkeypatch.setattr(conv, "consume_credits", fake_consume)
    monkeypatch.setattr(conv, "refund_credits", fake_refund)
    monkeypatch.setattr(conv, "track_llm", _noop_track)
    monkeypatch.setattr(conv, "trace_context", _noop_trace_context)
    monkeypatch.setattr(conv, "start_trace", _noop_start_trace)
    monkeypatch.setattr(conv, "finish_trace", _noop_finish_trace)
    monkeypatch.setattr(conv, "record_span", _noop_record_span)
    return credit_calls


def test_sse_frame_is_single_line_json():
    frame = sse_frame("message", {"delta": "第一行\n第二行"})
    assert frame.startswith("event: message\ndata: ")
    assert frame.endswith("\n\n")
    assert "\\n" in frame  # 换行被 JSON 转义，不破坏 SSE 分帧


@pytest.mark.asyncio
async def test_cover_letter_stream_frames_and_persistence(session, monkeypatch):
    user, job, _ = await _setup(session)
    credit_calls = _patch_common(monkeypatch, "cover_letter")
    req = ConversationMessageIn(content="帮我写打招呼话术", scene="greeting")

    chunks = [
        chunk
        async for chunk in conversation_event_stream(user=user, job=job, req=req)
    ]
    events = parse_frames("".join(chunks))
    names = [name for name, _ in events]

    assert "reasoning" in names
    assert "resume_selected" in names
    assert names.count("message") == 2
    assert names[-1] == "done"
    done = events[-1][1]
    assert done["content"] == "您好，我对这个岗位很感兴趣。"
    assert done["action"] == "cover_letter" and done["cost"] == 1
    assert done["job_id"] == job.id
    assert credit_calls == [(user.id, 1)]  # 工具 / 选简历 0 积分

    cover = (await session.execute(select(CoverLetter))).scalars().all()
    assert len(cover) == 1 and cover[0].content == done["content"]
    messages = (await session.execute(select(ConversationMessage))).scalars().all()
    roles = sorted(m.role for m in messages)
    assert roles == ["assistant", "tool", "user"]


@pytest.mark.asyncio
async def test_match_action_charges_five_and_persists_derived(session, monkeypatch):
    user, job, _ = await _setup(session)
    credit_calls = _patch_common(monkeypatch, "match")
    import app.services.conversation as conv

    async def fake_match(master_text, jd_text, **kwargs):
        return (["Vue", "TypeScript"], "# 优化后的简历", {"score": 82})

    monkeypatch.setattr(conv, "run_match", fake_match)
    req = ConversationMessageIn(content="帮我按这个岗位匹配简历")

    chunks = [
        chunk
        async for chunk in conversation_event_stream(user=user, job=job, req=req)
    ]
    events = parse_frames("".join(chunks))
    stages = [data["text"] for name, data in events if name == "stage"]
    assert len(stages) == 3  # 匹配不逐字流式，靠进度事件反馈
    assert credit_calls == [(user.id, 5)]
    derived = (await session.execute(select(DerivedResume))).scalars().all()
    assert len(derived) == 1 and derived[0].markdown_content == "# 优化后的简历"
    done = next(data for name, data in events if name == "done")
    # 对话内直接交付匹配结果：完整结构化数据随 done 帧返回，不再只给一句提示。
    assert done["match_analysis"] == {"score": 82}
    assert done["keywords"] == ["Vue", "TypeScript"]
    assert done["markdown_content"] == "# 优化后的简历"
    assert done["derived_resume_id"] == derived[0].id
    assert done["resume_id"] == "r-stream"
    assert done["resume_title"] == "前端简历"


@pytest.mark.asyncio
async def test_generation_failure_refunds_and_emits_error(session, monkeypatch):
    user, job, _ = await _setup(session)

    async def broken_stream(**kwargs):
        raise RuntimeError("provider down")
        yield ""  # pragma: no cover - 保持生成器语义

    credit_calls = _patch_common(monkeypatch, "cover_letter", broken_stream)
    req = ConversationMessageIn(content="写话术")
    chunks = [
        chunk
        async for chunk in conversation_event_stream(user=user, job=job, req=req)
    ]
    events = parse_frames("".join(chunks))
    assert events[-1][0] == "error"
    assert events[-1][1]["code"] == "generation_failed"
    # 内部异常明文只能进服务端日志，不得回传浏览器
    assert "provider down" not in "".join(chunks)
    assert credit_calls == [(user.id, 1), (user.id, -1)]  # 失败归还


@pytest.mark.asyncio
async def test_disconnect_persists_interrupted_fragment(session, monkeypatch):
    user, job, _ = await _setup(session)
    gate = asyncio.Event()

    async def slow_stream(**kwargs):
        yield "您好，"
        await gate.wait()  # 模拟客户端断连前的长等待

    _patch_common(monkeypatch, "cover_letter", slow_stream)
    req = ConversationMessageIn(content="写话术")
    gen = conversation_event_stream(user=user, job=job, req=req)

    async for chunk in gen:
        if "event: message" in chunk:
            break  # 收到第一个 delta 就断开
    await gen.aclose()
    await asyncio.sleep(0.05)  # 让 fire-and-forget 落库任务完成

    rows = (
        await session.execute(
            select(ConversationMessage).where(
                ConversationMessage.status == MESSAGE_STATUS_INTERRUPTED
            )
        )
    ).scalars().all()
    assert len(rows) == 1
    assert rows[0].content == "您好，"
    assert rows[0].intent == "interrupted"


@pytest.mark.asyncio
async def test_http_endpoint_streams_and_requires_auth(client, session, monkeypatch):
    from datetime import timedelta

    session.add(
        RegistrationCode(
            code="STREAM1", grant_credits=50, expires_at=utcnow() + timedelta(days=1)
        )
    )
    await session.commit()
    r = await client.post(
        "/api/auth/register",
        json={"username": "stream-http", "password": "Pass#1234", "code": "STREAM1"},
    )
    assert r.status_code == 200, r.text
    h = auth_headers(r.json()["token"])
    user = (
        await session.execute(select(User).where(User.username == "stream-http"))
    ).scalars().first()
    session.add(
        Job(
            id="job-http", user_id=user.id, jd_text="Vue 前端",
            title="前端工程师", status=JOB_STATUS_DEFAULT,
        )
    )
    await session.commit()

    async def fake_gen(*, user, job, req):
        yield 'event: done\ndata: {"message_id":"m1"}\n\n'

    monkeypatch.setattr("app.api.conversations.conversation_event_stream", fake_gen)
    response = await client.post(
        "/api/conversations/job-http/message", headers=h, json={"content": "写话术"}
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/event-stream")
    assert "event: done" in response.text
    assert response.headers["cache-control"].startswith("no-cache")

    anonymous = await client.post(
        "/api/conversations/job-http/message", json={"content": "写话术"}
    )
    assert anonymous.status_code == 401


@pytest.mark.asyncio
async def test_decision_scene_is_forwarded_to_generator_and_asset(session, monkeypatch):
    """Reason 判出的 scene 必须同时作用于话术生成与 cover_letters 落库。"""
    import app.services.conversation as conv

    user, job, _ = await _setup(session)
    _patch_common(monkeypatch, "cover_letter")
    seen: dict[str, str] = {}

    async def scene_stream(**kwargs):
        seen["scene"] = kwargs["scene"]
        yield "您好。"

    async def scene_react(*, context, user, db, emit=None, max_steps=5):
        return ReactRun(
            decision=AgentDecision(
                action="generate", generate="cover_letter", scene="followup"
            ),
            steps=1,
        )

    monkeypatch.setattr(conv, "run_cover_letter_stream", scene_stream)
    monkeypatch.setattr(conv, "run_react", scene_react)
    req = ConversationMessageIn(content="跟进一下", scene="greeting")
    _ = [
        chunk
        async for chunk in conversation_event_stream(user=user, job=job, req=req)
    ]
    assert seen["scene"] == "followup"
    cover = (await session.execute(select(CoverLetter))).scalars().one()
    assert cover.scene == "followup"


@pytest.mark.asyncio
async def test_previous_cover_letter_is_passed_as_revision_reference(session, monkeypatch):
    """本会话上一版话术按 L2 最近产出引用取出，作为改写参考传给生成器。"""
    import app.services.conversation as conv

    user, job, _ = await _setup(session)
    session.add(
        CoverLetter(id="cl-prev", user_id=user.id, job_id=job.id, content="旧版话术")
    )
    session.add(
        ConversationMessage(
            id="m-prev-artifact",
            user_id=user.id,
            job_id=job.id,
            role="assistant",
            content="旧版话术",
            intent="cover_letter",
            payload=json.dumps({"cover_letter_id": "cl-prev", "action": "cover_letter"}),
            created_at=utcnow(),
        )
    )
    await session.commit()
    _patch_common(monkeypatch, "cover_letter")
    seen: dict = {}

    async def capture_stream(**kwargs):
        seen.update(kwargs)
        yield "新版话术"

    monkeypatch.setattr(conv, "run_cover_letter_stream", capture_stream)
    req = ConversationMessageIn(content="再短一点", scene="greeting")
    _ = [
        chunk
        async for chunk in conversation_event_stream(user=user, job=job, req=req)
    ]
    assert seen["previous_content"] == "旧版话术"


@pytest.mark.asyncio
async def test_previous_cover_letter_ignored_when_foreign(session, monkeypatch):
    """最近产出指向他人话术（异常数据）时不得作为改写参考带入 prompt。"""
    import app.services.conversation as conv

    user, job, _ = await _setup(session)
    session.add(
        CoverLetter(
            id="cl-foreign", user_id="u-other", job_id=job.id, content="他人话术"
        )
    )
    session.add(
        ConversationMessage(
            id="m-foreign-artifact",
            user_id=user.id,
            job_id=job.id,
            role="assistant",
            content="他人话术",
            intent="cover_letter",
            payload=json.dumps({"cover_letter_id": "cl-foreign"}),
            created_at=utcnow(),
        )
    )
    await session.commit()
    _patch_common(monkeypatch, "cover_letter")
    seen: dict = {}

    async def capture_stream(**kwargs):
        seen.update(kwargs)
        yield "新版话术"

    monkeypatch.setattr(conv, "run_cover_letter_stream", capture_stream)
    req = ConversationMessageIn(content="再短一点", scene="greeting")
    _ = [
        chunk
        async for chunk in conversation_event_stream(user=user, job=job, req=req)
    ]
    assert seen["previous_content"] == ""
