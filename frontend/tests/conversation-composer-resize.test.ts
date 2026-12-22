import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), "utf8");

const dock = source("src/components/conversation/ComposerDock.tsx");

describe("conversation composer resize", () => {
  it("exposes a draggable top handle that resizes the input height", () => {
    expect(dock).toContain("COMPOSER_HEIGHT_KEY");
    expect(dock).toContain('role="separator"');
    expect(dock).toContain('aria-orientation="horizontal"');
    expect(dock).toContain("cursor-row-resize");
    expect(dock).toContain("onPointerDown");
    expect(dock).toContain("setPointerCapture");
    expect(dock).toContain("onPointerMove");
    expect(dock).toContain("onPointerUp");
    expect(dock).toContain("style={{ height: inputHeight }}");
    expect(dock).toContain("COMPOSER_MIN_HEIGHT");
    expect(dock).toContain("COMPOSER_MAX_HEIGHT");
  });

  it("persists the chosen height and supports keyboard / double-click reset", () => {
    expect(dock).toContain("localStorage");
    expect(dock).toContain("onKeyDown");
    expect(dock).toContain("ArrowUp");
    expect(dock).toContain("ArrowDown");
    expect(dock).toContain("onDoubleClick");
    expect(dock).toContain("COMPOSER_DEFAULT_HEIGHT");
  });

  // 回归：旧版分割线画在 composer 根部、把手只有 16px 且与线错位 5px，
  // 用户抓可见横线时 pointerdown 落在把手外 → 拖不动。
  it("keeps the visible divider inside the handle hit area (no offset seam)", () => {
    const header = dock.slice(dock.indexOf("return ("));
    expect(header).toContain('className="bg-paper px-7 pb-4"');
    // 分割线由把手自身绘制，且命中带 ≥ 24px（触摸可达）
    expect(dock).toContain("group -mx-7 flex h-6 cursor-row-resize");
    expect(dock).toContain("border-t border-line-strong");
    // 指针捕获被动丢失时也要收尾保存
    expect(dock).toContain("onLostPointerCapture");
    expect(dock).toContain("handleResizeLost");
    const shell = source("src/components/conversation/ConversationShell.tsx");
    expect(shell).not.toContain('className="border-t border-line bg-paper">{composer}');
  });
});
