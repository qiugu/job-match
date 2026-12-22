"""ReAct 决策模型的构造参数测试（C2）。

`app/core/llm.py` 的模块级 `model` 供 Agent 决策循环（services/react.py）使用。
它曾漏传 `base_url`：默认配置下 `deepseek` provider 的默认端点恰好等于
`LLM_BASE_URL` 的默认值，问题被掩盖；一旦运维覆盖 `LLM_BASE_URL`（代理/镜像），
决策调用会静默继续走默认端点。本测试锁定「决策模型必须显式带上配置的 base_url」。
"""
from __future__ import annotations

from types import SimpleNamespace

import app.core.llm as llm


def _patch_settings(monkeypatch) -> None:
    monkeypatch.setattr(
        llm,
        "settings",
        SimpleNamespace(
            llm_model="decision-model",
            llm_provider="decision-provider",
            llm_api_key="secret",
            llm_base_url="https://llm.invalid/v1",
            llm_timeout=7,
        ),
    )


def test_decision_model_factory_is_exposed():
    assert callable(getattr(llm, "build_decision_model", None))


def test_decision_model_honors_configured_base_url(monkeypatch):
    calls: list[dict] = []

    def fake_init_chat_model(model, **kwargs):
        calls.append(kwargs)
        return object()

    monkeypatch.setattr(llm, "init_chat_model", fake_init_chat_model)
    _patch_settings(monkeypatch)

    llm.build_decision_model()

    assert len(calls) == 1
    assert calls[0]["base_url"] == "https://llm.invalid/v1"
    assert calls[0]["api_key"] == "secret"
    assert calls[0]["model_provider"] == "decision-provider"


def test_module_level_model_is_not_none():
    # react.py 直接 `from app.core.llm import model`，模块导入即须可用
    assert llm.model is not None
