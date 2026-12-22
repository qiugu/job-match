/** 2.0 对话入口回归护栏：SSE 分帧、双语文案、strangler 回滚通道、游客红线。 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSSEBuffer } from "../src/lib/conversationStream";
import {
  elapsedMs,
  formatDuration,
  formatMessageTime,
  parseServerTime,
} from "../src/components/conversation/time";

function source(path: string) {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

describe("SSE frame parsing", () => {
  it("parses complete frames and keeps the incomplete tail", () => {
    const stream =
      'event: reasoning\ndata: {"text":"先选简历"}\n\n' +
      'event: message\ndata: {"delta":"您好，"}\n\n' +
      'event: message\ndata: {"del';
    const [frames, rest] = parseSSEBuffer(stream);
    expect(frames).toHaveLength(2);
    expect(frames[0].event).toBe("reasoning");
    expect(frames[0].data).toEqual({ text: "先选简历" });
    expect(frames[1].event).toBe("message");
    expect(rest).toContain('{"del');
  });

  it("handles CRLF, multi-line data and skips malformed JSON", () => {
    const stream =
      'event: done\r\ndata: {"a":1,\r\ndata: "b":2}\r\n\r\n' +
      'event: error\ndata: not-json\n\n' +
      'event: stage\ndata: {"text":"正在解析 JD…"}\n\n';
    const [frames, rest] = parseSSEBuffer(stream);
    expect(rest).toBe("");
    expect(frames).toHaveLength(2);
    expect(frames[0].event).toBe("done");
    expect(frames[0].data).toEqual({ a: 1, b: 2 });
    expect(frames[1].event).toBe("stage");
  });

  it("defaults to a message event and tolerates blank blocks", () => {
    const [frames] = parseSSEBuffer('data: {"delta":"x"}\n\n\n\n');
    expect(frames).toHaveLength(1);
    expect(frames[0].event).toBe("message");
    expect(frames[0].data).toEqual({ delta: "x" });
  });
});

describe("conversation entry regression guard", () => {
  it("defaults to the conversational page but keeps the legacy page importable", () => {
    const route = source("src/routes/app/dashboard/match.tsx");
    expect(route).toContain("const USE_CONVERSATION_UI = true");
    expect(route).toContain("<ConversationMatchPage");
    expect(route).toContain("<JobMatchPage />");
    expect(route).toContain("jdmatch.v2.conversation.enabled");
    // v3 导航：会话是路由主键，深链 ?job= 直接投影为组件的 initialJobId
    expect(route).toContain("initialJobId={job ?? \"new\"}");
    expect(route).toContain("view === \"board\"");
    // 旧表单页源码必须原样保留（其上有既有的源码字符串断言）
    expect(source("src/app/app/dashboard/match/page.tsx")).toContain("pp-btn pp-btn--punch");
  });

  it("keeps the guest-mode red line: no backend request without credentials", () => {
    const client = source("src/lib/conversationStream.ts");
    expect(client).toContain("hasConversationCredentials");
    expect(client).toContain("handleUnauthorized");
    const page = source("src/components/conversation/ConversationMatchPage.tsx");
    expect(page).toContain("if (!authed)");
  });

  it("wires both conversation and preferences endpoints in the API client", () => {
    const api = source("src/lib/jobmatch.ts");
    expect(api).toContain("getConversation");
    expect(api).toContain("/api/conversations/");
    expect(api).toContain("/api/preferences");
    expect(api).toContain("assets_preserved");
    // 流式 POST 不在 jobmatch.ts 的 request() 封装里（它是 SSE，需读流）
    expect(source("src/lib/conversationStream.ts")).toContain(
      "/api/conversations/${encodeURIComponent(jobId)}/message"
    );
  });

  it("does not reload conversation history while streaming", () => {
    const page = source("src/components/conversation/ConversationMatchPage.tsx");
    expect(page).toContain("if (streaming) return;");
    expect(page).toContain("[authed, jobId, t, streaming]");
  });

  it("keeps 1.x JD screenshot paste in the conversational entry", () => {
    const page = source("src/components/conversation/ConversationMatchPage.tsx");
    // v3 导航：截图入口从右侧 aside 迁入 composer（ComposerDock），
    // 但 jd_images payload 与 jdImages state 仍在编排层，首轮一并提交。
    expect(page).toContain("jd_images: jdImages.map");
    expect(page).toContain("setJdImages");
    const composer = source("src/components/conversation/ComposerDock.tsx");
    expect(composer).toContain("onJdImagesChange");
    expect(composer).toContain("ALLOWED_JD_IMAGE_MIME");
    expect(source("src/lib/conversationStream.ts")).toContain("jd_images?: string[]");
  });

  it("keeps zh/en conversation namespaces in sync", () => {
    const zh = JSON.parse(source("src/i18n/locales/zh.json"));
    const en = JSON.parse(source("src/i18n/locales/en.json"));
    expect(Object.keys(zh.conversation).sort()).toEqual(Object.keys(en.conversation).sort());
    expect(zh.conversation.costHint).toContain("0 积分");
    expect(en.conversation.costHint).toContain("0 credits");
  });

  it("renders compact match results (what changed + why) and routes edit to the resume editor", () => {
    const page = source("src/components/conversation/ConversationMatchPage.tsx");
    expect(page).toContain("<MatchDeliverable");
    expect(page).toContain("data.match_analysis");
    expect(page).toContain("handleEditMatch");
    expect(page).toContain('"/app/workbench/$id"');
    // 匹配轮不叠加通用确认带（避免出现复制话术 / 重复采纳入口）
    expect(page).toContain("{!isMatch && !isCurrent && turn.deliverable.content && (");
    const card = source("src/components/conversation/MatchDeliverable.tsx");
    // 保留：匹配度 + 总结 + 具体优化项（逐条 要求/依据/建议）+ 优化后简历（弹框预览、编辑跳我的简历）
    expect(card).toContain('t("matchScore")');
    expect(card).toContain('t("matchSummary")');
    expect(card).toContain('t("matchOptimizations")');
    expect(card).toContain('t("matchReqEvidence")');
    expect(card).toContain('t("matchReqAdvice")');
    expect(card).toContain("analysis?.requirements");
    expect(card).toContain("renderMarkdownToHtml");
    expect(card).toContain("DialogPrimitive");
    expect(card).not.toContain("diffMarkdown");
    expect(card).not.toContain('t("copy")');
    // 全宽对话流：不再有 66ch 限制
    expect(page).not.toContain("max-w-[66ch]");
    expect(source("src/components/conversation/ComposerDock.tsx")).not.toContain("max-w-[66ch]");
    // 角色分离：用户消息独立组件 + Agent 票头带角色名
    const user = source("src/components/conversation/UserMessage.tsx");
    expect(user).toContain("userRole");
    expect(source("src/components/conversation/TurnHeader.tsx")).toContain("assistantRole");
  });

  it("shows cost from payload and falls back to unit price for older history", () => {
    const page = source("src/components/conversation/ConversationMatchPage.tsx");
    // 历史消息 payload 无 cost 字段时按动作单价回推（此前一律显示 0 积分）
    expect(page).toContain("payload.cost !== undefined && payload.cost !== null");
    expect(page).toContain("feeForAction(action)");
    expect(page).toContain("generation: { action, fee: feeForAction(action) }");
    // 折叠工序单也必须带真实费用（不能写死 0 积分）
    const sheet = source("src/components/conversation/ProcessSheet.tsx");
    expect(sheet).toContain("step.generation?.fee ?? 0");
    expect(sheet).toContain('t("processCollapsed", { count: stepCount, cost: totalFee })');
    const types = source("src/components/conversation/types.ts");
    expect(types).toContain('if (action === "match") return RESUME_MATCH_COST;');
    expect(types).toContain('if (action === "cover_letter") return COVER_LETTER_COST;');
  });

  it("shows message timestamps for both user and assistant turns", () => {
    const page = source("src/components/conversation/ConversationMatchPage.tsx");
    expect(page).toContain("<UserMessage text={turn.request} time={turn.createdAt} />");
    expect(page).toContain("time={turn.repliedAt}");
    expect(page).toContain("createdAt: user.created_at || undefined");
    expect(page).toContain("repliedAt: assistant?.created_at || undefined");
    expect(source("src/components/conversation/TurnHeader.tsx")).toContain("formatMessageTime");
    expect(source("src/components/conversation/UserMessage.tsx")).toContain("formatMessageTime");
  });

  it("reveals streamed reply text progressively instead of popping in at once", () => {
    const page = source("src/components/conversation/ConversationMatchPage.tsx");
    // 仅本页在线发起的轮次平滑展开；历史轮次整段显示
    expect(page).toContain("live: true");
    expect(page).toContain("reveal={Boolean(turn.live)}");
    const deliverable = source("src/components/conversation/Deliverable.tsx");
    expect(deliverable).toContain("useRevealText");
    expect(deliverable).toContain(">{text}</p>");
    expect(deliverable).toContain("data.pending || typing");
    const hook = source("src/components/conversation/useRevealText.ts");
    expect(hook).toContain("requestAnimationFrame");
    expect(hook).toContain("prefers-reduced-motion");
  });

  it("streams match results progressively (score count-up, typed summary, staggered items)", () => {
    const page = source("src/components/conversation/ConversationMatchPage.tsx");
    expect(page).toContain("<MatchDeliverable");
    expect(page).toContain("reveal={Boolean(turn.live)}");
    const card = source("src/components/conversation/MatchDeliverable.tsx");
    expect(card).toContain("useRevealText");
    expect(card).toContain("useStaggeredCount");
    expect(card).toContain("useCountUp");
    expect(card).toContain("visibleReqs");
    expect(card).toContain("resumeVisible");
    expect(card).toContain("pp-reveal-in");
    expect(card).toContain("summaryTyping");
    const css = source("src/app/globals.css");
    expect(css).toContain("@keyframes ppRevealIn");
    expect(css).toContain(".pp-reveal-in");
  });

  it("collapses the whole agent run flow after the reply and keeps every stage in it", () => {
    const page = source("src/components/conversation/ConversationMatchPage.tsx");
    expect(page).toContain("reveal={Boolean(turn.live)}");
    // 本轮运行态由轮次状态驱动（不再被 stage 临时文本抑制），结束即触发折叠
    expect(page).toContain('running={turn.status === "running"}');
    // stage 进度归入当前步的流程（stages），不再单独一行并在 done 时清空
    expect(page).toContain('case "stage":');
    expect(page).toContain("stages");
    expect(page).not.toContain("setStage(");
    expect(page).not.toContain("eb-zh mb-2 text-[12px] text-cobalt");
    const sheet = source("src/components/conversation/ProcessSheet.tsx");
    expect(sheet).toContain("useRevealText");
    expect(sheet).toContain("aria-expanded={open}");
    // 运行中默认展开；running 由 true → false（回复结束）时同步一次自动折叠
    expect(sheet).toContain("if (wasRunning !== running)");
    expect(sheet).toContain("setOpen(running)");
    // 整个 Agent 运行流程：思考 / 阶段 / 动作 / 观察 / 解析 / 生成
    expect(sheet).toContain('t("thoughtLabel")');
    expect(sheet).toContain('t("stageLabel")');
    expect(sheet).toContain('t("actionLabel")');
    expect(sheet).toContain('t("observeLabel")');
    expect(sheet).toContain('t("parseLabel")');
    expect(sheet).toContain('t("generationLabel")');
    expect(sheet).toContain("step.generation?.fee ?? 0");
    expect(sheet).toContain('t("processCollapsed", { count: stepCount, cost: totalFee })');
    expect(sheet).not.toContain("manualOpen");
  });

  it("shows elapsed reply duration in the turn header", () => {
    const page = source("src/components/conversation/ConversationMatchPage.tsx");
    expect(page).toContain("startedAt={turn.createdAt}");
    const header = source("src/components/conversation/TurnHeader.tsx");
    expect(header).toContain("elapsedMs");
    expect(header).toContain("formatDuration");
    expect(header).toContain('t("elapsedRunning"');
    expect(header).toContain('t("elapsed"');
    expect(header).toContain("window.setInterval");
  });

  it("does not duplicate the copy button in the handoff strip", () => {
    const strip = source("src/components/conversation/HandoffStrip.tsx");
    expect(strip).not.toContain('t("copy")');
    expect(strip).not.toContain("navigator.clipboard");
    // 产物白卡标题行是唯一的复制入口
    expect(source("src/components/conversation/Deliverable.tsx")).toContain('t("copy")');
  });
});

describe("message time formatting", () => {
  it("parses naive server timestamps as UTC (not local time)", () => {
    const naive = parseServerTime("2026-12-18T14:07:03.213733");
    expect(naive?.toISOString()).toBe("2026-12-18T14:07:03.213Z");
    const aware = parseServerTime("2026-12-18T14:07:03Z");
    expect(aware?.toISOString()).toBe("2026-12-18T14:07:03.000Z");
    expect(parseServerTime("")).toBeNull();
    expect(parseServerTime("not-a-date")).toBeNull();
  });

  it("formats today as HH:mm and older dates with month/day", () => {
    const now = new Date();
    const today = formatMessageTime(now.toISOString(), "zh", now);
    expect(today).toMatch(/^\d{2}:\d{2}$/);
    const older = formatMessageTime("2026-01-02T10:30:00Z", "zh", now);
    expect(older).toMatch(/^\d{1,2}\/\d{1,2}\s+\d{2}:\d{2}$|^\d{1,2}月\d{1,2}日\s+\d{2}:\d{2}$/);
    const previousYear = formatMessageTime("2025-01-02T10:30:00Z", "zh", now);
    expect(previousYear).toContain("2025");
    expect(formatMessageTime(undefined, "zh", now)).toBe("");
  });

  it("computes and formats elapsed reply duration", () => {
    expect(
      elapsedMs("2026-12-18T14:07:03.000Z", "2026-12-18T14:07:09.400Z")
    ).toBeCloseTo(6400, 0);
    expect(elapsedMs(undefined, "2026-12-18T14:07:08Z")).toBeNull();
    expect(elapsedMs("2026-12-18T14:07:08Z", "2026-12-18T14:07:03Z")).toBeNull();
    expect(formatDuration(6400, "zh")).toBe("6.4 秒");
    expect(formatDuration(6400, "en")).toBe("6.4s");
    expect(formatDuration(65000, "zh")).toBe("1 分 5 秒");
    expect(formatDuration(65000, "en")).toBe("1m 5s");
    expect(formatDuration(Number.NaN, "zh")).toBe("");
  });
});
