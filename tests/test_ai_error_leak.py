"""AI 接口的兜底错误不得把内部异常细节回传给前端（S2）。

`/api/ai/*` 的 `RuntimeError` / `ValueError` 分支是服务层主动抛出的固定用户文案
（如「LLM 未配置」），可以原样回传；但通用 `except Exception` 兜底分支拿到的是
任意异常（SDK 报错、文件路径、内网地址），必须替换为固定文案，细节只进日志。
"""
from __future__ import annotations

import pytest

import app.services.ai_proxy as ai_proxy

# 模拟内部异常里才会出现的细节：任何响应体都不得出现它
SECRET = "INTERNAL-DETAIL-9f3a"
INTERNAL_MESSAGE = f"{SECRET} connect tcp 10.0.0.5:8000 /srv/app/.env"

PASSWORD = "Pass#1234"


async def _register(client, username: str) -> dict[str, str]:
    r = await client.post(
        "/api/auth/register",
        json={"username": username, "password": PASSWORD},
    )
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _raise(*args, **kwargs):
    raise OSError(INTERNAL_MESSAGE)


def _stream_raise(*args, **kwargs):
    async def gen():
        raise OSError(INTERNAL_MESSAGE)
        yield  # pragma: no cover - 使本函数成为异步生成器

    return gen()


@pytest.mark.asyncio
async def test_polish_stream_hides_internal_error(client, monkeypatch):
    headers = await _register(client, "s2-polish")
    monkeypatch.setattr(ai_proxy, "stream_polish", _stream_raise)
    r = await client.post("/api/ai/polish", json={"content": "我的简历"}, headers=headers)
    assert r.status_code == 200  # 流式端点：错误以文本帧回传
    assert SECRET not in r.text
    assert "[错误]" in r.text  # 仍有用户可见的错误提示


@pytest.mark.asyncio
async def test_grammar_hides_internal_error(client, monkeypatch):
    headers = await _register(client, "s2-grammar")
    monkeypatch.setattr(ai_proxy, "grammar_check", _raise)
    r = await client.post("/api/ai/grammar", json={"content": "我的简历"}, headers=headers)
    assert SECRET not in r.text
    assert "error" in r.json()


@pytest.mark.asyncio
async def test_resume_import_hides_internal_error(client, monkeypatch):
    headers = await _register(client, "s2-import")
    monkeypatch.setattr(ai_proxy, "resume_import", _raise)
    r = await client.post("/api/ai/resume-import", json={"content": "张三"}, headers=headers)
    assert SECRET not in r.text
    assert "error" in r.json()


@pytest.mark.asyncio
async def test_translate_hides_internal_error(client, monkeypatch):
    headers = await _register(client, "s2-translate")
    monkeypatch.setattr(ai_proxy, "translate_fields", _raise)
    r = await client.post(
        "/api/ai/translate",
        json={"targetLang": "en", "fields": {"title": "我的简历"}},
        headers=headers,
    )
    assert SECRET not in r.text
    assert "error" in r.json()


@pytest.mark.asyncio
async def test_expected_business_errors_are_still_shown(client, monkeypatch):
    # 对照：服务层主动抛出的固定用户文案（RuntimeError）应原样回传，不被误伤
    def _not_configured(*args, **kwargs):
        raise RuntimeError("LLM 未配置：请在后端 .env 设置 LLM_API_KEY 等参数")

    headers = await _register(client, "s2-expected")
    monkeypatch.setattr(ai_proxy, "grammar_check", _not_configured)
    r = await client.post("/api/ai/grammar", json={"content": "我的简历"}, headers=headers)
    assert "LLM 未配置" in r.text
