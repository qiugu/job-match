/**
 * 确认带（M8）：生成即终点。
 *
 * 只承载「本轮产物之后」的动作入口（记一笔：已投递 / 重写话术）——
 * 复制按钮已由产物白卡标题行（Deliverable）提供，同一屏不再重复放第二个复制入口。
 *
 * 「记一笔：已投递」会推进状态且无 undo 接口，因此只作次级动作；
 * 匹配产物自带「预览简历 / 编辑简历」，不使用本组件。
 */
import { useTranslations } from "@/i18n/compat/client";

interface HandoffStripProps {
  action: string;
  onMarkApplied?: () => void;
  onRewrite?: () => void;
  onAccept?: () => void;
  onApply?: () => void;
  busy?: boolean;
}

export function HandoffStrip({
  action,
  onMarkApplied,
  onRewrite,
  onAccept,
  onApply,
  busy = false,
}: HandoffStripProps) {
  const t = useTranslations("conversation");
  const rest = [
    ...(onMarkApplied ? [{ key: "markApplied", run: onMarkApplied }] : []),
    ...(onRewrite ? [{ key: "rewrite", run: onRewrite }] : []),
    ...(onAccept ? [{ key: "accept", run: onAccept }] : []),
    ...(onApply ? [{ key: "apply", run: onApply }] : []),
  ];
  if (rest.length === 0) return null;

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      {rest.map((item) => (
        <button
          key={item.key}
          type="button"
          disabled={busy}
          onClick={item.run}
          className="inline-flex h-8 items-center rounded-lg border border-line bg-ppcard px-3 text-[12px] text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
        >
          {t(item.key)}
          {item.key === "rewrite" && action === "match" && (
            <span className="ml-1 text-[11px] text-xai-mute">1</span>
          )}
        </button>
      ))}
      <span className="text-[11.5px] text-xai-mute">{t("handoffHint")}</span>
    </div>
  );
}
