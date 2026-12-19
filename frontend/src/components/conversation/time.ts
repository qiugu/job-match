/**
 * 对话消息时间展示工具。
 *
 * 时区口径：后端 `conversation_messages.created_at` 是 naive UTC（序列化为
 * `2026-12-18T14:07:03.213733`，不带时区后缀）。直接 `new Date(iso)` 会被浏览器
 * 当成当地时间、整体偏 8 小时，因此无后缀字符串必须先补 `Z` 再转本地时区。
 *
 * 展示规则：当天只显示 HH:mm；同年显示 M月D日 HH:mm；跨年补年份。
 */

/** 把后端返回的时间字符串解析为 Date（无时区后缀按 UTC 处理）。 */
export function parseServerTime(iso?: string): Date | null {
  if (!iso) return null;
  let raw = iso.trim();
  if (!raw) return null;
  if (!/[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw)) {
    raw = `${raw.replace(" ", "T")}Z`;
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 格式化为本地时间；同一天省略日期，避免每轮都重复「今天」。 */
export function formatMessageTime(
  iso: string | undefined,
  locale: string,
  now: Date = new Date()
): string {
  const date = parseServerTime(iso);
  if (!date) return "";
  const tag = locale.startsWith("zh") ? "zh-CN" : "en-US";
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const sameYear = date.getFullYear() === now.getFullYear();
  const options: Intl.DateTimeFormatOptions = sameDay
    ? { hour: "2-digit", minute: "2-digit", hour12: false }
    : sameYear
      ? { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }
      : {
          year: "numeric",
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        };
  return new Intl.DateTimeFormat(tag, options).format(date);
}

/** 两个时间点之间的毫秒差（结束早于开始或任一缺失返回 null）。 */
export function elapsedMs(startIso?: string, endIso?: string): number | null {
  const start = parseServerTime(startIso);
  const end = parseServerTime(endIso);
  if (!start || !end) return null;
  const diff = end.getTime() - start.getTime();
  return diff >= 0 ? diff : null;
}

/**
 * 格式化回复耗时：不足 1 分钟保留一位小数秒（6.4 秒 / 6.4s），
 * 超过 1 分钟显示「1 分 5 秒 / 1m 5s」。无效值返回空串。
 */
export function formatDuration(ms: number, locale: string): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const seconds = ms / 1000;
  const zh = locale.startsWith("zh");
  if (seconds < 60) {
    const value = (seconds > 0 && seconds < 0.05 ? 0.1 : seconds).toFixed(1);
    return zh ? `${value} 秒` : `${value}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return zh ? `${minutes} 分 ${rest} 秒` : `${minutes}m ${rest}s`;
}
