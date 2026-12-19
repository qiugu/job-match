"""2.0 对话记忆数据层与 API 契约测试。

覆盖：偏好显式 CRUD / 清空 / 越权、会话删除语义解耦、岗位 purge 级联、
静态路由不被动态段吞掉、跨用户隔离。LLM 一律 mock，不发真实网络请求。
"""

import pytest
from sqlalchemy import func, select

from conftest import auth_headers
from app.core.timeutils import utcnow
from app.models.conversation_message import ConversationMessage
from app.models.cover_letter import CoverLetter
from app.models.job import JOB_STATUS_DEFAULT, Job
from app.models.master_resume import MasterResume
from app.models.registration_code import RegistrationCode
from app.models.user import User

DEFAULT_TONE = "formal"


async def _ensure_code(session, code, grant_credits=50):
    from datetime import timedelta

    exists = (
        await session.execute(
            select(RegistrationCode).where(RegistrationCode.code == code)
        )
    ).scalars().first()
    if exists is None:
        session.add(
            RegistrationCode(
                code=code,
                grant_credits=grant_credits,
                expires_at=utcnow() + timedelta(days=1),
            )
        )
        await session.commit()


async def _login(client, session, username, code, password="Pass#1234"):
    await _ensure_code(session, code)
    r = await client.post(
        "/api/auth/register",
        json={"username": username, "password": password, "code": code},
    )
    assert r.status_code == 200, r.text
    row = (
        await session.execute(select(User).where(User.username == username))
    ).scalars().first()
    return r.json()["token"], row.id


async def _make_user(session, uid, username):
    user = User(id=uid, username=username, nickname=username, password_hash="x", credits=50)
    session.add(user)
    await session.commit()
    return user


async def _make_job(session, user_id, jd_text="前端工程师 / Vue / TS"):
    job = Job(
        id=f"job-{user_id}",
        user_id=user_id,
        jd_text=jd_text,
        title="前端工程师",
        status=JOB_STATUS_DEFAULT,
    )
    session.add(job)
    await session.commit()
    return job


async def _make_message(session, user_id, job_id, content="你好"):
    msg = ConversationMessage(
        id=f"msg-{user_id}-{content}", user_id=user_id, job_id=job_id,
        role="user", content=content,
    )
    session.add(msg)
    await session.commit()
    return msg


@pytest.mark.asyncio
async def test_preferences_default_update_and_clear(client, session):
    token, user_id = await _login(client, session, "pref1", "PREF1")
    h = auth_headers(token)

    r = await client.get("/api/preferences", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["tone"] == DEFAULT_TONE
    assert r.json()["max_length"] is None

    resume = MasterResume(
        id="resume-pref1", user_id=user_id, title="前端简历", raw_text="Vue"
    )
    session.add(resume)
    await session.commit()

    r = await client.put(
        "/api/preferences",
        headers=h,
        json={"tone": "friendly", "salutation": "王老师", "max_length": 150,
              "default_resume_id": resume.id},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["tone"] == "friendly" and body["max_length"] == 150
    assert body["default_resume_id"] == resume.id

    # 只传一个字段：其余字段不变；传 null 才清空
    r = await client.put("/api/preferences", headers=h, json={"max_length": None})
    assert r.status_code == 200, r.text
    assert r.json()["max_length"] is None
    assert r.json()["tone"] == "friendly"


@pytest.mark.asyncio
async def test_preferences_reject_invalid_tone_and_foreign_resume(client, session):
    token, user_id = await _login(client, session, "pref2", "PREF2")
    h = auth_headers(token)
    other = await _make_user(session, "u-pref-other", "pref-other")

    assert (await client.put("/api/preferences", headers=h, json={"tone": "shout"})).status_code == 400
    assert (await client.put("/api/preferences", headers=h, json={"max_length": 5})).status_code == 400
    assert (
        await client.put(
            "/api/preferences", headers=h,
            json={"default_resume_id": "not-mine"},
        )
    ).status_code == 404
    assert other.id  # 校验 fixture 构造成功，避免误用空对象


@pytest.mark.asyncio
async def test_delete_conversation_keeps_job_assets(client, session):
    token, user_id = await _login(client, session, "conv1", "CONV1")
    h = auth_headers(token)
    job = await _make_job(session, user_id)
    msg = await _make_message(session, user_id, job.id)
    session.add(
        CoverLetter(
            id="cl-conv1", user_id=user_id, job_id=job.id,
            resume_text="简历", jd_text=job.jd_text, content="话术",
        )
    )
    await session.commit()

    r = await client.delete(f"/api/conversations/{job.id}", headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["deleted_messages"] == 1
    assert r.json()["assets_preserved"] is True

    # DELETE 发生在另一个会话：本会话的 identity map 仍缓存着已删对象。
    # 先取标量再 expire（expire 后访问 ORM 属性会触发同步 lazy load）。
    job_id, msg_id = job.id, msg.id
    session.expire_all()
    assert (await session.get(Job, job_id)) is not None
    assert (await session.get(CoverLetter, "cl-conv1")) is not None
    assert (await session.get(ConversationMessage, msg_id)) is None
    history = await client.get(f"/api/conversations/{job.id}", headers=h)
    assert history.json()["messages"] == []


@pytest.mark.asyncio
async def test_job_delete_purges_conversation_messages(client, session):
    token, user_id = await _login(client, session, "conv2", "CONV2")
    h = auth_headers(token)
    job = await _make_job(session, user_id)
    await _make_message(session, user_id, job.id)

    r = await client.delete(f"/api/jobs/{job.id}?purge=true", headers=h)
    assert r.status_code == 200, r.text
    count = (
        await session.execute(
            select(func.count())
            .select_from(ConversationMessage)
            .where(ConversationMessage.job_id == job.id)
        )
    ).scalar_one()
    assert count == 0


@pytest.mark.asyncio
async def test_conversation_owner_isolation(client, session):
    token_a, user_a = await _login(client, session, "conv3a", "CONV3A")
    token_b, _ = await _login(client, session, "conv3b", "CONV3B")
    job = await _make_job(session, user_a)
    await _make_message(session, user_a, job.id)
    h_b = auth_headers(token_b)

    assert (await client.get(f"/api/conversations/{job.id}", headers=h_b)).status_code == 404
    assert (await client.delete(f"/api/conversations/{job.id}", headers=h_b)).status_code == 404
    assert (
        await client.post(
            f"/api/conversations/{job.id}/message",
            headers=h_b, json={"content": "写话术"},
        )
    ).status_code == 404


@pytest.mark.asyncio
async def test_select_resume_route_is_not_shadowed(client, session, monkeypatch):
    """静态子路径必须在 /{job_id} 系列之前声明（与 /stats 同类约束）。"""
    token, user_id = await _login(client, session, "conv4", "CONV4")
    h = auth_headers(token)

    async def fake_select(db, *, user_id, jd_text, preferences=None, **kwargs):
        return {"resume_id": None, "title": "", "reason": "简历库为空", "fallback": True}

    monkeypatch.setattr("app.api.conversations.select_resume", fake_select)
    r = await client.post(
        "/api/conversations/resumes/select", headers=h, json={"jd_text": "Vue 前端"}
    )
    assert r.status_code == 200, r.text
    assert r.json()["fallback"] is True
