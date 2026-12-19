/**
 * 输入区：3px 墨规引文形态，无边框无底色。
 * 发送键位保留 Cmd/Ctrl+Enter——中文候选框展开时 Enter 用于上屏，
 * 改成 Enter 发送会误发半句（§15-C 的同类理由）。
 *
 * 首轮 JD 截图附件（v3 导航定稿后从右侧 aside 迁入）：粘贴/拖放图片在
 * textarea 上方显示为附件 chip，与 1.x 表单页 JdImageUploader 同能力、
 * 但只保留「粘贴 + 拖放 + chip 移除」的最小交互，不搬整套工具条。
 *
 * 建议短语（DESIGN §M17）：常驻三枚 chip，点击只把短语填进输入框并聚焦，
 * 由用户在输入框里按发送键确认提交（不直接发出、不扣分）。
 * 理由：生成动作会扣积分（话术 1 / 匹配 5），点击即扣等于替用户下单；
 * 输入框下方会按当前文本匹配短语单价给出「发送将消耗 N 积分」预告。
 * 缺岗位时匹配 chip 保留可聚焦但以 aria-disabled 标记，点击给出提示而非静默失败。
 *
 * 排队发送：Agent 回复期间（streaming）输入框仍可编辑，按发送键把消息放进
 * 待发送队列（页面负责在本轮结束后按顺序发出）；期间同时保留「停止」键。
 *
 * 输入区高度可拖拽：顶部细把手向下/上拖调整输入框高度（72–480px，
 * 受视口高度约束），双击恢复默认，键盘 ↑/↓ 微调；高度写入 localStorage
 * 供下次沿用，保持「输入区可自定义」且不影响消息区 flex 自适应。
 *
 * 三枚随会话进度轮换（N-30）：派生规则见 suggestions.ts，本组件不判定。
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Send, Square, X } from "lucide-react";
import { useTranslations } from "@/i18n/compat/client";
import {
  ALLOWED_JD_IMAGE_MIME,
  checkJdImageCapacity,
  estimateDataUrlBytes,
  imageFileToDataUrl,
  validateJdImage,
  type JdImageItem,
} from "@/lib/jdImages";
import { nextSuggestions, type UsedActions } from "./suggestions";
import type { QueuedMessage } from "./types";

const COMPOSER_HEIGHT_KEY = "jdmatch.composer.height";
const COMPOSER_DEFAULT_HEIGHT = 112;
const COMPOSER_MIN_HEIGHT = 72;
const COMPOSER_MAX_HEIGHT = 480;

/** 输入区高度夹在 [最小, min(最大, 视口 55%)]，避免小屏下把消息区挤没。 */
function clampComposerHeight(value: number): number {
  const viewportCap =
    typeof window !== "undefined" && window.innerHeight > 0
      ? Math.min(COMPOSER_MAX_HEIGHT, Math.round(window.innerHeight * 0.55))
      : COMPOSER_MAX_HEIGHT;
  return Math.round(
    Math.min(
      Math.max(value, COMPOSER_MIN_HEIGHT),
      Math.max(COMPOSER_MIN_HEIGHT, viewportCap)
    )
  );
}

/** 读取上次保存的高度；对话页在登录态确认后才挂载本组件（无需等待挂载），
 *  直接懒初始化可避免首帧闪一下默认高度；存储不可用 / 无记录用默认值。 */
function readStoredHeight(): number {
  if (typeof window === "undefined") return COMPOSER_DEFAULT_HEIGHT;
  try {
    const raw = window.localStorage.getItem(COMPOSER_HEIGHT_KEY);
    const parsed = raw ? Number(raw) : Number.NaN;
    return Number.isFinite(parsed)
      ? clampComposerHeight(parsed)
      : COMPOSER_DEFAULT_HEIGHT;
  } catch {
    return COMPOSER_DEFAULT_HEIGHT;
  }
}

