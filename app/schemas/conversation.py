"""2.0 对话式入口的请求 / 响应契约（Pydantic v2）。

与前端 frontend/src/lib/jobmatch.ts 中的类型一一对应；字段名统一 snake_case，
前端在 API client 层转换。额外字段一律 forbid，避免静默忽略拼错的参数。
"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class PreferencesOut(BaseModel):
    """显式偏好（长期记忆）。无记录时返回项目默认值，不落库。"""

    default_resume_id: str | None = None
    tone: Literal["formal", "friendly", "concise"] = "formal"
    salutation: str = "您好"
    max_length: int | None = None
    updated_at: str | None = None


class PreferencesUpdate(BaseModel):
    """PUT 语义：只更新显式传入的字段；传 null 表示清空该字段。

    用 model_fields_set 区分「未传」与「传 null」——否则无法把 max_length
    从 150 清空为不限，也无法把 default_resume_id 清空。
    """

    model_config = ConfigDict(extra="forbid")

    default_resume_id: str | None = None
    tone: str | None = None
    salutation: str | None = None
    max_length: int | None = None


class ConversationMessageOut(BaseModel):
    id: str
    role: str
    content: str
    intent: str | None = None
    payload: dict[str, Any] | None = None
    status: str = "complete"
    created_at: str


class ConversationHistoryOut(BaseModel):
    job_id: str
    messages: list[ConversationMessageOut]


class ConversationSummaryOut(BaseModel):
    """会话列表单行（侧栏数据源）。

    step_count 取最近一轮生成消息的 payload.steps（非落库的帧数），
    与五格步数尺同源；msg_count 为该 job 下全部消息数。
    """

    job_id: str
    title: str
    company: str
    status: str
    last_message_at: str
    last_preview: str
    step_count: int
    msg_count: int


class ConversationListOut(BaseModel):
    """游标分页结果；next_cursor 为空表示已到末尾。"""

    items: list[ConversationSummaryOut]
    next_cursor: str | None = None


class ConversationMessageIn(BaseModel):
    """发送一条对话消息。

    job_id 由路径给出；值 "new" 表示首轮尚无岗位卡，此时需提供 jd_text
    或 jd_images（JD 截图），由 Agent 的 create_job 工具确定性建档并把新
    job_id 通过 tool_result 帧回传。
    """

    model_config = ConfigDict(extra="forbid")

    content: str = Field(min_length=1, max_length=4000)
    jd_text: str | None = Field(default=None, max_length=20000)
    # 1.x 已有的 JD 截图能力：最多 4 张 data URL。首轮由 resolve_jd_text
    # 转写后并入 jd_text，因此允许「只贴截图、不填文本」；后续轮次不消费。
    jd_images: list[str] = Field(default_factory=list, max_length=4)
    # 用户纠正「换成某份简历」；命中后跳过 LLM 选简历（0 积分、0 调用）
    resume_id: str | None = None
    scene: str = "greeting"


class ResumeSelectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    jd_text: str = Field(min_length=1, max_length=20000)


class ResumeSelectOut(BaseModel):
    """单次比较式选简历结果；fallback=True 表示走了兜底而非模型选择。"""

    resume_id: str | None = None
    title: str = ""
    reason: str = ""
    fallback: bool = False
    selected_by: str = "auto"
