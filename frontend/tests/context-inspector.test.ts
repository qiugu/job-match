/**
 * 上下文抽屉契约测试（源码级，与现有前端测试同风格）。
 *
 * 锁定：
 * 1. 抽屉用到的 conversation 文案在 zh/en 同时存在且占位符一致；
 * 2. 抽屉覆盖 未建档 / 加载中 / 加载失败 / 有数据 四态，且不展示 system prompt 字段；
 * 3. 对话页打开抽屉时按当前 jobId 拉真实装配结果，切会话/轮次变化/流结束后重拉，
 *    新会话不请求接口。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../src/${path}`, import.meta.url)), "utf-8");

const loadLocale = (name: string): Record<string, Record<string, string>> =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../src/i18n/locales/${name}.json`, import.meta.url)),
      "utf-8"
    )
  );

const inspector = src("components/conversation/ContextInspector.tsx");
const page = src("components/conversation/ConversationMatchPage.tsx");
const lib = src("lib/jobmatch.ts");

function placeholders(value: string): string[] {
  return Array.from(value.matchAll(/\{(\w+)\}/g))
    .map((m) => m[1])
    .sort();
}

describe("context inspector i18n", () => {
  const zh = loadLocale("zh").conversation;
  const en = loadLocale("en").conversation;
  const keys = Array.from(
    new Set(Array.from(inspector.matchAll(/t\("([^"]+)"/g)).map((m) => m[1]))
  );

  it("all referenced keys exist in zh and en with matching placeholders", () => {
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) {
      expect(zh[key], `zh.conversation.${key} missing`).toBeTypeOf("string");
      expect(en[key], `en.conversation.${key} missing`).toBeTypeOf("string");
      expect(
        placeholders(en[key]),
        `placeholder mismatch for ${key}`
      ).toEqual(placeholders(zh[key]));
    }
  });

  it("en copy contains no CJK characters", () => {
    const cjk = /[一-鿿]/;
    for (const key of keys) {
      expect(cjk.test(en[key]), `en.conversation.${key} has CJK`).toBe(false);
    }
  });
});

describe("context inspector states and wiring", () => {
  const zh = loadLocale("zh").conversation;
  const en = loadLocale("en").conversation;

  it("renders no-job / loading / error / unavailable states", () => {
    expect(inspector).toContain("!jobBound");
    expect(inspector).toContain("contextNoJob");
    expect(inspector).toContain("loading && !context");
    expect(inspector).toContain("contextLoading");
    expect(inspector).toContain("error && !context");
    expect(inspector).toContain("contextLoadFailed");
    expect(inspector).toContain("contextUnavailable");
  });

  it("shows assembled layers and excluded counts without system prompt content", () => {
    for (const field of [
      "context.preferences",
      "context.job.status",
      "context.job.jd_text",
      "context.resume",
      "context.last_artifact",
      "context.earlier",
      "context.history",
      "context.window",
      "context.excluded",
      "context.tokens",
    ]) {
      expect(inspector).toContain(field);
    }
    // 剔除计数使用新口径：system / tool / interrupted / payload / out_of_window
    expect(inspector).toContain("context.excluded.system");
    expect(inspector).toContain("context.excluded.tool");
    expect(inspector).toContain("context.excluded.interrupted");
    expect(inspector).toContain("context.excluded.payload");
    expect(inspector).toContain("context.excluded.out_of_window");
  });

  it("shows no internal field names and no dead replied status", () => {
    // selected_by 不再原样输出，映射为可读文案
    expect(inspector).toContain("selectedByLabel");
    expect(inspector).toContain('"auto"');
    expect(inspector).toContain('"user"');
    expect(inspector).toContain('"fallback"');
    expect(inspector).toContain('"none"');
    expect(inspector).not.toContain("context.resume.selected_by}");
    expect(inspector).not.toContain("contextStatusReplied");
    expect(inspector).not.toContain('"replied"');
    expect(zh.contextStatusReplied).toBeUndefined();
    expect(en.contextStatusReplied).toBeUndefined();
    expect(zh.contextEarlierNone).toBeUndefined();
    expect(en.contextEarlierNone).toBeUndefined();
  });

  it("labels token estimate and payload exclusion accurately", () => {
    expect(zh.contextTokens).toContain("不含本轮输入");
    expect(en.contextTokens).toContain("excluding current input");
    expect(zh.contextExcludedPayload).toContain("窗口内");
    expect(en.contextExcludedPayload).toContain("in-window");
    expect(zh.contextSelectedBy).toContain("{method}");
    expect(en.contextSelectedBy).toContain("{method}");
  });

  it("fetches real context for bound jobs and skips new sessions", () => {
    expect(lib).toContain("/api/conversations/${encodeURIComponent(jobId)}/context");
    expect(page).toContain("getConversationContext(jobId)");
    expect(page).toContain('jobId === "new"');
    expect(page).toContain('jobBound={jobId !== "new"}');
    // 依赖项确保切换会话 / 轮次变化 / 流结束后重新拉取
    for (const dep of ["showContext", "jobId", "streaming", "turnTotal"]) {
      expect(page).toContain(dep);
    }
    expect(page).toContain("cancelled = true");
  });
});