interface ComposerDockProps {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  streaming: boolean;
  /** 当前会话是否已绑定岗位：匹配短语依赖 JD，未绑定时标记为不可用。 */
  jobBound: boolean;
  /** 本会话已完成动作（生成类），供建议轮换使用。 */
  usedActions: UsedActions;
  /** 首轮 JD 截图附件（仅 jobId="new" 时可用）。 */
  jdImages: JdImageItem[];
  onJdImagesChange: (images: JdImageItem[]) => void;
  /**
   * 点击建议短语：把短语与实际依赖条件上报编排层，由编排层写入输入框
   * （组件不直接改 value，保持受控）；费用已在 chip 上标注，发送即确认。
   */
  onSuggestion: (phrase: string, requiresJob: boolean) => void;
  /** 等待本轮 Agent 回复结束后依次发出的消息队列。 */
  queue: QueuedMessage[];
  onRemoveQueued: (id: string) => void;
}

export function ComposerDock({
  value,
  onChange,
  onSend,
  onStop,
  streaming,
  jobBound,
  usedActions,
  jdImages,
  onJdImagesChange,
  onSuggestion,
  queue,
  onRemoveQueued,
}: ComposerDockProps) {
  const t = useTranslations("conversation");
  const tJd = useTranslations("jobmatch");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    currentHeight: number;
  } | null>(null);
  const [inputHeight, setInputHeight] = useState(readStoredHeight);
  const suggestions = nextSuggestions(usedActions);
  // 首轮（未绑岗位）才接受 JD 截图；绑定后附件清空、不再可贴。
  const attachmentsEnabled = !jobBound && !streaming;
  // 当前输入恰好是带单价的建议短语：发送前在提示行预告消耗（替代旧弹窗确认）。
  const trimmedValue = value.trim();
  const paidSuggestion = suggestions.find(
    (suggestion) => t(suggestion.phraseKey) === trimmedValue && suggestion.fee > 0
  );

  const addFiles = useCallback(
    async (files: File[]) => {
      if (!attachmentsEnabled || files.length === 0) return;
      const items: JdImageItem[] = [];
      for (const file of files) {
        if (
          file.type &&
          !(ALLOWED_JD_IMAGE_MIME as readonly string[]).includes(file.type)
        ) {
          continue;
        }
        try {
          const dataUrl = await imageFileToDataUrl(file);
          const checked = validateJdImage(dataUrl);
          if (!checked.ok) continue;
          items.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            dataUrl,
            name: file.name || "pasted-image",
            source: file.name ? "file" : "paste",
          });
        } catch {
          /* 单张失败不影响其余 */
        }
      }
      if (items.length === 0) return;
      const capacity = checkJdImageCapacity(
        jdImages.map((item) => estimateDataUrlBytes(item.dataUrl)),
        items.map((item) => estimateDataUrlBytes(item.dataUrl))
      );
      if (!capacity.ok) return;
      onJdImagesChange([...jdImages, ...items]);
    },
    [attachmentsEnabled, jdImages, onJdImagesChange]
  );

  const persistHeight = useCallback((value: number) => {
    try {
      window.localStorage.setItem(COMPOSER_HEIGHT_KEY, String(value));
    } catch {
      /* 忽略写入失败 */
    }
  }, []);

  const commitHeight = useCallback(
    (value: number) => {
      const next = clampComposerHeight(value);
      setInputHeight(next);
      persistHeight(next);
    },
    [persistHeight]
  );

  const handleResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const startHeight = clampComposerHeight(inputHeight);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
      currentHeight: startHeight,
    };
  };

  const handleResizeMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    // 向上拖 = 变高（clientY 减小，高度增加）
    const next = clampComposerHeight(
      drag.startHeight - (event.clientY - drag.startY)
    );
    drag.currentHeight = next;
    setInputHeight(next);
  };

  const handleResizeEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    persistHeight(drag.currentHeight);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleResizeKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 16;
    let next: number | null = null;
    if (event.key === "ArrowUp") next = inputHeight + step;
    else if (event.key === "ArrowDown") next = inputHeight - step;
    else if (event.key === "Home") next = COMPOSER_DEFAULT_HEIGHT;
    if (next === null) return;
    event.preventDefault();
    commitHeight(next);
  };

  // 粘贴监听：聚焦输入区后 Ctrl/⌘+V 接住纯图片粘贴；混合文本/图片粘贴交还浏览器。
  useEffect(() => {
    if (!attachmentsEnabled) return;
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      let hasText = false;
      for (const item of items) {
        if (item.kind === "string" && item.type === "text/plain") hasText = true;
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length === 0 || hasText) return;
      const active = document.activeElement;
      const inside =
        active === textareaRef.current ||
        textareaRef.current?.contains(active);
      if (!inside) return;
      event.preventDefault();
      void addFiles(files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [addFiles, attachmentsEnabled]);

  return (
    <div className="border-t border-line-strong bg-paper px-7 pb-4 pt-1">
      {/* 顶部拖拽把手：上下拖动调整输入区高度；双击恢复默认；键盘 ↑/↓ 微调 */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={t("composerResize")}
        aria-valuemin={COMPOSER_MIN_HEIGHT}
        aria-valuemax={COMPOSER_MAX_HEIGHT}
        aria-valuenow={Math.round(inputHeight)}
        tabIndex={0}
        title={t("composerResize")}
        onPointerDown={handleResizeStart}
        onPointerMove={handleResizeMove}
        onPointerUp={handleResizeEnd}
        onPointerCancel={handleResizeEnd}
        onKeyDown={handleResizeKey}
        onDoubleClick={() => commitHeight(COMPOSER_DEFAULT_HEIGHT)}
        className="group -mx-7 flex h-4 cursor-row-resize touch-none select-none items-center justify-center focus-visible:outline-none"
      >
        <span
          className="h-[3px] w-10 rounded-full bg-line-strong transition-colors group-hover:bg-cobalt group-focus-visible:bg-cobalt"
          aria-hidden
        />
      </div>
      {/* 与手稿区同一左缘 / 同宽（全宽），对话输入区与正文列对齐 */}
      <div className="w-full">
      <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
        <span className="eb-zh text-[10px] text-xai-mute">{t("suggestLabel")}</span>
        {suggestions.map((suggestion) => {
          const blocked = suggestion.requiresJob && !jobBound;
          return (
            <button
              key={suggestion.phraseKey}
              type="button"
              aria-disabled={blocked}
              title={blocked ? t("suggestNeedJd") : undefined}
              onClick={() => {
                onSuggestion(
                  t(suggestion.phraseKey),
                  suggestion.requiresJob
                );
                // 填入后把焦点交还输入框、光标落到末尾，方便直接编辑或按发送确认
                requestAnimationFrame(() => {
                  const el = textareaRef.current;
                  if (!el) return;
                  el.focus();
                  el.setSelectionRange(el.value.length, el.value.length);
                });
              }}
              className={`eb-zh rounded-md border border-line-strong bg-paper text-ink px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt ${
                blocked
                  ? "cursor-not-allowed opacity-50"
                  : "hover:border-cobalt hover:text-cobalt"
              }`}
            >
              {t(suggestion.phraseKey)}
              <span className="ml-1 opacity-60">
                {t("suggestFee", { count: suggestion.fee })}
              </span>
            </button>
          );
        })}
      </div>

      {/* 首轮 JD 截图附件 chip */}
      {jdImages.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {jdImages.map((item) => (
            <div
              key={item.id}
              className="relative h-12 w-12 shrink-0 overflow-hidden rounded-md border border-line-strong bg-paper"
            >
              <img
                src={item.dataUrl}
                alt={item.name}
                className="h-full w-full object-cover"
              />
              <button
                type="button"
                onClick={() =>
                  onJdImagesChange(jdImages.filter((i) => i.id !== item.id))
                }
                disabled={streaming}
                aria-label={tJd("jdImagesRemove")}
                className="absolute right-0.5 top-0.5 flex h-[16px] w-[16px] items-center justify-center rounded-full bg-ink text-paper hover:bg-danger disabled:cursor-not-allowed"
              >
                <X className="h-2.5 w-2.5" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 待发送队列：Agent 回复期间提交的消息在这里等待，按序自动发出，可单独移除 */}
      {queue.length > 0 && (
        <div
          className="mb-2 rounded-[10px] border border-dashed border-line-strong bg-paper-2 px-3 py-2"
          aria-label={t("queueLabel", { count: queue.length })}
        >
          <p className="eb-zh mb-1.5 text-[10px] text-xai-mute">
            {t("queueLabel", { count: queue.length })}
          </p>
          <ul className="flex flex-col gap-1">
            {queue.map((item, index) => (
              <li
                key={item.id}
                className="flex items-start gap-2 rounded-md border border-line bg-paper px-2 py-1 text-[12px] leading-snug text-ink"
              >
                <span className="mt-px shrink-0 text-[10px] tabular-nums text-cobalt">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {item.content}
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveQueued(item.id)}
                  aria-label={t("queueRemove")}
                  title={t("queueRemove")}
                  className="mt-px shrink-0 rounded p-0.5 text-ink-3 transition-colors hover:bg-ink hover:text-paper focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 输入盒（样张 .composer-in）：白底 + 1px 边 + 10px 圆角，聚焦时钴蓝边环。
          留足 96px 最小高度，避免输入区被压成一条细缝。 */}
      <div
        className="flex items-end gap-2 rounded-[10px] border border-line-strong bg-paper p-2 pl-3 transition-colors focus-within:border-cobalt focus-within:ring-1 focus-within:ring-cobalt"
        onDragOver={(event) => {
          if (!attachmentsEnabled) return;
          event.preventDefault();
        }}
        onDrop={(event) => {
          if (!attachmentsEnabled) return;
          event.preventDefault();
          void addFiles(Array.from(event.dataTransfer.files));
        }}
      >
        <textarea
          ref={textareaRef}
          rows={3}
          className="w-full min-w-0 flex-1 resize-none bg-transparent px-1 py-1 text-[14px] leading-relaxed text-ink outline-none placeholder:text-ink-3"
          style={{ height: inputHeight }}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              onSend();
            }
          }}
          placeholder={t("inputPlaceholder")}
          aria-label={t("inputPlaceholder")}
        />
        {streaming && (
          <button
            type="button"
            onClick={onStop}
            className="pp-btn pp-btn--ghost mb-0.5 flex h-9 shrink-0 items-center gap-1.5 px-3 text-[12px]"
            aria-label={t("stop")}
          >
            <Square size={13} aria-hidden />
            {t("stop")}
          </button>
        )}
        {(!streaming || value.trim()) && (
          <button
            type="button"
            onClick={onSend}
            disabled={!value.trim()}
            className={`pp-btn ${streaming ? "pp-btn--ghost" : "pp-btn--punch"} mb-0.5 flex h-9 shrink-0 items-center gap-1.5 px-3 text-[12px] disabled:opacity-50`}
            aria-label={streaming ? t("queueSend") : t("send")}
          >
            <Send size={13} aria-hidden />
            {streaming ? t("queueSend") : t("send")}
          </button>
        )}
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-1 text-[10px] text-xai-mute">
        <span>{t("sendHint")}</span>
        {paidSuggestion && (
          <span className="eb-zh text-cobalt">
            {t("suggestCostHint", { count: paidSuggestion.fee })}
          </span>
        )}
        {streaming && (
          <span className="eb-zh text-cobalt">{t("queueHint")}</span>
        )}
      </p>
      </div>
    </div>
  );
}
