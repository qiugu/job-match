import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), "utf8");

const page = source("src/components/conversation/ConversationMatchPage.tsx");
const dock = source("src/components/conversation/ComposerDock.tsx");

describe("conversation send queue while agent is replying", () => {
  it("queues messages sent during streaming instead of dropping them", () => {
    // 回复期间发送不再被 streaming 守卫直接 return 丢弃，而是进入队列
    expect(page).toContain("if (streamingRef.current)");
    expect(page).toContain(
      "updateQueue([...queueRef.current, { id: uid(), content }])"
    );
    // 输入框立即清空，消息进入「待发送队列」卡片
    expect(page).toContain('setInput("")');
  });

  it("drains queued messages FIFO after the in-flight turn finishes", () => {
    expect(page).toContain("const next = queueRef.current[0]");
    expect(page).toContain("updateQueue(queueRef.current.slice(1))");
    expect(page).toContain("await runTurn(content, first)");
    expect(page).toContain("while (content)");
    // 整批发送期间保持 streaming，避免历史快照 effect 中途覆盖在线轮次
    expect(page).toContain("streamingRef.current = false;");
  });

  it("clears the waiting queue when the user stops the agent", () => {
    expect(page).toContain("if (queueRef.current.length > 0) updateQueue([]);");
    expect(page).toContain("abortRef.current?.abort();");
  });

  it("renders queued items in the composer with removal and queue send button", () => {
    expect(dock).toContain("queue.map(");
    expect(dock).toContain("onRemoveQueued(item.id)");
    expect(dock).toContain('t("queueSend")');
    expect(dock).toContain('t("queueLabel", { count: queue.length })');
    // 流式期间保留停止键，同时仍可把输入的内容排队发送
    expect(dock).toContain("streaming && (");
    expect(dock).toContain("(!streaming || value.trim())");
  });
});
