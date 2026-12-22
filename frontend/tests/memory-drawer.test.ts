/**
 * 长期记忆（自由文本）前端契约测试（源码级，与现有前端测试同风格）。
 *
 * 锁定：
 * 1. 记忆与偏好抽屉 / 上下文抽屉 / 工序单用到的文案在 zh/en 同时存在且占位符一致，
 *    en 不含 CJK；
 * 2. API client 暴露 /api/memories 的查增改删；
 * 3. 抽屉覆盖 加载中 / 加载失败 / 空态 / 有数据 四态并支持手动增改删；
 * 4. 对话页打开抽屉与 Agent 工具写入后刷新记忆，并把记忆展示在上下文抽屉。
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

const drawer = src("components/conversation/PreferencesDrawer.tsx");
const inspector = src("components/conversation/ContextInspector.tsx");
const sheet = src("components/conversation/ProcessSheet.tsx");
const page = src("components/conversation/ConversationMatchPage.tsx");
const lib = src("lib/jobmatch.ts");

function placeholders(value: string): string[] {
  return Array.from(value.matchAll(/\{(\w+)\}/g))
    .map((m) => m[1])
    .sort();
}

describe("memory drawer i18n", () => {
  const zh = loadLocale("zh").conversation;
  const en = loadLocale("en").conversation;

  it("all memory-related keys exist in zh and en with matching placeholders", () => {
    const sources = [drawer, inspector, sheet, page];
    const keys = new Set<string>();
    for (const text of sources) {
      for (const match of text.matchAll(/(?<![A-Za-z0-9_])t\("([^"]+)"/g)) {
        keys.add(match[1]);
      }
    }
    expect(keys.size).toBeGreaterThan(30);
    for (const key of keys) {
      // page 也引用其他命名空间/已有键，按 conversation 命名空间要求存在
      expect(zh[key], `zh.conversation.${key} missing`).toBeTypeOf("string");
      expect(en[key], `en.conversation.${key} missing`).toBeTypeOf("string");
      expect(
        placeholders(en[key]),
        `placeholder mismatch for ${key}`
      ).toEqual(placeholders(zh[key]));
    }
  });

  it("en copy contains no CJK for memory and tool keys", () => {
    const cjk = /[一-鿿]/;
    const keys = Array.from(
      new Set(
        Array.from(drawer.matchAll(/(?<![A-Za-z0-9_])t\("([^"]+)"/g)).map((m) => m[1])
      )
    );
    for (const key of keys) {
      expect(cjk.test(en[key]), `en.conversation.${key} has CJK`).toBe(false);
    }
    for (const key of [
      "contextMemories",
      "contextMemoriesEmpty",
      "toolRememberMemory",
      "toolUpdatePreferences",
    ]) {
      expect(cjk.test(en[key]), `en.conversation.${key} has CJK`).toBe(false);
    }
  });
});

describe("memory API client", () => {
  it("exposes list / create / update / delete against /api/memories", () => {
    expect(lib).toContain("export interface UserMemory");
    expect(lib).toContain("export interface MemoryList");
    expect(lib).toContain("/api/memories");
    expect(lib).toContain("export function listMemories");
    expect(lib).toContain("export function createMemory");
    expect(lib).toContain("export function updateMemory");
    expect(lib).toContain("export function deleteMemory");
    expect(lib).toContain("method: \"POST\"");
    expect(lib).toContain("method: \"PATCH\"");
    expect(lib).toContain("method: \"DELETE\"");
    // 上下文类型带 memories
    expect(lib).toContain("memories: {");
  });
});

describe("memory drawer states and wiring", () => {
  it("renders loading / error / empty / list states and add / edit / delete controls", () => {
    for (const token of [
      "memoriesError",
      "memoriesLoading",
      "memories.length === 0",
      "memories.map",
      "memoryFromAgent",
      "onDeleteMemory(memory.id)",
      "onUpdateMemory",
      "onAddMemory",
      "onMemoryDraftChange",
      "memoryMaxChars",
      "memoryLimitHint",
      "memoryPlaceholder",
    ]) {
      expect(drawer).toContain(token);
    }
    // 行内编辑：铅笔入口 + 编辑态文本框 + 取消 / 保存 + Enter 保存 / Esc 取消
    for (const token of [
      "Pencil",
      "startEdit",
      "editingId",
      "editDraft",
      "submitEdit",
      "canSaveEdit",
      "memoryEdit",
      "memoryEditLabel",
      "memoryEditSaving",
      "onUpdateMemory(editingMemory.id, editTrimmed)",
      "e.key === \"Escape\"",
      "editTrimmed !== editingMemory.content",
    ]) {
      expect(drawer).toContain(token);
    }
    // 编辑态与展示态互斥：编辑时不渲染删除按钮，展示时才有编辑入口
    expect(drawer).toContain("const isEditing = memory.id === editingId");
    // 常用设置仍保留（默认简历等程序可直接判断的项）
    expect(drawer).toContain("quickSettings");
    expect(drawer).toContain("defaultResumeDraft");
  });

  it("lays out a scrollable memory list with a fixed full-width composer", () => {
    // 宽抽屉 + 纵向 flex：记忆区占满剩余高度，列表独立滚动，添加区常驻底部
    expect(drawer).toContain("w-[min(420px,94vw)]");
    expect(drawer).toContain("flex min-h-0 flex-1 flex-col");
    expect(drawer).toContain("min-h-0 flex-1 overflow-y-auto");
    // 多行输入独占整行，不再与按钮并排挤窄输入框
    expect(drawer).toContain("<textarea");
    expect(drawer).toContain("rows={2}");
    expect(drawer).toContain("memoryInputLabel");
    expect(drawer).toContain("mt-1.5 flex items-center justify-between gap-2");
    expect(drawer).toContain("memorySaving");
    expect(drawer).toContain("memoryFull");
    expect(drawer).toContain("disabled={atLimit}");
    // Enter 提交、Shift+Enter 换行，输入法组合态不误提交
    expect(drawer).toContain("!e.shiftKey");
    expect(drawer).toContain("e.nativeEvent.isComposing");
    // 点击添加不抢走输入框焦点，便于连续录入
    expect(drawer).toContain("onMouseDown={(e) => e.preventDefault()}");
    // 常用设置直接展示在底部，不折叠、不隐藏
    expect(drawer).not.toContain("<details");
    expect(drawer).toContain('<h3 className="eb-zh mb-2 text-[13px] font-semibold">{t("quickSettings")}</h3>');
    expect(drawer).toContain("max-h-[42vh]");
    // 结构顺序：列表滚动区 → 添加表单 → 常用设置
    const listIdx = drawer.indexOf("min-h-0 flex-1 overflow-y-auto");
    const formIdx = drawer.indexOf("<form");
    const quickIdx = drawer.indexOf("quickSettings");
    expect(listIdx).toBeGreaterThan(-1);
    expect(formIdx).toBeGreaterThan(listIdx);
    expect(quickIdx).toBeGreaterThan(formIdx);
  });

  it("shows memories in context inspector and readable tool names in process sheet", () => {
    expect(inspector).toContain("context.memories");
    expect(inspector).toContain("contextMemories");
    expect(inspector).toContain("contextMemoriesEmpty");
    expect(sheet).toContain("remember_memory");
    expect(sheet).toContain("toolRememberMemory");
    expect(sheet).toContain("update_preferences");
    expect(sheet).toContain("toolUpdatePreferences");
  });

  it("wires memory refresh on drawer open and agent tool writes", () => {
    expect(page).toContain("listMemories()");
    expect(page).toContain("createMemory(content)");
    expect(page).toContain("deleteMemory(id)");
    expect(page).toContain("updateMemory(id, trimmed)");
    expect(page).toContain("handleUpdateMemory");
    expect(page).toContain("onUpdateMemory={handleUpdateMemory}");
    expect(page).toContain("refreshMemories");
    expect(page).toContain("!showPreferences");
    expect(page).toContain('toolName === "remember_memory"');
    expect(page).toContain('toolName === "update_preferences"');
    expect(page).toContain("refreshPreferences");
    expect(page).toContain("onAddMemory={() => void handleAddMemory()}");
    expect(page).toContain("onDeleteMemory={(id) => void handleDeleteMemory(id)}");
    expect(page).toContain("memories={memories}");
  });
});
