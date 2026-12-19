/**
 * 2.0 对话式入口的 SSE 客户端。
 *
 * 与 /api/ai/polish 的纯 chunk 流不同，对话端点返回标准 SSE 帧
 * （event: / data: 结构），因此不能简单累加字符串——必须按空行分帧、
 * 逐帧解析事件名与 JSON，并保留跨 chunk 的半帧缓冲。
 *
 * 本模块只负责「传输 + 分帧」，不持有 React 状态，便于独立单测。
 */
import { API_BASE } from "./apiBase";
import { authHeaders, handleUnauthorized } from "./auth";

export type SSEEventName =
  | "reasoning"
  | "tool_call"
  | "tool_result"
  | "resume_selected"
  | "message"
  | "stage"
  | "done"
  | "error";

export interface SSEEvent<T = Record<string, unknown>> {
  event: SSEEventName | string;
  data: T;
}

/**
 * 解析缓冲区中的完整帧，返回 [完整帧列表, 未成帧的剩余文本]。
 *
 * - 兼容 CRLF；
 * - data 允许多行（按 SSE 规范用 \n 拼接）；
 * - 非法 JSON 的帧直接跳过，不让一帧脏数据中断整个流。
 */
export function parseSSEBuffer(buffer: string): [SSEEvent[], string] {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const rest = blocks.pop() ?? "";
  const frames: SSEEvent[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) {
        event = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (dataLines.length === 0) continue;
    try {
      const parsed = JSON.parse(dataLines.join("\n"));
      frames.push({
        event,
        data: parsed && typeof parsed === "object" ? parsed : { value: parsed },
      });
    } catch {
      // 半帧 / 注释帧 / 非法 JSON：跳过，继续处理后续帧
    }
  }
  return [frames, rest];
}

export interface ConversationSendPayload {
  content: string;
  /** 首轮（jobId="new"）与 jd_images 二选一，后端据此确定性建档 */
  jd_text?: string;
  /** 1.x 同款 JD 截图 data URL（最多 4 张）；首轮由后端识别后并入 jd_text */
  jd_images?: string[];
  /** 用户纠正「换份简历」；命中后后端跳过 LLM 选简历 */
  resume_id?: string | null;
  scene?: string;
}

/** 从 authHeaders 读取登录态，避免游客态发出任何后端业务请求（项目红线）。 */
export function hasConversationCredentials(): boolean {
  return Boolean(authHeaders().Authorization);
}

/**
 * POST 一条对话消息并逐帧回调。返回时流已结束（或被 AbortSignal 中断）。
 *
 * 断连（abort）由浏览器终止 fetch，后端在 done 之前把已生成片段落库为
 * interrupted 消息，因此这里不需要补偿写入。
 */
export async function streamConversationMessage(
  jobId: string,
  payload: ConversationSendPayload,
  onEvent: (event: SSEEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  if (!hasConversationCredentials()) {
    handleUnauthorized();
    return;
  }

  const response = await fetch(
    `${API_BASE}/api/conversations/${encodeURIComponent(jobId)}/message`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
      },
      body: JSON.stringify(payload),
      signal,
    }
  );

  if (response.status === 401) {
    handleUnauthorized();
    return;
  }
  if (!response.ok || !response.body) {
    let detail = `请求失败 (${response.status})`;
    try {
      const body = await response.json();
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      /* 非 JSON 响应：保留状态码兜底文案 */
    }
    onEvent({ event: "error", data: { message: detail, code: "http_error" } });
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const consume = (text: string) => {
    buffer += text;
    const [frames, rest] = parseSSEBuffer(buffer);
    buffer = rest;
    frames.forEach(onEvent);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    // stream:true 让多字节 UTF-8 汉字跨 chunk 时不被解成替换字符
    consume(decoder.decode(value, { stream: true }));
  }
  consume(decoder.decode());
  // 服务端每帧以 \n\n 收尾；补一个分隔符兜住「末尾恰好缺分隔」的情况
  if (buffer.trim()) consume("\n\n");
}
