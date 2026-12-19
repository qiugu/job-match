import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { nextSuggestions } from "@/components/conversation/suggestions";

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), "utf8");

const dock = source("src/components/conversation/ComposerDock.tsx");
const page = source("src/components/conversation/ConversationMatchPage.tsx");

const LABEL_KEYS = [
  "suggestLabel",
  "suggestGreeting",
  "suggestMatch",
  "suggestFollowup",
  "suggestInterview",
  "suggestResumes",
  "suggestNeedJd",
  "suggestFee",
  "suggestCostHint",
  "queueSend",
  "queueLabel",
  "queueRemove",
  "queueHint",
  "cancel",
] as const;

const keys = (used: string[]) =>
  nextSuggestions(new Set(used)).map((s) => s.phraseKey);

describe("nextSuggestions rotation", () => {
  it("starts with both untouched core abilities plus the zero-cost entry", () => {
    expect(keys([])).toEqual([
      "suggestMatch",
      "suggestGreeting",
      "suggestResumes",
    ]);
  });

  it("keeps match first after a letter, but swaps greeting for a follow-up", () => {
    expect(keys(["cover_letter"])).toEqual([
      "suggestMatch",
      "suggestFollowup",
      "suggestResumes",
    ]);
  });

  it("switches to letters after a match, without repeating it", () => {
    expect(keys(["match"])).toEqual([
      "suggestGreeting",
      "suggestFollowup",
      "suggestResumes",
    ]);
  });

  it("moves to scenario-specific follow-ups once both abilities are used", () => {
    expect(keys(["cover_letter", "match"])).toEqual([
      "suggestFollowup",
      "suggestInterview",
      "suggestResumes",
    ]);
  });

  it("ignores non-generation actions when deciding", () => {
    expect(keys(["final", "mark_job"])).toEqual(keys([]));
  });

  it("always keeps exactly three chips with a zero-cost entry", () => {
    for (const used of [[], ["match"], ["cover_letter"], ["match", "cover_letter"]]) {
      const suggestions = nextSuggestions(new Set(used));
      expect(suggestions).toHaveLength(3);
      expect(suggestions.at(-1)?.fee).toBe(0);
    }
  });
});

describe("conversation suggested prompts wiring", () => {
  it("fills the composer with the clicked suggestion instead of sending it", () => {
    // 点击建议短语只填入输入框，由用户在输入框里确认发送（不直接发出、不扣分）。
    expect(dock).toContain("onSuggestion(");
    expect(page).toContain("setInput(phrase)");
    expect(page).not.toContain("void handleSend(phrase)");
    expect(dock).not.toContain("pendingSuggestion");
    expect(dock).not.toContain('role="alertdialog"');
    // 填入后聚焦输入框并把光标放到末尾，方便直接编辑或按发送确认。
    expect(dock).toContain("el.focus()");
    // 带单价的短语填入后，在提示行预告发送消耗（替代旧确认条）。
    expect(dock).toContain("suggestCostHint");
  });

  it("blocks the job-dependent suggestion when no job is bound", () => {
    expect(dock).toContain("requiresJob && !jobBound");
    // aria-disabled 而非 disabled：保留可聚焦与可解释性（触屏也能拿到提示）。
    expect(dock).toContain("aria-disabled={blocked}");
    // 拦截逻辑上移到编排层，缺岗位写入 notice。
    expect(page).toContain('setNotice(t("needJd"))');
    // 内联 style 会压过 hover 类，令牌必须走 Tailwind 类映射。
    expect(dock).toContain("border-line-strong bg-paper text-ink");
    expect(dock).not.toContain('style={{ borderColor: "var(--line-strong)"');
    expect(page).toContain("jobBound={jobBound}");
  });

  it("derives suggestions from usedActions instead of a hardcoded list", () => {
    expect(dock).toContain("nextSuggestions(usedActions)");
    expect(dock).not.toContain("const SUGGESTIONS = [");
    expect(page).toContain("usedActions={usedActions}");
    expect(page).toContain('action === "cover_letter" || action === "match"');
    expect(page).toContain('turn.status !== "running" && turn.status !== "interrupted"');
  });

  it("derives fee labels from shared cost constants", () => {
    const suggestions = source("src/components/conversation/suggestions.ts");
    expect(suggestions).toContain("COVER_LETTER_COST");
    expect(suggestions).toContain("RESUME_MATCH_COST");
    expect(dock).toContain('t("suggestFee", { count: suggestion.fee })');
  });

  it("defines every label in both locales with recognizable phrases", () => {
    const zh = JSON.parse(source("src/i18n/locales/zh.json"));
    const en = JSON.parse(source("src/i18n/locales/en.json"));
    for (const key of LABEL_KEYS) {
      expect(zh.conversation[key], `zh:${key}`).toBeTruthy();
      expect(en.conversation[key], `en:${key}`).toBeTruthy();
    }
    // 中文短语须含降级路径可识别的关键词，英文同理（LLM 未配置时不走引导回复）。
    expect(zh.conversation.suggestGreeting).toContain("打招呼");
    expect(zh.conversation.suggestMatch).toContain("匹配");
    expect(zh.conversation.suggestFollowup).toContain("跟进");
    expect(zh.conversation.suggestInterview).toContain("面试回复");
    expect(zh.conversation.suggestResumes).toContain("有哪些简历");
    expect(en.conversation.suggestFollowup).toContain("follow-up");
    expect(en.conversation.suggestInterview).toContain("cover letter");
    expect(en.conversation.suggestInterview).toContain("interview");
  });

  it("keeps concrete suggestions OUT of the input placeholder (community best practice)", () => {
    const zh = JSON.parse(source("src/i18n/locales/zh.json"));
    const en = JSON.parse(source("src/i18n/locales/en.json"));
    // NN/g: placeholder 例子一输入就消失、无法核对、对比度不足；
    // 具体建议只能活在上方的 chip 里，输入框本身只给中性动作提示。
    for (const phrase of ["打招呼", "匹配简历", "有哪些简历", "跟进", "面试"]) {
      expect(zh.conversation.inputPlaceholder, `zh placeholder must not contain ${phrase}`).not.toContain(phrase);
    }
    for (const phrase of ["greeting", "tailor", "resume", "follow-up", "interview"]) {
      expect(en.conversation.inputPlaceholder.toLowerCase(), `en placeholder must not contain ${phrase}`).not.toContain(phrase);
    }
  });
});
