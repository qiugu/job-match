/**
 * 记忆与偏好抽屉（页头「记忆与偏好」按钮触发）。
 *
 * 两块内容：
 * 1. 我的记忆：自由文本「一句话一条」的长期记忆，承载长尾要求（如「不要用
 *    感叹号」「只考虑远程岗位」）。用户在对话里说「记住…」由 Agent 写入，
 *    也可在这里手动添加、编辑或删除；生成话术与匹配简历时自动遵守。
 * 2. 常用设置：结构化偏好（语气 / 称呼 / 字数上限 / 默认简历），程序可直接
 *    判断的少数项走字段，默认简历用于选简历兜底。
 *
 * 布局以「输入时仍能看到全部记忆」为约束：
 * - 头部固定；记忆区占满剩余高度，列表独立滚动，添加区常驻记忆区底部；
 * - 添加框独占整行（不再和按钮并排把输入框挤窄），字数计数与「添加」按钮同处
 *   底部操作条；Enter 提交 / Shift+Enter 换行，点击添加后焦点留在输入框；
 * - 常用设置直接展示在抽屉底部（独立滚动区），位于记忆列表之下，不折叠。
 *
 * 与 ContextInspector 同构（absolute right-0，不占布局）。
 */
import { useEffect, useRef, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "@/i18n/compat/client";
import type { UserMemory, UserPreferences } from "@/lib/jobmatch";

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
  /** 长期记忆列表与增删状态 */
  memories: UserMemory[];
  memoriesLoading: boolean;
  memoriesError: boolean;
  memoryDraft: string;
  memoryLimit: number;
  memoryMaxChars: number;
  memorySaving: boolean;
  onMemoryDraftChange: (v: string) => void;
  onAddMemory: () => void;
  onDeleteMemory: (id: string) => void;
  /** 保存编辑：返回 true 表示成功，由页面负责更新列表与提示 */
  onUpdateMemory: (id: string, content: string) => Promise<boolean>;
}

