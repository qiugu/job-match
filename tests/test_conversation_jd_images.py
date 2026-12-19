"""2.0 对话入口对 1.x「粘贴 JD 截图」能力的回归护栏。

覆盖：只贴截图不填文本、识别结果并入建档文本、非法图片 / 识别失败的
HTTP 语义、已有岗位卡时不重复 OCR、契约里的 4 张上限。
"""
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from pydantic import ValidationError

from app.api import conversations as conv_api
from app.schemas.conversation import ConversationMessageIn
from app.services.jd_images import JDImageError

_IMAGE = "data:image/png;base64,iVBORw0KGgo="


def _empty_stream(**_kwargs):
    """StreamingResponse 构造时不消费生成器；给一个空的异步生成器即可。"""

    async def gen():
        if False:  # pragma: no cover - 保持函数为异步生成器
            yield ""

    return gen()


@pytest.mark.asyncio
async def test_first_turn_accepts_images_without_jd_text(monkeypatch):
    """只贴截图、不填文本：OCR 文本必须成为建档用的 jd_text。"""
    seen: dict = {}

    async def fake_resolve(jd_text, images):
        seen["args"] = (jd_text, list(images))
        return "[JD 截图识别]\n招聘前端工程师"

    def fake_stream(**kwargs):
        seen["req"] = kwargs["req"]
        return _empty_stream()

    monkeypatch.setattr(conv_api, "resolve_jd_text", fake_resolve)
    monkeypatch.setattr(conv_api, "conversation_event_stream", fake_stream)

    req = ConversationMessageIn(content="写一段打招呼话术", jd_images=[_IMAGE])
    resp = await conv_api.post_conversation_message(
        "new", req, db=None, user=SimpleNamespace(id="u1")
    )

    assert isinstance(resp, StreamingResponse)
    assert seen["args"] == ("", [_IMAGE])
    assert "招聘前端工程师" in seen["req"].jd_text


@pytest.mark.asyncio
async def test_invalid_image_returns_400(monkeypatch):
    async def fake_resolve(_jd_text, _images):
        raise JDImageError("JD 图片 base64 编码无效")

    monkeypatch.setattr(conv_api, "resolve_jd_text", fake_resolve)
    with pytest.raises(HTTPException) as exc:
        await conv_api.post_conversation_message(
            "new",
            ConversationMessageIn(content="写话术", jd_images=["bad"]),
            db=None,
            user=SimpleNamespace(id="u1"),
        )
    assert exc.value.status_code == 400
    assert "base64" in str(exc.value.detail)


@pytest.mark.asyncio
async def test_ocr_failure_returns_503(monkeypatch):
    async def fake_resolve(_jd_text, _images):
        raise RuntimeError("LLM 未配置")

    monkeypatch.setattr(conv_api, "resolve_jd_text", fake_resolve)
    with pytest.raises(HTTPException) as exc:
        await conv_api.post_conversation_message(
            "new",
            ConversationMessageIn(content="写话术", jd_images=[_IMAGE]),
            db=None,
            user=SimpleNamespace(id="u1"),
        )
    assert exc.value.status_code == 503


@pytest.mark.asyncio
async def test_existing_job_never_reRuns_ocr(monkeypatch):
    """已有岗位卡沿用 job.jd_text，附带图片也不得重复触发多模态计费。"""
    called: list[bool] = []

    async def fake_resolve(_jd_text, _images):
        called.append(True)
        return "不该被调用"

    monkeypatch.setattr(conv_api, "resolve_jd_text", fake_resolve)
    monkeypatch.setattr(conv_api, "conversation_event_stream", lambda **kw: _empty_stream())

    db = AsyncMock()
    db.get.return_value = SimpleNamespace(id="j1", user_id="u1", jd_text="旧 JD")

    resp = await conv_api.post_conversation_message(
        "j1",
        ConversationMessageIn(content="继续", jd_images=[_IMAGE]),
        db=db,
        user=SimpleNamespace(id="u1"),
    )
    assert isinstance(resp, StreamingResponse)
    assert called == []


@pytest.mark.asyncio
async def test_first_turn_without_text_or_images_still_rejected():
    with pytest.raises(HTTPException) as exc:
        await conv_api.post_conversation_message(
            "new",
            ConversationMessageIn(content="写话术"),
            db=None,
            user=SimpleNamespace(id="u1"),
        )
    assert exc.value.status_code == 400


def test_schema_enforces_four_image_limit():
    assert ConversationMessageIn(content="x").jd_images == []
    with pytest.raises(ValidationError):
        ConversationMessageIn(content="x", jd_images=[_IMAGE] * 5)
