"""上下文装配明细接口测试：GET /api/conversations/{job_id}/context。

验证抽屉展示的是 build_context() 同源的真实内容：岗位快照（含状态）、
选中简历（取库内现值）、最近产出引用、显式偏好、最近 6 轮工作记忆、
早前轮次的确定性统计，以及剔除计数。
"""
import json
from datetime import timedelta

import pytest

from conftest import auth_headers
from app.core.security import create_access_token
from app.core.timeutils import utcnow
from app.models.conversation_message import ConversationMessage
from app.models.job import JOB_STATUS_DEFAULT, Job
from app.models.master_resume import MasterResume
from app.models.user import User
from app.models.user_preference import UserPreference
from app.services.context import MESSAGE_CAP, build_context, build_context_detail


def _token_for(user):
    token, _ = create_access_token(user.id, user.token_version)
    return token


async def _seed_context(session):
    user = User(id="u-ctx", username="ctx-user", password_hash="x", credits=50)
    session.add(user)
    jd = "高级前端工程师\n负责 B 端工作台架构、性能治理与团队协作。" * 3
    job = Job(
        id="job-ctx",
        user_id=user.id,
        jd_text=jd,
        title="高级前端工程师",
        company="示例公司",
        status=JOB_STATUS_DEFAULT,
    )
    resume = MasterResume(
        id="r-ctx",
        user_id=user.id,
        title="前端-2026",
        raw_text="Vue / TypeScript",
        markdown_content="# 前端-2026",
    )
    session.add_all([job, resume])
    session.add(
        UserPreference(
            user_id=user.id,
            tone="concise",
            salutation="李老师",
            max_length=180,
            default_resume_id="r-ctx",
        )
    )
    # system / tool / interrupted 都不进 L1 工作记忆
    session.add(
        ConversationMessage(
            id="m-sys",
            user_id=user.id,
            job_id=job.id,
            role="system",
            content="机密 system prompt 原文",
            created_at=utcnow(),
        )
    )
    for i in range(10):
        payload = None
        if i == 5:
            payload = json.dumps(
                {
                    "resume_id": "r-ctx",
                    "title": "前端-2026",
                    "selected_by": "auto",
                    "reason": "技能匹配",
                },
                ensure_ascii=False,
            )
        elif i == 8:
            payload = json.dumps({"steps": 2, "action": "cover_letter"}, ensure_ascii=False)
        session.add(
            ConversationMessage(
                id=f"m-{i:02d}",
                user_id=user.id,
                job_id=job.id,
                role="tool" if i == 5 else "user",
                content="已选《前端-2026》" if i == 5 else f"第 {i} 轮消息",
                intent="resume_selected" if i == 5 else None,
                payload=payload,
                created_at=utcnow(),
            )
        )
    await session.commit()
    return user, job, jd


@pytest.mark.asyncio
async def test_context_detail_matches_assembled_context(session):
    user, job, jd = await _seed_context(session)

    detail = await build_context_detail(session, user_id=user.id, job=job)

    # L2：岗位 JD 原文用于展示，摘要才是实际入上下文的内容
    assert detail["job"]["title"] == "高级前端工程师"
    assert detail["job"]["company"] == "示例公司"
    assert detail["job"]["status"] == job.status
    assert detail["job"]["jd_text"] == jd
    assert detail["job"]["jd_total_chars"] == len(jd.strip())
    assert detail["job"]["jd_summary"]
    assert len(detail["job"]["jd_summary"]) <= 151
    # 选中简历来自 resume_selected 轨迹，带选择方式与理由
    assert detail["resume"]["id"] == "r-ctx"
    assert detail["resume"]["title"] == "前端-2026"
    assert detail["resume"]["selected_by"] == "auto"
    assert detail["resume"]["reason"] == "技能匹配"
    assert detail["last_artifact"] is None
    # L3：显式偏好及默认简历标题解析
    assert detail["preferences"]["tone"] == "concise"
    assert detail["preferences"]["salutation"] == "李老师"
    assert detail["preferences"]["max_length"] == 180
    assert detail["preferences"]["default_resume_title"] == "前端-2026"
    # L1：最近 6 轮（9 条候选里取后 6 条），tool 消息不占窗口
    assert [m["message_id"] for m in detail["history"]] == [
        "m-03", "m-04", "m-06", "m-07", "m-08", "m-09",
    ]
    assert all("system prompt" not in m["content"] for m in detail["history"])
    assert all("payload" not in m for m in detail["history"])
    # 窗口口径与剔除计数
    assert detail["window"] == {
        "turn_limit": 6,
        "message_cap": MESSAGE_CAP,
        "turns_in_window": 6,
        "messages_in_window": 6,
        "messages_total": 9,
    }
    assert detail["excluded"] == {
        "system": 1,
        "tool": 1,
        "interrupted": 0,
        "payload": 1,  # 仅窗口内 m-08 带 payload；tool 的 m-05 只计 tool，不重复计 payload
        "out_of_window": 3,
    }
    # 早前 3 轮没有生成动作
    assert detail["earlier"] == {"turns": 3, "actions": {}}
    assert detail["tokens"] > 0


