/**
 * 会话导航的共享常量与工具（无 React 依赖，便于单测）。
 *
 * 对象模型见 docs/v2/DESIGN_conversation_page.md §1：
 * - 一会话 = 一岗位（conversation_messages.job_id 即会话主键）；
 * - 状态点只读，状态由后端 transition() 按操作推进，UI 不得提供改状态入口；
 * - 列表 = 有消息的线程，看板 = 全部岗位，两者生命周期不同。
 */
import type { ConversationSummary } from "@/lib/jobmatch";
import type { JobStatus } from "@/lib/jobmatch";

/** 状态点颜色令牌（与 jobs/page.tsx 的 STATUS_STYLE.dot 同源，不引入新色）。 */
export const STATUS_DOT: Record<JobStatus, string> = {
  greeting_sent: "var(--stage-greeting)",
  resume_ready: "var(--stage-resume)",
  applied: "var(--stage-applied)",
  closed: "var(--stage-closed)",
};

/** 状态只读文案键（走 dashboard 命名空间，中英双写） */
export const STATUS_I18N_KEY: Record<JobStatus, string> = {
  greeting_sent: "jobStatusGreetingSent",
  resume_ready: "jobStatusResumeReady",
  applied: "jobStatusApplied",
  closed: "jobStatusClosed",
};

/** 今天显示 HH:MM，更早显示 MM-DD（与设计稿 §1.3 一致）。 */
export function formatSessionTime(iso: string, now = new Date()): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (sameDay) return `${hh}:${mm}`;
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 按「今天 / 更早」分组，组内已由后端按 last_message_at desc 排好。 */
export function groupSessions(
  items: ConversationSummary[],
  now = new Date()
): { today: ConversationSummary[]; earlier: ConversationSummary[] } {
  const today: ConversationSummary[] = [];
  const earlier: ConversationSummary[] = [];
  for (const item of items) {
    const d = new Date(item.last_message_at);
    const isToday =
      !Number.isNaN(d.getTime()) &&
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    (isToday ? today : earlier).push(item);
  }
  return { today, earlier };
}
