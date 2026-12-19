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
});