@pytest.mark.asyncio
async def test_context_turn_window_artifact_earlier_and_live_resume(session):
    """按轮截窗、早前动作统计、最近产出引用、简历被删后引用失效。"""
    user = User(id="u-ctx2", username="ctx-two", password_hash="x", credits=50)
    job = Job(
        id="job-ctx2",
        user_id=user.id,
        jd_text="后端工程师 / Python",
        title="后端工程师",
        status="greeting_sent",
    )
    resume = MasterResume(
        id="r-ctx2", user_id=user.id, title="新标题", raw_text="Python"
    )
    session.add_all([user, job, resume])
    base = utcnow()
    seq = 0
    for i in range(8):
        seq += 1
        session.add(
            ConversationMessage(
                id=f"u{i:02d}",
                user_id=user.id,
                job_id=job.id,
                role="user",
                content=f"用户第 {i} 轮",
                created_at=base + timedelta(seconds=seq),
            )
        )
        if i == 7:
            # 最后一轮里插一条工具消息（选简历）与一条中断片段
            seq += 1
            session.add(
                ConversationMessage(
                    id="t-last",
                    user_id=user.id,
                    job_id=job.id,
                    role="tool",
                    content="已选《旧标题》",
                    intent="resume_selected",
                    payload=json.dumps(
                        {
                            "resume_id": "r-ctx2",
                            "title": "旧标题",
                            "selected_by": "auto",
                            "reason": "技能匹配",
                        },
                        ensure_ascii=False,
                    ),
                    created_at=base + timedelta(seconds=seq),
                )
            )
            seq += 1
            session.add(
                ConversationMessage(
                    id="int-last",
                    user_id=user.id,
                    job_id=job.id,
                    role="assistant",
                    content="半截中断内容",
                    status="interrupted",
                    created_at=base + timedelta(seconds=seq),
                )
            )
        seq += 1
        intent = "match" if i == 1 else "cover_letter" if i == 6 else "final"
        payload = None
        if i == 1:
            payload = json.dumps({"derived_resume_id": "dr-1"}, ensure_ascii=False)
        elif i == 6:
            payload = json.dumps({"cover_letter_id": "cl-ctx2"}, ensure_ascii=False)
        session.add(
            ConversationMessage(
                id=f"a{i:02d}",
                user_id=user.id,
                job_id=job.id,
                role="assistant",
                content=f"助手第 {i} 轮",
                intent=intent,
                payload=payload,
                created_at=base + timedelta(seconds=seq),
            )
        )
    await session.commit()

    ctx = await build_context(
        session, user_id=user.id, job_id=job.id, current_message="再短一点"
    )
    # 8 轮只保留最近 6 轮（i=2..7），每轮 user + assistant，共 12 条
    assert len(ctx["history"]) == 12
    assert ctx["history"][0]["content"] == "用户第 2 轮"
    assert ctx["history"][-1]["content"] == "助手第 7 轮"
    assert all(m["role"] in ("user", "assistant") for m in ctx["history"])
    assert all("半截" not in m["content"] for m in ctx["history"])
    # 早前 2 轮的动作统计（i=0 final，i=1 match）
    assert ctx["earlier"] == {"turns": 2, "actions": {"match": 1, "final": 1}}
    # 最近产出引用（i=6 的话术）
    assert ctx["last_artifact"]["type"] == "cover_letter"
    assert ctx["last_artifact"]["id"] == "cl-ctx2"
    assert ctx["last_artifact"]["created_at"]
    # L2 岗位快照含状态与公司
    assert ctx["job"]["status"] == "greeting_sent"
    assert "company" in ctx["job"]
    # 简历标题取库内现值，不沿用 payload 里的旧标题
    assert ctx["resume"]["title"] == "新标题"

    detail = await build_context_detail(session, user_id=user.id, job=job)
    assert detail["last_artifact"] == ctx["last_artifact"]
    assert detail["window"]["messages_in_window"] == 12
    assert detail["window"]["turns_in_window"] == 6
    assert detail["window"]["messages_total"] == 16
    assert detail["excluded"] == {
        "system": 0,
        "tool": 1,
        "interrupted": 1,
        "payload": 1,  # 仅窗口内 a06 带 payload；a01 在窗口外、t-last 是 tool，均不重复计
        "out_of_window": 4,
    }

    # 简历被删除后：读取时自动移除引用，不留旧名字
    await session.delete(resume)
    await session.commit()
    detail_after = await build_context_detail(session, user_id=user.id, job=job)
    assert detail_after["resume"] is None


