/**
 * 会话列表变更事件：对话页完成一轮 / 建档 / 清空会话后广播，
 * 侧栏（DashboardLayout）收到后重新拉取 GET /api/conversations。
 *
 * 为什么不用路由变化驱动：同一会话内继续对话时 pathname 与 search 都不变，
 * 只有「新建会话」会写回 ?job=；轮次完成后仍需刷新列表的顺序与末条预览。
 */
export const CONVERSATIONS_CHANGED_EVENT = "jdmatch:conversations-changed";

export function emitConversationsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CONVERSATIONS_CHANGED_EVENT));
}

export function onConversationsChanged(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(CONVERSATIONS_CHANGED_EVENT, handler);
  return () => window.removeEventListener(CONVERSATIONS_CHANGED_EVENT, handler);
}
