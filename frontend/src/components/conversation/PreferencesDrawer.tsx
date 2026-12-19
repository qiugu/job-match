/**
 * 偏好设置抽屉（页头「偏好」按钮触发）。
 *
 * 原实现在 ConversationShell 右侧 aside 里与岗位下拉/JD 文本域挤在一起；
 * v3 导航定稿后 aside 整体移除（见 DESIGN §2.1），偏好设置改为独立右侧抽屉，
 * 与 ContextInspector 同构（absolute right-0，不占布局）。
 */
import { Sparkles } from "lucide-react";
import { useTranslations } from "@/i18n/compat/client";
import type { UserPreferences } from "@/lib/jobmatch";

interface ResumeOption {
  id: string;
  title: string;
}

export interface PreferencesDrawerProps {
  open: boolean;
  onClose: () => void;
  preferences: UserPreferences | null;
  toneDraft: string;
  salutationDraft: string;
  lengthDraft: string;
  defaultResumeDraft: string;
  resumeOptions: ResumeOption[];
  onToneChange: (v: string) => void;
  onSalutationChange: (v: string) => void;
  onLengthChange: (v: string) => void;
  onDefaultResumeChange: (v: string) => void;
  onSave: () => void;
}

const inputStyle: React.CSSProperties = {
  borderColor: "var(--line-strong)",
  background: "var(--paper)",
  color: "var(--ink)",
};

export function PreferencesDrawer({
  open,
  onClose,
  preferences,
  toneDraft,
  salutationDraft,
  lengthDraft,
  defaultResumeDraft,
  resumeOptions,
  onToneChange,
  onSalutationChange,
  onLengthChange,
  onDefaultResumeChange,
  onSave,
}: PreferencesDrawerProps) {
  const t = useTranslations("conversation");
  if (!open) return null;

  return (
    <aside
      className="absolute inset-y-0 right-0 z-40 w-[min(360px,92vw)] overflow-y-auto border-l-2 border-ink bg-ppcard p-4 shadow-[-4px_0_0_rgba(0,0,0,0.08)]"
      aria-label={t("preferences")}
    >
      <div className="mb-4 flex items-center justify-between">
        <h2 className="flex items-center gap-1.5 text-[14px] font-semibold">
          <Sparkles className="h-4 w-4" />
          {t("preferences")}
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="size-7 rounded border border-line text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
          aria-label={t("close")}
        >
          ×
        </button>
      </div>

      <div className="space-y-3">
        <label className="block text-sm">
          <span className="eb-zh">{t("tone")}</span>
          <select
            className="mt-1 w-full rounded-lg border p-2 text-sm"
            style={inputStyle}
            value={toneDraft}
            onChange={(e) => onToneChange(e.target.value)}
          >
            <option value="formal">{t("toneFormal")}</option>
            <option value="friendly">{t("toneFriendly")}</option>
            <option value="concise">{t("toneConcise")}</option>
          </select>
        </label>
        <label className="block text-sm">
          <span className="eb-zh">{t("salutation")}</span>
          <input
            className="mt-1 w-full rounded-lg border p-2 text-sm"
            style={inputStyle}
            value={salutationDraft}
            onChange={(e) => onSalutationChange(e.target.value)}
          />
        </label>
        <label className="block text-sm">
          <span className="eb-zh">{t("maxLength")}</span>
          <input
            type="number"
            min={30}
            max={2000}
            className="mt-1 w-full rounded-lg border p-2 text-sm"
            style={inputStyle}
            value={lengthDraft}
            onChange={(e) => onLengthChange(e.target.value)}
            placeholder={t("none")}
          />
        </label>
        <label className="block text-sm">
          <span className="eb-zh">{t("defaultResume")}</span>
          <select
            className="mt-1 w-full rounded-lg border p-2 text-sm"
            style={inputStyle}
            value={defaultResumeDraft}
            onChange={(e) => onDefaultResumeChange(e.target.value)}
          >
            <option value="">{t("none")}</option>
            {resumeOptions.map((r) => (
              <option key={r.id} value={r.id}>{r.title}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="pp-btn pp-btn--punch h-9 w-full text-sm"
          onClick={onSave}
        >
          {t("save")}
        </button>
        <p className="text-xs opacity-60">
          {preferences?.updated_at ? `${t("saved")} · ${preferences.updated_at}` : t("clearConfirm")}
        </p>
      </div>
    </aside>
  );
}
