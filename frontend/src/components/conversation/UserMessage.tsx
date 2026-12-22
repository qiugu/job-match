/**
 * 用户消息（每轮输入）：右对齐轻量气泡 + 角色标签「你」。
 *
 * 角色分离理由：此前用户原话与 Agent 产物同处一条左对齐灰字序列，
 * 阅读时无法一眼分清「谁说的」。改法：
 * - 用户侧 = 右对齐浅色气泡（paper-2 底、无重边框无硬阴影），
 *   与 Agent 的纸白产物卡形成位置与明暗的双重区分；
 * - Agent 侧 = 左对齐全宽正文区（TurnHeader 带角色名 + 工序单 + 产物卡）。
 *
 * 首轮常是整段 JD 粘贴：超过阈值时先折成 4 行，保留「展开 / 收起」，
 * 避免一条长输入把整屏对话顶走（折叠有明确阈值与入口，不是静默截断）。
 */
import { useState } from "react";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "@/i18n/compat/client";
import { formatMessageTime } from "./time";

const COLLAPSE_AT = 180;
const CLAMP_LINES = 4;

const clampStyle: React.CSSProperties = {
  display: "-webkit-box",
  WebkitLineClamp: CLAMP_LINES,
  WebkitBoxOrient: "vertical",
  overflow: "hidden",
};

export function UserMessage({ text, time }: { text: string; time?: string }) {
  const t = useTranslations("conversation");
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  const long =
    text.length > COLLAPSE_AT || text.split("\n").length > CLAMP_LINES;
  const timeLabel = formatMessageTime(time, locale);

  return (
    <div className="flex flex-col items-end">
      <div className="mb-1 flex items-center gap-2 text-[11px] text-xai-mute">
        <span>{t("userRole")}</span>
        {timeLabel && (
          <time dateTime={time} className="tabular-nums">
            {timeLabel}
          </time>
        )}
      </div>
      <div className="max-w-[min(82%,680px)] rounded-2xl rounded-tr-md bg-paper-2 px-4 py-2.5 text-ink">
        <p
          className={cn(
            "whitespace-pre-wrap break-words text-[13.5px] leading-relaxed"
          )}
          style={!expanded && long ? clampStyle : undefined}
        >
          {text}
        </p>
        {long && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-1.5 rounded text-[11px] text-ink-3 underline-offset-2 transition-colors hover:text-ink hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
          >
            {expanded ? t("collapse") : t("expand")}
          </button>
        )}
      </div>
    </div>
  );
}
