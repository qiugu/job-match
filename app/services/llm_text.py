"""LLM 文本归一化的公共小工具（供 2.0 新增链路复用）。

不复用 app/services/agent.py 里的私有 _to_text：那个模块还导入 LangGraph、
匹配工作流与观测台账，让「选简历 / 决策」这类轻量链路依赖它会把 import
链拉长，且测试 monkeypatch 时容易相互干扰。此处只做纯字符串处理。
"""
from __future__ import annotations

import json
from typing import Any


def to_text(content: Any) -> str:
    """把 AIMessage.content（str | list[dict] | None）归一为纯文本。"""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "\n".join(parts)
    return str(content) if content is not None else ""


def extract_json_object(text: str) -> dict[str, Any]:
    """从模型响应里提取 JSON 对象，容忍 ```json 代码块与前后寒暄。"""
    cleaned = (text or "").strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("```", 2)[1]
        if cleaned.startswith("json"):
            cleaned = cleaned[4:]
        cleaned = cleaned.strip()
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start < 0 or end < start:
        raise ValueError("响应中未找到 JSON 对象")
    value = json.loads(cleaned[start : end + 1])
    if not isinstance(value, dict):
        raise ValueError("响应 JSON 不是对象")
    return value
