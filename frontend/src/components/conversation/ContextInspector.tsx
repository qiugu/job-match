/**
 * 上下文抽屉（§15-E）：只显示来源与剔除，不显示 system prompt 原文、工具 schema、
 * 模型名。未拿到 done.context 前只渲染静态说明，不伪装实时数据。
 */
import { useTranslations } from "@/i18n/compat/client";

interface ContextInspectorProps {
  open: boolean;
  onClose: () => void;
  /** 后端尚未下发上下文明细时为 null */
  context?: { l3: string[]; l2: string[]; l1: string[]; excluded: string[]; tokens?: number } | null;
}

export function ContextInspector({ open, onClose, context }: ContextInspectorProps) {
  const t = useTranslations("conversation");
  if (!open) return null;

  const groups = [
    { key: "l3", label: t("contextL3"), items: context?.l3 ?? [] },
    { key: "l2", label: t("contextL2"), items: context?.l2 ?? [] },
    { key: "l1", label: t("contextL1"), items: context?.l1 ?? [] },
  ];

  return (
    <aside
      className="absolute inset-y-0 right-0 z-40 w-[min(360px,92vw)] overflow-y-auto border-l-2 border-ink bg-ppcard p-4 shadow-[-4px_0_0_rgba(0,0,0,0.08)]"
      aria-label={t("contextTitle")}
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-[14px] font-semibold">{t("contextTitle")}</h2>
        <button
          type="button"
          onClick={onClose}
          className="size-7 rounded border border-line text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
          aria-label={t("close")}
        >
          ×
        </button>
      </div>

      {!context ? (
        <p className="text-[12px] text-xai-mute">{t("contextUnavailable")}</p>
      ) : (
        <>
          {groups.map((g) => (
            <section key={g.key} className="mb-4">
              <h3 className="eb-zh mb-1.5 text-[11px] text-ink-3">{g.label}</h3>
              <ul className="space-y-1 text-[12px] text-ink">
                {g.items.length === 0 ? (
                  <li className="text-xai-mute">{t("none")}</li>
                ) : (
                  g.items.map((item, i) => <li key={i}>{item}</li>)
                )}
              </ul>
            </section>
          ))}
          <section>
            <h3 className="eb-zh mb-1.5 text-[11px] text-ink-3">{t("contextExcluded")}</h3>
            <ul className="space-y-1 text-[12px] text-xai-mute">
              {(context.excluded ?? []).map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </section>
          {context.tokens !== undefined && (
            <p className="mt-4 border-t border-line pt-2 text-[11px] tabular-nums text-xai-mute">
              {t("contextTokens")} {context.tokens}
            </p>
          )}
        </>
      )}
    </aside>
  );
}