@pytest.mark.asyncio
async def test_context_history_respects_message_cap(session):
    """单轮消息异常多时，窗口总条数不超过上限且不从头截断半轮。"""
    user = User(id="u-cap", username="cap-user", password_hash="x", credits=50)
    job = Job(id="job-cap", user_id=user.id, jd_text="JD", title="测试岗位")
    session.add_all([user, job])
    base = utcnow()
    seq = 0
    for i in range(5):
        seq += 1
        session.add(
            ConversationMessage(
                id=f"cap-u{i}",
                user_id=user.id,
                job_id=job.id,
                role="user",
                content=f"第 {i} 轮",
                created_at=base + timedelta(seconds=seq),
            )
        )
        for j in range(5):
            seq += 1
            session.add(
                ConversationMessage(
                    id=f"cap-a{i}-{j}",
                    user_id=user.id,
                    job_id=job.id,
                    role="assistant",
                    content=f"第 {i} 轮回复 {j}",
                    intent="final",
                    created_at=base + timedelta(seconds=seq),
                )
            )
    await session.commit()

    ctx = await build_context(session, user_id=user.id, job_id=job.id, current_message="继续")
    assert 0 < len(ctx["history"]) <= MESSAGE_CAP
    assert ctx["history"][0]["role"] == "user"


