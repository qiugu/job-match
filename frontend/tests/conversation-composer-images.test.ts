/**
 * 对话输入框图片交互护栏（v4.7）：
 * 附件必须和提示词同处输入盒内——缩略图排贴在 textarea 之上、添加图片键
 * 在盒内工具条里；拖放/粘贴/报错都在盒内完成；首轮限定以「置灰 + 说明」呈现。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), "utf8");

const dock = source("src/components/conversation/ComposerDock.tsx");

describe("conversation composer image attachments stay inside the input box", () => {
  it("renders attachment chips inside the composer box, above the textarea", () => {
    const box = dock.indexOf("relative flex flex-col rounded-2xl border bg-ppcard");
    const strip = dock.indexOf('aria-label={tJd("jdImagesLabel")}');
    const textarea = dock.indexOf("<textarea");
    expect(box).toBeGreaterThan(-1);
    expect(strip).toBeGreaterThan(box);
    expect(textarea).toBeGreaterThan(strip);
    // 旧版挂在输入盒外面的附件条已移除
    expect(dock).not.toContain('className="mb-2 flex flex-wrap gap-2"');
    // 缩略图沿用既有入场动效与上限计数
    expect(dock).toContain("jd-chip-in");
    expect(dock).toContain("{jdImages.length}/{MAX_JD_IMAGES}");
  });

  it("puts an add-image control in the in-box toolbar wired to a file picker", () => {
    expect(dock).toContain("<ImagePlus");
    expect(dock).toContain('type="file"');
    expect(dock).toContain('accept="image/png,image/jpeg,image/webp,image/gif"');
    expect(dock).toContain("fileInputRef.current?.click()");
    expect(dock).toContain('t("composerImagesAdd")');
    expect(dock).toContain('t("composerImagesDropHint")');
    // 选中文件后清空 value，允许连续选择同一张
    expect(dock).toContain("event.target.value = \"\"");
  });

  it("accepts paste and drag-drop on the whole box with visible feedback", () => {
    expect(dock).toContain("boxRef");
    expect(dock).toContain("onDragOver={handleDragOver}");
    expect(dock).toContain("onDrop={handleDrop}");
    expect(dock).toContain("onDragLeave={handleDragLeave}");
    expect(dock).toContain("handleDragOver");
    expect(dock).toContain("dropEffect");
    expect(dock).toContain("dragActive && (");
    // 拖放浮层在输入盒内部（绝对定位覆盖整盒）
    expect(dock).toContain("pointer-events-none absolute inset-0");
    expect(dock).toContain('tJd("jdImagesEmpty")');
  });

  it("surfaces rejections and busy state inside the box instead of failing silently", () => {
    expect(dock).toContain("rejectMessage");
    expect(dock).toContain('tJd("jdImagesLimit"');
    expect(dock).toContain('tJd("jdImagesTotalTooLarge")');
    expect(dock).toContain('tJd("jdImagesTooLarge")');
    expect(dock).toContain('tJd("jdImagesType")');
    expect(dock).toContain('role={attachmentNotice.tone === "error" ? "alert" : "status"}');
    expect(dock).toContain("<Loader2");
    expect(dock).toContain("setBusy");
    // 贴完图把焦点交还输入框，继续写提示词
    expect(dock).toContain("textareaRef.current?.focus()");
  });

  it("greys out the add button on bound jobs and explains why", () => {
    expect(dock).toContain("const attachmentsEnabled = !jobBound && !streaming;");
    expect(dock).toContain("unavailableHint");
    expect(dock).toContain('t("composerImagesFirstTurnOnly")');
    expect(dock).toContain('t("composerImagesReplyBusy")');
    expect(dock).toContain("aria-disabled={!attachmentsEnabled || busy}");
    expect(dock).toContain("cursor-not-allowed text-ink-3 opacity-45");
    // 拖入时始终 preventDefault，避免把图片丢给浏览器整页打开
    expect(dock).toContain("event.preventDefault()");
  });

  it("defines the new labels in both locales without CJK in English", () => {
    const keys = [
      "composerImagesAdd",
      "composerImagesTooltip",
      "composerImagesDropHint",
      "composerImagesFirstTurnOnly",
      "composerImagesReplyBusy",
    ];
    const zh = JSON.parse(source("src/i18n/locales/zh.json")) as {
      conversation: Record<string, string>;
    };
    const en = JSON.parse(source("src/i18n/locales/en.json")) as {
      conversation: Record<string, string>;
    };
    const cjk = /[一-鿿㐀-䶿]/;
    for (const key of keys) {
      expect(zh.conversation[key], `zh:${key}`).toBeTruthy();
      expect(en.conversation[key], `en:${key}`).toBeTruthy();
      expect(cjk.test(en.conversation[key]), `en:${key}`).toBe(false);
    }
  });
});
