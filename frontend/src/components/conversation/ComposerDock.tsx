/**
 * 输入区：3px 墨规引文形态，无边框无底色。
 * 发送键位保留 Cmd/Ctrl+Enter——中文候选框展开时 Enter 用于上屏，
 * 改成 Enter 发送会误发半句（§15-C 的同类理由）。
 *
 * 首轮 JD 截图附件（v3 导航定稿后从右侧 aside 迁入）：参考主流对话输入框
 * （ChatGPT / Claude / Gemini）的做法，附件与输入文字必须在**同一个输入盒**内——
 *   - 缩略图排（chip）贴在输入盒顶部、textarea 之上，和提示词同属一块底板，
 *     发送前一眼可见「图 + 文」是一条消息；
 *   - 输入盒底部工具条左侧是「添加图片」图标键（选图 / 打开文件选择），
 *     右侧仍是停止 / 发送，键位不变；
 *   - 粘贴（任意焦点在盒内）与拖放落在整个输入盒上（拖入时盒内墨蓝虚线浮层）；
 *   - 超限 / 类型 / 体积 / 加载失败在盒内就近报错，不再静默吞掉；
 *   - 首轮（未绑岗位）才接受 JD 截图：绑定岗位后按钮置灰，点击/拖入会说明原因。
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
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ImageIcon, ImagePlus, Loader2, Send, Square, X } from "lucide-react";
import { useTranslations } from "@/i18n/compat/client";
import {
  ALLOWED_JD_IMAGE_MIME,
  MAX_JD_IMAGES,
  checkJdImageCapacity,
  estimateDataUrlBytes,
  imageFileToDataUrl,
  validateJdImage,
  type JdImageItem,
  type JdImageRejectReason,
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

/** 每次粘贴 / 选择 / 拖入的图片条目 id（同一毫秒内多张也不撞）。 */
function makeImageId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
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
  const boxRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
    currentHeight: number;
  } | null>(null);
  const [inputHeight, setInputHeight] = useState(readStoredHeight);
  // 图片交互态：处理中（读文件 / 压缩）、拖入高亮、盒内反馈（错误 / 说明）。
  const [busy, setBusy] = useState(false);
  // 同步互斥与最新列表引用：拖放 / 粘贴 / 选图可能并发（state 更新是异步的，
  // 闭包里的 busy 与 jdImages 可能仍是旧值），用 ref 保证后到的一批不会覆盖前一批。
  const busyRef = useRef(false);
  const jdImagesRef = useRef(jdImages);
  useEffect(() => {
    jdImagesRef.current = jdImages;
  }, [jdImages]);
  const [dragActive, setDragActive] = useState(false);
  const [attachmentNotice, setAttachmentNotice] = useState<{
    tone: "error" | "hint";
    text: string;
  } | null>(null);
  const suggestions = nextSuggestions(usedActions);
  // 首轮（未绑岗位）才接受 JD 截图；绑定后附件清空、不再可贴。
  const attachmentsEnabled = !jobBound && !streaming;
  const imageLimitReached = jdImages.length >= MAX_JD_IMAGES;
  // 不可用时的原因说明：按钮置灰、拖入/粘贴被拦都会显示同一句。
  const unavailableHint = jobBound
    ? t("composerImagesFirstTurnOnly")
    : t("composerImagesReplyBusy");
  // 当前输入恰好是带单价的建议短语：发送前在提示行预告消耗（替代旧弹窗确认）。
  const trimmedValue = value.trim();
  const paidSuggestion = suggestions.find(
    (suggestion) => t(suggestion.phraseKey) === trimmedValue && suggestion.fee > 0
  );

  /** 校验失败原因 → 盒内文案（复用 jobmatch 命名空间的既有文案）。 */
  const rejectMessage = useCallback(
    (reason: JdImageRejectReason | "limit" | "total"): string => {
      switch (reason) {
        case "limit":
          return tJd("jdImagesLimit", { max: String(MAX_JD_IMAGES) });
        case "total":
          return tJd("jdImagesTotalTooLarge");
        case "size":
          return tJd("jdImagesTooLarge");
        case "type":
        case "format":
          return tJd("jdImagesType");
        default:
          return tJd("jdImagesLoadFailed");
      }
    },
    [tJd]
  );

  const addFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      if (busyRef.current) return;
      if (!attachmentsEnabled) {
        setAttachmentNotice({ tone: "hint", text: unavailableHint });
        return;
      }
      busyRef.current = true;
      setBusy(true);
      setAttachmentNotice(null);
      try {
        const items: JdImageItem[] = [];
        for (const file of files) {
          // File.type 为空时（部分拖拽场景）交给后续 data URL 校验兜底。
          if (
            file.type &&
            !(ALLOWED_JD_IMAGE_MIME as readonly string[]).includes(file.type)
          ) {
            setAttachmentNotice({ tone: "error", text: rejectMessage("type") });
            return;
          }
          let dataUrl: string;
          try {
            dataUrl = await imageFileToDataUrl(file);
          } catch {
            setAttachmentNotice({ tone: "error", text: rejectMessage("format") });
            return;
          }
          const checked = validateJdImage(dataUrl);
          if (!checked.ok) {
            setAttachmentNotice({
              tone: "error",
              text: rejectMessage(checked.reason),
            });
            return;
          }
          items.push({
            id: makeImageId(),
            dataUrl,
            name: file.name || "pasted-image",
            source: file.name ? "file" : "paste",
          });
        }
        const current = jdImagesRef.current;
        const capacity = checkJdImageCapacity(
          current.map((item) => estimateDataUrlBytes(item.dataUrl)),
          items.map((item) => estimateDataUrlBytes(item.dataUrl))
        );
        if (!capacity.ok) {
          setAttachmentNotice({
            tone: "error",
            text: rejectMessage(capacity.reason),
          });
          return;
        }
        onJdImagesChange([...current, ...items]);
        // 贴完图把焦点交还输入框，直接接着写提示词（图与文同一条消息）。
        requestAnimationFrame(() => textareaRef.current?.focus());
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [
      attachmentsEnabled,
      onJdImagesChange,
      rejectMessage,
      unavailableHint,
    ]
  );

  const removeImage = useCallback(
    (id: string) => {
      setAttachmentNotice(null);
      onJdImagesChange(jdImages.filter((item) => item.id !== id));
    },
    [jdImages, onJdImagesChange]
  );

  /** 点击工具条「添加图片」：可用则开文件选择；不可用/已满时在盒内说明。 */
  const handleAddClick = () => {
    if (busyRef.current) return;
    if (!attachmentsEnabled) {
      setAttachmentNotice({ tone: "hint", text: unavailableHint });
      return;
    }
    if (imageLimitReached) {
      setAttachmentNotice({ tone: "error", text: rejectMessage("limit") });
      return;
    }
    setAttachmentNotice(null);
    fileInputRef.current?.click();
  };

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

  // 指针捕获被动丢失（切窗、系统手势、触屏取消等）时同样收尾并保存，
  // 否则 dragRef 残留会让下一次拖动沿用旧的起始高度。
  const handleResizeLost = () => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    persistHeight(drag.currentHeight);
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

  // 粘贴监听：焦点在输入盒内（输入框或盒内按钮）时接住纯图片粘贴；
  // 混合文本/图片粘贴交还浏览器。已绑岗位时拦下并在盒内说明原因。
  useEffect(() => {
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
        !active ||
        active === boxRef.current ||
        Boolean(boxRef.current?.contains(active));
      if (!inside) return;
      event.preventDefault();
      void addFiles(files);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [addFiles]);

  // 拖放只认文件（避免拖动选中文字时误亮拖放浮层）。
  const isFileDrag = (event: ReactDragEvent<HTMLDivElement>): boolean =>
    Array.from(event.dataTransfer.types ?? []).includes("Files");

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    // 无论是否可用都 preventDefault：否则拖入已绑岗位的会话会把图片
    // 丢给浏览器直接打开，页面被整张图替换。
    event.preventDefault();
    event.dataTransfer.dropEffect =
      attachmentsEnabled && !busy && !imageLimitReached ? "copy" : "none";
    if (attachmentsEnabled && !busy) setDragActive(true);
  };

  const handleDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    // 仅当指针真正离开整个输入盒时才复位，避免在子元素间移动时闪烁。
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragActive(false);
  };

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    setDragActive(false);
    if (!attachmentsEnabled) {
      setAttachmentNotice({ tone: "hint", text: unavailableHint });
      return;
    }
    void addFiles(Array.from(event.dataTransfer.files));
  };

  return (
    <div className="bg-paper px-7 pb-4">
      {/* 顶部拖拽把手：整条分割线本身就在把手里（border-t 画在把手上、无上内边距），
          命中带 24px 高、全宽、触摸可达；旧版横线在把手上方 5px 处，用户抓线会拖不动。
          上下拖动调整输入区高度；双击恢复默认；键盘 ↑/↓ 微调 */}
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
        onLostPointerCapture={handleResizeLost}
        onKeyDown={handleResizeKey}
        onDoubleClick={() => commitHeight(COMPOSER_DEFAULT_HEIGHT)}
        className="group -mx-7 flex h-6 cursor-row-resize touch-none select-none items-center justify-center border-t border-line-strong focus-visible:outline-none"
      >
        <span
          className="h-1 w-10 rounded-full bg-line transition-colors group-hover:bg-cobalt/60 group-focus-visible:bg-cobalt group-active:bg-cobalt"
          aria-hidden
        />
      </div>
      {/* 与手稿区同一左缘 / 同宽（全宽），对话输入区与正文列对齐 */}
      <div className="w-full">
      <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-xai-mute">{t("suggestLabel")}</span>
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
              className={`rounded-full border border-line-strong bg-paper text-ink px-2.5 py-1 text-[11.5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30 ${
                blocked
                  ? "cursor-not-allowed opacity-50"
                  : "hover:border-cobalt/50 hover:text-cobalt"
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

      {/* 待发送队列：Agent 回复期间提交的消息在这里等待，按序自动发出，可单独移除 */}
      {queue.length > 0 && (
        <div
          className="mb-2 rounded-xl border border-line bg-paper-2/60 px-3 py-2"
          aria-label={t("queueLabel", { count: queue.length })}
        >
          <p className="mb-1.5 text-[11px] text-xai-mute">
            {t("queueLabel", { count: queue.length })}
          </p>
          <ul className="flex flex-col gap-1">
            {queue.map((item, index) => (
              <li
                key={item.id}
                className="flex items-start gap-2 rounded-lg border border-line bg-ppcard px-2.5 py-1.5 text-[12.5px] leading-snug text-ink"
              >
                <span className="mt-px shrink-0 text-[11px] tabular-nums text-ink-3">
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
                  className="mt-px shrink-0 rounded p-0.5 text-ink-3 transition-colors hover:bg-paper-2 hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cobalt"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 输入盒（样张 .composer-in）：白底 + 1px 边 + 10px 圆角，聚焦时钴蓝边环。
          附件缩略图、报错、textarea 与工具条共处同一块底板（图 + 文 = 一条消息）；
          拖入文件时整盒进入钴蓝虚线态；留足 96px 最小高度避免被压成细缝。 */}
      <div
        ref={boxRef}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative flex flex-col rounded-2xl border bg-ppcard shadow-[0_1px_3px_rgba(0,0,0,0.04)] transition-colors focus-within:border-cobalt focus-within:ring-2 focus-within:ring-cobalt/15 ${
          dragActive ? "border-cobalt ring-2 ring-cobalt/15" : "border-line-strong"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            // 允许连续选择同一个文件
            event.target.value = "";
            void addFiles(files);
          }}
        />

        {/* 附件缩略图排：在输入盒内部、textarea 之上，与提示词同一条消息 */}
        {jdImages.length > 0 && (
          <div
            role="group"
            aria-label={tJd("jdImagesLabel")}
            className="flex flex-wrap items-center gap-2 border-b border-line px-3 pb-2 pt-2.5"
          >
            {jdImages.map((item) => (
              <div
                key={item.id}
                className="jd-chip-in relative h-14 w-14 shrink-0 overflow-hidden rounded-md border border-line-strong bg-paper-2"
              >
                <img
                  src={item.dataUrl}
                  alt={item.name}
                  title={item.name}
                  className="h-full w-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => removeImage(item.id)}
                  disabled={streaming}
                  aria-label={tJd("jdImagesRemove")}
                  title={tJd("jdImagesRemove")}
                  className="absolute right-0.5 top-0.5 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-ink text-paper transition-colors hover:bg-danger disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <X className="h-2.5 w-2.5" aria-hidden="true" />
                </button>
              </div>
            ))}
            <span
              className="ml-auto self-end pb-0.5 text-[11px] tabular-nums text-xai-mute"
              aria-live="polite"
            >
              {jdImages.length}/{MAX_JD_IMAGES}
            </span>
          </div>
        )}

        {/* 盒内反馈：校验失败（alert）或用不了的原因说明（status），就近贴在盒里 */}
        {attachmentNotice && (
          <p
            role={attachmentNotice.tone === "error" ? "alert" : "status"}
            className={`px-3 pb-1 pt-2 text-[11.5px] ${
              attachmentNotice.tone === "error" ? "text-danger" : "text-xai-mute"
            }`}
          >
            {attachmentNotice.text}
          </p>
        )}

        <textarea
          ref={textareaRef}
          rows={3}
          className="w-full min-w-0 resize-none bg-transparent px-3.5 pb-1 pt-3 text-[14px] leading-relaxed text-ink outline-none placeholder:text-ink-3"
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

        {/* 盒内工具条：左侧加图片，右侧停止 / 发送 */}
        <div className="flex items-center gap-2 px-2.5 pb-2">
          <button
            type="button"
            onClick={handleAddClick}
            aria-disabled={!attachmentsEnabled || busy}
            aria-label={t("composerImagesAdd")}
            title={
              attachmentsEnabled
                ? t("composerImagesTooltip")
                : unavailableHint
            }
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30 ${
              attachmentsEnabled && !busy
                ? "text-ink-3 hover:bg-paper-2 hover:text-ink"
                : "cursor-not-allowed text-ink-3 opacity-45"
            }`}
          >
            {busy ? (
              <Loader2
                className="h-4 w-4 animate-spin text-cobalt"
                aria-hidden="true"
              />
            ) : (
              <ImagePlus className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          {attachmentsEnabled && jdImages.length === 0 && !attachmentNotice && (
            <span className="hidden truncate text-[11px] text-xai-mute sm:inline">
              {t("composerImagesDropHint")}
            </span>
          )}
          {streaming && (
            <button
              type="button"
              onClick={onStop}
              className="ml-auto inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-line bg-ppcard px-3 text-[12.5px] text-ink transition-colors hover:bg-paper-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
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
              className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30 disabled:cursor-not-allowed disabled:opacity-50 ${
                streaming
                  ? "border border-line bg-ppcard text-ink hover:bg-paper-2"
                  : "ml-auto bg-cobalt text-paper hover:bg-cobalt-deep"
              }`}
              aria-label={streaming ? t("queueSend") : t("send")}
            >
              <Send size={13} aria-hidden />
              {streaming ? t("queueSend") : t("send")}
            </button>
          )}
        </div>

        {/* 拖放瞬时浮层：整盒进入钴蓝虚线态，松开即贴上截图 */}
        {dragActive && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-cobalt bg-ppcard/95">
            <ImageIcon className="h-5 w-5 text-cobalt" aria-hidden="true" />
            <span className="text-[13px] font-medium text-ink">
              {tJd("jdImagesEmpty")}
            </span>
          </div>
        )}
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-1 text-[11px] text-xai-mute">
        <span>{t("sendHint")}</span>
        {paidSuggestion && (
          <span className="text-cobalt">
            {t("suggestCostHint", { count: paidSuggestion.fee })}
          </span>
        )}
        {streaming && (
          <span className="text-cobalt">{t("queueHint")}</span>
        )}
      </p>
      </div>
    </div>
  );
}