@pytest.mark.asyncio
async def test_context_endpoint_returns_real_content_and_checks_ownership(client, session):
    user, job, jd = await _seed_context(session)
    other = User(id="u-ctx-other", username="ctx-other", password_hash="x", credits=50)
    session.add(other)
    await session.commit()

    r = await client.get(
        f"/api/conversations/{job.id}/context", headers=auth_headers(_token_for(user))
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["job_id"] == job.id
    assert body["job"]["jd_text"] == jd
    assert body["job"]["status"] == job.status
    assert body["job"]["jd_summary"] in body["job"]["jd_text"] or body["job"]["jd_summary"].endswith("…")
    assert body["resume"]["id"] == "r-ctx"
    assert body["preferences"]["tone"] == "concise"
    assert body["last_artifact"] is None
    assert body["earlier"]["turns"] == 3
    assert len(body["history"]) == 6
    assert body["window"]["turn_limit"] == 6
    assert body["window"]["messages_total"] == 9
    assert body["excluded"]["out_of_window"] == 3
    assert body["excluded"]["tool"] == 1
    # 脱敏边界：不返回 system prompt 原文
    assert "机密 system prompt" not in json.dumps(body, ensure_ascii=False)

    r_unauth = await client.get(f"/api/conversations/{job.id}/context")
    assert r_unauth.status_code == 401

    r_other = await client.get(
        f"/api/conversations/{job.id}/context",
        headers=auth_headers(_token_for(other)),
    )
    assert r_other.status_code == 404

    r_missing = await client.get(
        "/api/conversations/job-not-exist/context",
        headers=auth_headers(_token_for(user)),
    )
    assert r_missing.status_code == 404


@pytest.mark.asyncio
async def test_context_window_drops_truncated_half_turn_at_message_cap(session):
    """18 条上限把窗口从某一轮中间截断时，丢弃头部半轮且首条必须是用户消息。"""
    user = User(id="u-cap2", username="cap-two", password_hash="x", credits=50)
    job = Job(id="job-cap2", user_id=user.id, jd_text="JD", title="测试岗位")
    session.add_all([user, job])
    base = utcnow()
    seq = 0

    def add(role, content, intent=None):
        nonlocal seq
        seq += 1
        session.add(
            ConversationMessage(
                id=f"cap2-{seq:02d}",
                user_id=user.id,
                job_id=job.id,
                role=role,
                content=content,
                intent=intent,
                created_at=base + timedelta(seconds=seq),
            )
        )

    # 第 1 轮 2 条 + 第 2 轮 11 条 + 第 3 轮 8 条 = 21 条
    add("user", "第一轮")
    add("assistant", "第一轮答复", "final")
    add("user", "第二轮")
    for j in range(10):
        add("assistant", f"第二轮答复 {j}", "final")
    add("user", "第三轮")
    for j in range(7):
        add("assistant", f"第三轮答复 {j}", "final")
    await session.commit()

    ctx = await build_context(
        session, user_id=user.id, job_id=job.id, current_message="继续"
    )
    # 最近 18 条头部是第 2 轮的助手消息 ⇒ 整轮丢弃，只剩第 3 轮 8 条
    assert len(ctx["history"]) == 8
    assert ctx["history"][0]["role"] == "user"
    assert ctx["history"][0]["content"] == "第三轮"
    assert all("第二轮答复" not in m["content"] for m in ctx["history"])
    # 折掉 2 轮（第 1、2 轮），其中 final 动作 1 + 10 = 11 次
    assert ctx["earlier"] == {"turns": 2, "actions": {"final": 11}}


@pytest.mark.asyncio
async def test_context_ignores_foreign_or_deleted_resume_references(session):
    """选中简历与默认简历均只认本人现存简历，不泄露他人/已删标题。"""
    user = User(id="u-own", username="own-user", password_hash="x", credits=50)
    other = User(id="u-other", username="other-user", password_hash="x", credits=50)
    job = Job(id="job-own", user_id=user.id, jd_text="JD", title="测试岗位")
    other_resume = MasterResume(
        id="r-other", user_id=other.id, title="别人的简历", raw_text="x"
    )
    session.add_all([user, other, job, other_resume])
    session.add(UserPreference(user_id=user.id, default_resume_id="r-missing"))
    session.add(
        ConversationMessage(
            id="m-foreign-resume",
            user_id=user.id,
            job_id=job.id,
            role="tool",
            content="已选《别人的简历》",
            intent="resume_selected",
            payload=json.dumps(
                {
                    "resume_id": "r-other",
                    "title": "别人的简历",
                    "selected_by": "user",
                    "reason": "手动指定",
                },
                ensure_ascii=False,
            ),
            created_at=utcnow(),
        )
    )
    await session.commit()

    ctx = await build_context(
        session, user_id=user.id, job_id=job.id, current_message="继续"
    )
    assert ctx["resume"] is None

    detail = await build_context_detail(session, user_id=user.id, job=job)
    assert detail["resume"] is None
    assert detail["preferences"]["default_resume_id"] == "r-missing"
    assert detail["preferences"]["default_resume_title"] is None
    assert "别人的简历" not in json.dumps(detail, ensure_ascii=False)


@pytest.mark.asyncio
async def test_context_last_artifact_picks_latest_complete_and_match_type(session):
    """最近产出取最新一条 complete 生成消息；中断片段不覆盖，match 取 derived_resume_id。"""
    user = User(id="u-art", username="art-user", password_hash="x", credits=50)
    job1 = Job(id="job-art1", user_id=user.id, jd_text="JD1", title="岗位一")
    job2 = Job(id="job-art2", user_id=user.id, jd_text="JD2", title="岗位二")
    session.add_all([user, job1, job2])
    base = utcnow()
    session.add_all(
        [
            ConversationMessage(
                id="art-match",
                user_id=user.id,
                job_id=job1.id,
                role="assistant",
                content="匹配完成",
                intent="match",
                payload=json.dumps({"derived_resume_id": "dr-old"}),
                created_at=base + timedelta(seconds=1),
            ),
            ConversationMessage(
                id="art-cover",
                user_id=user.id,
                job_id=job1.id,
                role="assistant",
                content="话术完成",
                intent="cover_letter",
                payload=json.dumps({"cover_letter_id": "cl-new"}),
                created_at=base + timedelta(seconds=2),
            ),
            ConversationMessage(
                id="art-interrupted",
                user_id=user.id,
                job_id=job1.id,
                role="assistant",
                content="半截话术",
                intent="cover_letter",
                status="interrupted",
                payload=json.dumps({"cover_letter_id": "cl-interrupted"}),
                created_at=base + timedelta(seconds=3),
            ),
            ConversationMessage(
                id="art-match2",
                user_id=user.id,
                job_id=job2.id,
                role="assistant",
                content="匹配完成",
                intent="match",
                payload=json.dumps({"derived_resume_id": "dr-new"}),
                created_at=base + timedelta(seconds=4),
            ),
        ]
    )
    await session.commit()

    ctx1 = await build_context(
        session, user_id=user.id, job_id=job1.id, current_message="继续"
    )
    assert ctx1["last_artifact"]["type"] == "cover_letter"
    assert ctx1["last_artifact"]["id"] == "cl-new"
    assert ctx1["last_artifact"]["created_at"]

    ctx2 = await build_context(
        session, user_id=user.id, job_id=job2.id, current_message="继续"
    )
    assert ctx2["last_artifact"]["type"] == "match"
    assert ctx2["last_artifact"]["id"] == "dr-new"