const inputStyle: React.CSSProperties = {
  borderColor: "var(--line-strong)",
  background: "var(--pp-card)",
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
  memories,
  memoriesLoading,
  memoriesError,
  memoryDraft,
  memoryLimit,
  memoryMaxChars,
  memorySaving,
  onMemoryDraftChange,
  onAddMemory,
  onDeleteMemory,
  onUpdateMemory,
}: PreferencesDrawerProps) {
  const t = useTranslations("conversation");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  // 行内编辑：同一时间只编辑一条记忆
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  const autoGrow = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  };

  // 输入框随内容增高（封顶约 5 行）：长记忆能看全，又不会把上方列表挤没
  useEffect(() => {
    const el = textareaRef.current;
    if (el) autoGrow(el);
  }, [memoryDraft, open]);

  // 抽屉关闭时父组件会更换 key 触发重新挂载，行内编辑态随之回到初始值；
  // 正在编辑的条目被删除 / 刷新掉时，editingMemory 自然变为 null（不可保存）。
  if (!open) return null;

  const trimmed = memoryDraft.trim();
  const atLimit = memories.length >= memoryLimit;
  const canAdd = trimmed.length > 0 && !memorySaving && !atLimit;

  const editingMemory = memories.find((m) => m.id === editingId) ?? null;
  const editTrimmed = editDraft.trim();
  const canSaveEdit =
    editingMemory !== null &&
    editTrimmed.length > 0 &&
    editTrimmed !== editingMemory.content &&
    !editSaving;

  const startEdit = (memory: UserMemory) => {
    setEditingId(memory.id);
    setEditDraft(memory.content);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft("");
  };

  const submitEdit = async () => {
    if (!editingMemory || editSaving || !editTrimmed) return;
    // 内容没改直接退出，不发请求
    if (editTrimmed === editingMemory.content) {
      cancelEdit();
      return;
    }
    setEditSaving(true);
    try {
      const ok = await onUpdateMemory(editingMemory.id, editTrimmed);
      if (ok) cancelEdit();
    } finally {
      setEditSaving(false);
    }
  };

  return (
    <aside
      className="absolute inset-y-0 right-0 z-40 flex w-[min(420px,94vw)] flex-col border-l border-line bg-ppcard shadow-[-8px_0_24px_rgba(0,0,0,0.08)]"
      aria-label={t("preferences")}
    >
      {/* 固定头部 */}
      <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3.5">
        <h2 className="text-[15px] font-semibold">{t("preferences")}</h2>
        <button
          type="button"
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-lg border border-line text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
          aria-label={t("close")}
        >
          ×
        </button>
      </div>

      {/* 记忆区：占满剩余高度，列表独立滚动，添加区常驻底部 */}
      <section className="flex min-h-0 flex-1 flex-col">
        <div className="shrink-0 px-4 pb-2 pt-3">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-[13px] font-semibold text-ink">{t("memoriesTitle")}</h3>
            <span
              className="text-[10.5px] tabular-nums text-xai-mute"
              title={t("memoryLimitHint", { limit: memoryLimit, maxChars: memoryMaxChars })}
            >
              {memories.length} / {memoryLimit}
            </span>
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-xai-mute">
            {t("memoriesHint")}
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-2">
          {memoriesError && memories.length === 0 ? (
            <p className="flex min-h-[120px] items-center justify-center px-3 text-center text-[12px] leading-relaxed text-danger">
              {t("memoryLoadFailed")}
            </p>
          ) : memoriesLoading && memories.length === 0 ? (
            <p className="flex min-h-[120px] items-center justify-center text-[12px] text-xai-mute">
              {t("memoryLoading")}
            </p>
          ) : memories.length === 0 ? (
            <p className="flex min-h-[120px] items-center justify-center rounded-xl border border-line bg-paper-2/30 px-4 text-center text-[12px] leading-relaxed text-xai-mute">
              {t("memoryEmpty")}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {memories.map((memory, index) => {
                const isEditing = memory.id === editingId;
                return (
                  <li
                    key={memory.id}
                    className={
                      isEditing
                        ? "rounded-lg border border-cobalt bg-paper-2/40 px-2.5 py-2 text-[12.5px] leading-snug"
                        : "group flex items-start gap-2 rounded-lg border border-line bg-paper-2/40 px-2.5 py-2 text-[12.5px] leading-snug"
                    }
                  >
                    {isEditing ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void submitEdit();
                        }}
                      >
                        <div className="flex items-start gap-2">
                          <span
                            className="mt-1.5 w-4 shrink-0 select-none text-right text-[11px] tabular-nums text-xai-mute"
                            aria-hidden
                          >
                            {index + 1}
                          </span>
                          <textarea
                            ref={(el) => {
                              if (!el || document.activeElement === el) return;
                              el.focus();
                              const end = el.value.length;
                              el.setSelectionRange(end, end);
                              autoGrow(el);
                            }}
                            rows={2}
                            className="block max-h-[132px] min-w-0 flex-1 resize-none overflow-y-auto rounded-lg border p-2 text-[12.5px] leading-relaxed focus-visible:border-cobalt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/15"
                            style={inputStyle}
                            value={editDraft}
                            maxLength={memoryMaxChars}
                            onChange={(e) => {
                              setEditDraft(e.target.value);
                              autoGrow(e.target);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                e.preventDefault();
                                cancelEdit();
                                return;
                              }
                              // Enter 保存；Shift+Enter 换行；输入法组合态下的 Enter 交给输入法
                              if (
                                e.key === "Enter" &&
                                !e.shiftKey &&
                                !e.nativeEvent.isComposing &&
                                e.keyCode !== 229
                              ) {
                                e.preventDefault();
                                if (canSaveEdit) void submitEdit();
                              }
                            }}
                            aria-label={t("memoryEditLabel")}
                          />
                        </div>
                        <div className="mt-1.5 flex items-center justify-between gap-2 pl-6">
                          <span className="text-[10.5px] tabular-nums text-xai-mute">
                            {editDraft.length} / {memoryMaxChars}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={cancelEdit}
                              disabled={editSaving}
                              className="inline-flex h-7 items-center rounded-md border border-line px-2 text-[11.5px] text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
                            >
                              {t("cancel")}
                            </button>
                            <button
                              type="submit"
                              disabled={!canSaveEdit}
                              className="inline-flex h-7 items-center rounded-md bg-cobalt px-2.5 text-[11.5px] font-medium text-paper transition-colors hover:bg-cobalt-deep disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
                            >
                              {editSaving ? t("memoryEditSaving") : t("save")}
                            </button>
                          </div>
                        </div>
                      </form>
                    ) : (
                      <>
                        <span
                          className="mt-0.5 w-4 shrink-0 select-none text-right text-[11px] tabular-nums text-xai-mute"
                          aria-hidden
                        >
                          {index + 1}
                        </span>
                        <span className="min-w-0 flex-1 break-words">
                          {memory.content}
                          {memory.source === "agent" && (
                            <span className="ml-1.5 inline-block rounded-md bg-paper-2 px-1.5 py-0.5 align-middle text-[10.5px] leading-tight text-ink-3">
                              {t("memoryFromAgent")}
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => startEdit(memory)}
                          className="mt-0.5 shrink-0 rounded p-1 text-ink-3 opacity-60 transition-colors hover:bg-paper-2 hover:text-cobalt group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
                          aria-label={t("memoryEdit")}
                          title={t("memoryEdit")}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteMemory(memory.id)}
                          className="mt-0.5 shrink-0 rounded p-1 text-ink-3 opacity-60 transition-colors hover:bg-paper-2 hover:text-danger group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
                          aria-label={t("memoryDelete")}
                          title={t("memoryDelete")}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* 添加区：textarea 独占整行 + 底部操作条（计数 / 添加按钮） */}
        <form
          className="shrink-0 border-t border-line bg-ppcard px-4 pb-3 pt-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (canAdd) onAddMemory();
          }}
        >
          <textarea
            ref={textareaRef}
            rows={2}
            className="block max-h-[132px] w-full resize-none overflow-y-auto rounded-lg border p-2.5 text-[13px] leading-relaxed focus-visible:border-cobalt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/15 disabled:cursor-not-allowed disabled:opacity-60"
            style={inputStyle}
            value={memoryDraft}
            maxLength={memoryMaxChars}
            disabled={atLimit}
            onChange={(e) => onMemoryDraftChange(e.target.value)}
            onKeyDown={(e) => {
              // Enter 提交；Shift+Enter 换行；输入法组合态下的 Enter 交给输入法
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                if (canAdd) onAddMemory();
              }
            }}
            placeholder={t("memoryPlaceholder")}
            aria-label={t("memoryInputLabel")}
          />
          <div className="mt-1.5 flex items-center justify-between gap-2">
            {atLimit ? (
              <span className="text-[10.5px] leading-snug text-danger">
                {t("memoryFull", { limit: memoryLimit })}
              </span>
            ) : (
              <span className="text-[10.5px] tabular-nums text-xai-mute">
                {memoryDraft.length} / {memoryMaxChars}
              </span>
            )}
            <button
              type="submit"
              disabled={!canAdd}
              // 点击后不抢焦点，便于连续添加多条记忆
              onMouseDown={(e) => e.preventDefault()}
              className="inline-flex h-8 min-w-[68px] shrink-0 items-center justify-center gap-1 rounded-lg bg-cobalt px-3 text-[12px] font-medium text-paper transition-colors hover:bg-cobalt-deep disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              {memorySaving ? t("memorySaving") : t("memoryAdd")}
            </button>
          </div>
        </form>
      </section>

      {/* 常用设置：结构化偏好（少数需要程序判断的项），始终直接展示 */}
      <section
        className="max-h-[42vh] shrink-0 overflow-y-auto border-t border-line px-4 pb-4 pt-3"
        aria-label={t("quickSettings")}
      >
        <h3 className="eb-zh mb-2 text-[13px] font-semibold">{t("quickSettings")}</h3>
        <div className="space-y-3">
          <label className="block text-sm">
            <span className="eb-zh">{t("tone")}</span>
            <select
              className="mt-1 w-full rounded-lg border p-2 text-sm focus-visible:border-cobalt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/15"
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
              className="mt-1 w-full rounded-lg border p-2 text-sm focus-visible:border-cobalt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/15"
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
              className="mt-1 w-full rounded-lg border p-2 text-sm focus-visible:border-cobalt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/15"
              style={inputStyle}
              value={lengthDraft}
              onChange={(e) => onLengthChange(e.target.value)}
              placeholder={t("none")}
            />
          </label>
          <label className="block text-sm">
            <span className="eb-zh">{t("defaultResume")}</span>
            <select
              className="mt-1 w-full rounded-lg border p-2 text-sm focus-visible:border-cobalt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/15"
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
            className="inline-flex h-9 w-full items-center justify-center rounded-lg bg-cobalt text-[13px] font-medium text-paper transition-colors hover:bg-cobalt-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
            onClick={onSave}
          >
            {t("save")}
          </button>
          <p className="text-[11.5px] text-xai-mute">
            {preferences?.updated_at
              ? `${t("saved")} · ${preferences.updated_at}`
              : t("prefsHint")}
          </p>
        </div>
      </section>
    </aside>
  );
}
