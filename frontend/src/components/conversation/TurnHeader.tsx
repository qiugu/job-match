/**
 * 轮次票头（挂在 Agent 回复区顶部，不再压着用户消息）：
 * 角色名 + 轮次 + 五格步数尺 + 状态标签（只读，状态由后端 transition 推进）。
 *
 * 归属理由：步数与状态描述的是 Agent 这一轮的执行，票头必须从属于回复方；
 * 此前票头排在用户引文之前，看起来像用户消息的抬头（角色混淆）。
 */
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { StepRuler } from "./StepRuler";
import { MAX_STEPS, type TurnStatus } from "./types";
import {
  elapsedMs,
  formatDuration,
  formatMessageTime,
  parseServerTime,
} from "./time";

interface TurnHeaderProps {
  number: number;
  used: number;
  status: TurnStatus;
  capped?: boolean;
  /** Agent 回复时间（ISO）；历史来自 assistant.created_at，在线取 done 时刻 */
  time?: string;
  /** 本轮用户消息时间（ISO）：用于计算回复耗时（在线取发送时刻，历史取 user.created_at） */
  startedAt?: string;
}

export function TurnHeader({
  number,
  used,
  status,
  capped = false,
  time,
  startedAt,
}: TurnHeaderProps) {
  const t = useTranslations("conversation");
  const locale = useLocale();
  const timeLabel = formatMessageTime(time, locale);
  const running = status === "running";
  // 回复耗时：完成后按 开始 → 回复时间 计算；运行中每 100ms 刷新「已用时」
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || !startedAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [running, startedAt]);
  const startDate = parseServerTime(startedAt);
  const durationMs: number | null = startDate
    ? running
      ? Math.max(0, now - startDate.getTime())
      : elapsedMs(startedAt, time)
    : null;
  const durationText =
    durationMs !== null ? formatDuration(durationMs, locale) : "";
  return (
    <header className="mb-2 flex flex-wrap items-center gap-2 border-b border-line pb-1.5">
      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ink">
        <span className="size-1.5 rounded-full bg-cobalt" aria-hidden />
        {t("assistantRole")}
      </span>
      <span className="text-[11px] tabular-nums text-xai-mute">
        {t("roundLabel", { n: number })}
      </span>
      {timeLabel && (
        <time dateTime={time} className="text-[11px] tabular-nums text-xai-mute">
          {timeLabel}
        </time>
      )}
      {durationText && (
        <span className="text-[11px] tabular-nums text-ink-3">
          {running
            ? t("elapsedRunning", { duration: durationText })
            : t("elapsed", { duration: durationText })}
        </span>
      )}
      {used < MAX_STEPS ? (
        <StepRuler used={used} capped={capped && used >= MAX_STEPS} />
      ) : (
        <span className="text-[10px] tabular-nums text-xai-mute">{used} 步</span>
      )}
      <span
        className={`eb-zh ml-auto rounded-full border px-2 py-0.5 text-[10px] ${
          status === "error" || capped
            ? "border-danger text-danger"
            : status === "awaiting"
              ? "border-butter text-ink"
              : "border-line text-xai-mute"
        }`}
      >
        {status === "running" && t("statusRunning")}
        {status === "awaiting" && t("statusAwaiting")}
        {status === "done" && t("statusDone")}
        {status === "capped" && t("statusCapped")}
        {status === "error" && t("statusError")}
        {status === "interrupted" && t("statusInterrupted")}
        {status === "offdomain" && t("statusOffdomain")}
      </span>
    </header>
  );
}
