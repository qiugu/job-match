/**
 * 产物白卡（去气泡化的核心）：标题行 + 元信息头（体裁/字数/扣费）+ 正文。
 * 断连两分支：有片段 → 「片段已保存 · 不退」；无片段 → 「已退还」。
 *
 * 复制按钮：弱化为低对比文字按钮（静默态墨灰、悬停墨色），避免抢产物正文的注意力。
 * 视觉：1px 细线 + 12px 圆角的干净纸白卡，不再使用粗墨边与硬偏移阴影。
 */
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { useTranslations } from "@/i18n/compat/client";
import type { Deliverable as DeliverableData } from "./types";
import { useRevealText } from "./useRevealText";

interface DeliverableProps {
  data: DeliverableData;
  onCopy?: () => void;
  /**
   * 本页在线发起的轮次：正文按可读速度平滑展开（见 useRevealText）。
   * 历史轮次不传，直接整段显示。
   */
  reveal?: boolean;
}

export function Deliverable({ data, onCopy, reveal = false }: DeliverableProps) {
  const t = useTranslations("conversation");
  const [copied, setCopied] = useState(false);
  const { text, typing } = useRevealText(data.content, reveal);
  if (!data.content && !data.pending) return null;

  // 字数按「已露出」计数：流式期间与屏幕上的文字一致，不会先跳成全文长度
  const chars = text.length;
  const actionLabel =
    data.action === "cover_letter"
      ? t("actionCoverLetter")
      : data.action === "match"
        ? t("actionMatch")
        : t("actionFinal");
  const handleCopy = () => {
    onCopy?.();
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <article className="mb-2 rounded-xl border border-line bg-ppcard p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <header className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line pb-2 text-[11px] text-xai-mute">
        <span className="font-medium text-ink-2">{actionLabel}</span>
        <span className="tabular-nums">{chars} {t("charUnit")}</span>
        <span className="tabular-nums">
          {data.cost > 0 ? `${data.cost} ${t("creditsUnit")}` : t("free")}
        </span>
        {data.remainingCredits !== undefined && (
          <span className="tabular-nums">{t("remaining")} {data.remainingCredits}</span>
        )}
        {onCopy && data.content && (
          <button
            type="button"
            onClick={handleCopy}
            className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-xai-mute transition-colors hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
          >
            {copied ? (
              <Check className="size-3" aria-hidden />
            ) : (
              <Copy className="size-3" aria-hidden />
            )}
            {copied ? t("copied") : t("copy")}
          </button>
        )}
      </header>
      <p className="whitespace-pre-wrap text-[13.5px] leading-7 text-ink">{text}</p>
      {(data.pending || typing) && (
        <span
          className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-ink-3 align-middle"
          aria-hidden
        />
      )}
      {data.interrupted && (
        <p className="mt-2.5 border-t border-line pt-2 text-[11.5px] text-xai-mute">
          {t("interruptedRefundHint")}
        </p>
      )}
    </article>
  );
}
