/**
 * 页面骨架（页头双态 + 手稿区 + composer）。
 *
 * 页头双态（§1.3）：无 job → 「新会话 / NO JOB BOUND」且上下文条整条不渲染；
 * 有 job → 岗位名 + 状态 + 轮数。状态点只读。
 * v3 中岗位 chip 从上下文条移除：会话即岗位，不提供页内换岗；
 * 右侧 aside 一并移除——会话列表/看板由 DashboardLayout 的 SessionSidebar 承载，
 * 岗位下拉 + JD 文本域是「被废除表单入口换皮肤搬回来」，设计稿明确禁止（§2.1）。
 *
 * 视觉：去装饰化的生产级 Agent 界面——纸色底、细线分隔、单一钴蓝强调，
 * 不用粗墨边 / 硬偏移阴影 / 徽章堆叠（详见 DESIGN §16.8）。
 */
import type { ReactNode } from "react";
import { Settings2 } from "lucide-react";
import { useTranslations } from "@/i18n/compat/client";

interface ConversationShellProps {
  jobBound: boolean;
  jobTitle: string;
  company: string;
  status: string;
  turnCount: number;
  costHint: string;
  onPreferences: () => void;
  onClear: () => void;
  onContext: () => void;
  children: ReactNode;
  composer: ReactNode;
  notice?: string;
}

export function ConversationShell({
  jobBound,
  jobTitle,
  company,
  status,
  turnCount,
  costHint,
  onPreferences,
  onClear,
  onContext,
  children,
  composer,
  notice,
}: ConversationShellProps) {
  const t = useTranslations("conversation");
  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-3 px-7 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[20px] font-semibold leading-tight tracking-tight text-ink">
            {jobBound ? jobTitle : t("newSessionTitle")}
          </h1>
          <p className="mt-1 truncate text-[12px] text-xai-mute">
            {jobBound
              ? `${company || t("noCompany")} · ${status} · ${t("turnCount", { count: turnCount })}`
              : t("noJobBound")}
          </p>
        </div>
        <span className="text-[11.5px] text-xai-mute">{costHint}</span>
        <button
          type="button"
          onClick={onContext}
          className="inline-flex h-8 items-center rounded-lg border border-line bg-ppcard px-3 text-[12px] text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
        >
          {t("contextTitle")}
        </button>
        <button
          type="button"
          onClick={onPreferences}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-ppcard px-3 text-[12px] text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
          aria-expanded={undefined}
        >
          <Settings2 className="size-3.5" />
          {t("preferences")}
        </button>
      </header>

      {jobBound && (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-7 pb-2 text-[11.5px] text-xai-mute">
          {t("contextBarLabel")}
          <button
            type="button"
            onClick={onClear}
            className="ml-auto text-[11.5px] text-ink-3 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
          >
            {t("clear")}
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">{children}</div>
      </div>

      {notice && (
        <p className="px-7 pb-1 text-[12px] text-ink-3">{notice}</p>
      )}
      {/* 顶部分割线由 ComposerDock 的拖拽把手自身绘制（线即把手命中区），此处不再重复描边 */}
      <div className="bg-paper">{composer}</div>
    </div>
  );
}
