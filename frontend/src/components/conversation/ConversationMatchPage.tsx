/**
 * 2.0 对话式入口（工序台编排器）。
 *
 * 职责边界：本文件只持有状态并把 SSE 帧投影成「轮次 + 步」结构，
 * 渲染交给 components/conversation/* 的展示组件。SSE 逻辑与旧实现等价迁移，
 * 便于 strangler 回滚：旧表单页由路由层开关保留一个迭代。
 *
 * 关键约束：
 * - 游客态 / 无令牌时**不发出任何后端业务请求**（项目红线）；
 * - 工具 0 积分、生成动作按现有单价，发起前显式预告；
 * - 一格 = 一次 Reason（reasoning 帧），工具三帧仍只占一格；
 * - resume_selected 是生成格内的折角子行，不占步数；
 * - 深链 ?job=<id> 即会话主键，切会话先 abort 当前流（N-27）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/i18n/compat/client";
import { handleUnauthorized } from "@/lib/auth";
import { useAuthStore } from "@/store/useAuthStore";
import { trackGrowthEvent } from "@/lib/telemetry";
import { useRouter } from "@/lib/navigation";
import { emitConversationsChanged } from "@/lib/conversationEvents";
import type { JdImageItem } from "@/lib/jdImages";
import {
  acceptMatch,
  createMemory,
  deleteConversation,
  deleteMemory,
  getConversation,
  getConversationContext,
  getDerivedResume,
  getPreferences,
  listJobs,
  listMasterResumes,
  listMemories,
  updateMemory,
  updatePreferences,
  type ConversationContextDetail,
  type MatchAnalysis,
  type PreferencesPatch,
  type UserMemory,
  type UserPreferences,
} from "@/lib/jobmatch";
import {
  hasConversationCredentials,
  streamConversationMessage,
  type ConversationSendPayload,
  type SSEEvent,
} from "@/lib/conversationStream";
import { ConversationShell } from "./ConversationShell";
import { TurnHeader } from "./TurnHeader";
import { UserMessage } from "./UserMessage";
import { ProcessSheet } from "./ProcessSheet";
import { Deliverable } from "./Deliverable";
import { MatchDeliverable } from "./MatchDeliverable";
import { HandoffStrip } from "./HandoffStrip";
import { ContextInspector } from "./ContextInspector";
import { ComposerDock } from "./ComposerDock";
import { PreferencesDrawer } from "./PreferencesDrawer";
import {
  feeForAction,
  stepCount,
  type ConversationTurn,
  type MatchDeliverableData,
  type QueuedMessage,
  type TurnStep,
  type TurnStatus,
} from "./types";

type ResumeOption = Awaited<ReturnType<typeof listMasterResumes>>[number];
type JobOption = Awaited<ReturnType<typeof listJobs>>[number];

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

const asStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

interface ConversationMatchPageProps {
  /** 深链 ?job=<id>：会话成为导航主键（DESIGN §1.5），默认 "new" 为全新会话。 */
  initialJobId?: string;
}

function newTurn(number: number, request: string): ConversationTurn {
  return {
    id: uid(),
    number,
    request,
    steps: [],
    deliverable: { content: "", action: "", cost: 0, pending: true, interrupted: false },
    status: "running",
    createdAt: new Date().toISOString(),
    // 在线发起的轮次：产物正文用平滑展开播放（见 useRevealText）
    live: true,
  };
}

export default function ConversationMatchPage({
  initialJobId = "new",
}: ConversationMatchPageProps) {
  const t = useTranslations("conversation");

  const [authed, setAuthed] = useState(false);
  const [jobId, setJobId] = useState(initialJobId);
  const jobIdRef = useRef(initialJobId);
  // 页头岗位元信息（title/company/status）数据源；不再是右侧下拉。
  const [jobOptions, setJobOptions] = useState<JobOption[]>([]);
  const [resumeOptions, setResumeOptions] = useState<ResumeOption[]>([]);
  // 首轮 JD 截图附件（composer 内粘贴/拖放），发送时并入 jd_images。
  const [jdImages, setJdImages] = useState<JdImageItem[]>([]);

  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [input, setInput] = useState("");
  /** Agent 回复期间提交的消息排队，等本轮结束后按顺序自动发出。 */
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [notice, setNotice] = useState("");

  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [toneDraft, setToneDraft] = useState("formal");
  const [salutationDraft, setSalutationDraft] = useState("您好");
  const [lengthDraft, setLengthDraft] = useState("");
  const [defaultResumeDraft, setDefaultResumeDraft] = useState("");
  const [showPreferences, setShowPreferences] = useState(false);
  // 长期记忆（自由文本）：抽屉打开时拉取，对话中工具写入后即时刷新
  const [memories, setMemories] = useState<UserMemory[]>([]);
  const [memoriesLoading, setMemoriesLoading] = useState(false);
  const [memoriesError, setMemoriesError] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState("");
  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryLimit, setMemoryLimit] = useState(50);
  const [memoryMaxChars, setMemoryMaxChars] = useState(200);
  const [showContext, setShowContext] = useState(false);
  // 抽屉数据与请求键绑定：键（会话 + 轮数 + 流式态）变化即视为加载中，
  // 避免在 effect 里同步 setState 触发级联渲染。
  const [contextResult, setContextResult] = useState<{
    key: string;
    detail: ConversationContextDetail | null;
    error: boolean;
  } | null>(null);

  const applyCredits = useAuthStore((state) => state.applyCredits);
  const router = useRouter();
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  // 队列与忙碌标记用 ref 同步持有：连续发送 / 流结束续发要在同一事件循环内读最新值
  const queueRef = useRef<QueuedMessage[]>([]);
  const streamingRef = useRef(false);
  // 内存里 turns 归属的会话主键：
  // - 在线产出（流式）已是最新，流结束后不得再用服务端快照覆盖（否则思考/费用被降级，
  //   且 jobId 未及时回填时会被当成 "new" 直接清空）；
  // - 从路由 / 侧栏切进来的历史会话才回填。
  const turnsJobIdRef = useRef<string | null>(null);

  /** 刷新长期记忆列表（打开抽屉 / Agent 写入记忆后调用）。 */
  const refreshMemories = useCallback(async () => {
    setMemoriesLoading(true);
    setMemoriesError(false);
    try {
      const data = await listMemories();
      setMemories(data.items);
      setMemoryLimit(data.limit);
      setMemoryMaxChars(data.max_chars);
    } catch {
      setMemoriesError(true);
    } finally {
      setMemoriesLoading(false);
    }
  }, []);

  /** 刷新结构化偏好（Agent 调用 update_preferences 后同步抽屉与草稿）。 */
  const refreshPreferences = useCallback(async () => {
    try {
      const pref = await getPreferences();
      setPreferences(pref);
      setToneDraft(pref.tone);
      setSalutationDraft(pref.salutation);
      setLengthDraft(pref.max_length === null ? "" : String(pref.max_length));
      setDefaultResumeDraft(pref.default_resume_id ?? "");
    } catch {
      // 刷新失败保留当前值，下次打开抽屉再试
    }
  }, []);

  // 登录态确认：SSR 与首帧都假定未登录，effect 在客户端确认后才允许发请求。
  useEffect(() => {
    setAuthed(hasConversationCredentials());
  }, []);

  // 深链切换会话：先 abort 正在进行的流（N-27），再同步内部 id。
  useEffect(() => {
    if (initialJobId === jobIdRef.current) return;
    abortRef.current?.abort();
    abortRef.current = null;
    jobIdRef.current = initialJobId;
    setJobId(initialJobId);
    setTurns([]);
    turnsJobIdRef.current = null;
    setContextResult(null);
    setStreaming(false);
    streamingRef.current = false;
    queueRef.current = [];
    setQueue([]);
  }, [initialJobId]);

  useEffect(() => {
    if (!authed) return;
    let cancelled = false;
    Promise.all([getPreferences(), listMasterResumes(), listJobs()])
      .then(([pref, resumes, jobs]) => {
        if (cancelled) return;
        setPreferences(pref);
        setToneDraft(pref.tone);
        setSalutationDraft(pref.salutation);
        setLengthDraft(pref.max_length === null ? "" : String(pref.max_length));
        setDefaultResumeDraft(pref.default_resume_id ?? "");
        setResumeOptions(resumes);
        setJobOptions(jobs);
      })
      .catch(() => {
        if (!cancelled) setNotice(t("loadFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [authed, t]);

  // 记忆与偏好抽屉打开时重新拉取记忆，确保对话中 Agent 写入的条目可见。
  useEffect(() => {
    if (!authed || !showPreferences) return;
    let cancelled = false;
    // 异步触发：refreshMemories 会先置加载态，避免在 effect 内同步改状态。
    Promise.resolve().then(() => {
      if (!cancelled) void refreshMemories();
    });
    return () => {
      cancelled = true;
    };
  }, [authed, showPreferences, refreshMemories]);

  // 情景记忆：切到已有会话时拉取全量消息，逐条投影回工序结构。
  // 流式期间不拉，避免服务端快照覆盖正在逐字输出的产物。
  useEffect(() => {
    if (!authed) return;
    // 流式期间不拉历史：服务端快照会覆盖正在逐字输出的产物（源码断言锁定此守卫）
    if (streaming) return;
    if (jobId === "new") {
      // 首轮尚未建档（如积分不足 / 网络失败）：保留内存里的错误轮，
      // 只有真正切到「新会话」时才清空。
      if (turnsJobIdRef.current !== "new") setTurns([]);
      return;
    }
    // 本会话的轮次已在线产出（流式结束时刚生成）：内存即最新，跳过快照回填。
    if (turnsJobIdRef.current === jobId) return;
    let cancelled = false;
    getConversation(jobId)
      .then((history) => {
        if (cancelled) return;
        const restored: ConversationTurn[] = [];
        const matchRestore: { turnId: string; derivedId: string }[] = [];
        const messages = history.messages.filter(
          (m) => m.role === "user" || m.role === "assistant"
        );
        for (let i = 0; i < messages.length; i += 2) {
          const user = messages[i];
          const assistant = messages[i + 1];
          if (!user || user.role !== "user") continue;
          const payload =
            assistant?.payload && typeof assistant.payload === "object"
              ? assistant.payload as Record<string, unknown>
              : {};
          const action = str(payload.action, "final");
          const steps: TurnStep[] =
            typeof payload.steps === "number" && payload.steps > 0
              ? [{
                  id: uid(),
                  reasoning: "（历史轮次，思考内容不回传）",
                  generation: { action, fee: feeForAction(action) },
                }]
              : [];
          const reply = assistant?.content ?? "";
          const status: TurnStatus =
            assistant?.status === "interrupted" ? "interrupted" : "done";
          const turnId = uid();
          const derivedId =
            str(payload.derived_resume_id) || str(payload.artifact_id);
          // 早期消息 payload 没有 cost 字段（成本字段上线前落库）：按动作单价回推，
          // 避免历史轮次的积分消耗一律显示 0；payload 自带的 cost 才是权威值。
          const cost =
            payload.cost !== undefined && payload.cost !== null
              ? Number(payload.cost) || 0
              : feeForAction(action);
          let match: MatchDeliverableData | undefined;
          if (action === "match") {
            const rawAnalysis = payload.match_analysis;
            match = {
              analysis:
                rawAnalysis && typeof rawAnalysis === "object"
                  ? (rawAnalysis as MatchAnalysis)
                  : null,
              keywords: asStringArray(payload.keywords),
              // payload 不冗余存简历正文：先留空，随后按 derived id 懒补一次
              markdownContent: "",
              resumeId: str(payload.resume_id) || undefined,
              resumeTitle: str(payload.resume_title) || undefined,
              derivedId: derivedId || undefined,
            };
            if (derivedId) {
              matchRestore.push({ turnId, derivedId });
            }
          }
          restored.push({
            id: turnId,
            number: restored.length + 1,
            request: user.content,
            steps,
            deliverable: {
              content: reply,
              action,
              cost,
              pending: false,
              interrupted: status === "interrupted",
              ...(match ? { match } : {}),
            },
            status,
            createdAt: user.created_at || undefined,
            repliedAt: assistant?.created_at || undefined,
          });
        }
        turnsJobIdRef.current = jobId;
        setTurns(restored);
        // 历史匹配轮补拉衍生简历详情：补上优化后简历正文（改动明细依赖它）与已采纳状态。
        // 失败只影响简历全文/改动明细，匹配项与得分仍可展示。
        for (const item of matchRestore) {
          void getDerivedResume(item.derivedId)
            .then((detail) => {
              if (cancelled) return;
              setTurns((prev) =>
                prev.map((turn) =>
                  turn.id === item.turnId && turn.deliverable.match
                    ? {
                        ...turn,
                        deliverable: {
                          ...turn.deliverable,
                          content:
                            turn.deliverable.content ||
                            detail.markdownContent ||
                            "",
                          match: {
                            ...turn.deliverable.match,
                            analysis:
                              detail.matchAnalysis ??
                              turn.deliverable.match.analysis,
                            keywords: detail.keywords?.length
                              ? detail.keywords
                              : turn.deliverable.match.keywords,
                            markdownContent: detail.markdownContent || "",
                          },
                        },
                      }
                    : turn
                )
              );
            })
            .catch(() => {
              // 详情失败不影响分析结果展示
            });
        }
      })
      .catch(() => {
        if (!cancelled) setNotice(t("loadFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [authed, jobId, t, streaming]);

  // 上下文抽屉：打开时按需拉取后端真实装配结果；切换会话、轮次变化或流结束后
  // 重拉，保证展示的始终是 build_context() 当前会交给决策层的内容。
  const turnTotal = turns.length;
  const contextRequestKey = `${jobId}:${turnTotal}:${streaming ? "stream" : "idle"}`;
  // 由「请求键是否匹配」推导加载 / 失败 / 详情，effect 内只在异步回调里更新状态。
  const contextMatched = contextResult?.key === contextRequestKey;
  const contextDetail =
    jobId !== "new" && showContext && contextMatched
      ? contextResult?.detail ?? null
      : null;
  const contextError =
    jobId !== "new" && showContext && contextMatched
      ? Boolean(contextResult?.error)
      : false;
  const contextLoading =
    authed && showContext && jobId !== "new" && !contextMatched;
  useEffect(() => {
    if (!authed || !showContext || jobId === "new") return;
    let cancelled = false;
    const requestKey = contextRequestKey;
    getConversationContext(jobId)
      .then((detail) => {
        if (!cancelled) {
          setContextResult({ key: requestKey, detail, error: false });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setContextResult({ key: requestKey, detail: null, error: true });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authed, showContext, jobId, streaming, turnTotal, contextRequestKey]);

  const patchTurn = useCallback(
    (turnId: string, patch: (turn: ConversationTurn) => ConversationTurn) => {
      setTurns((prev) => prev.map((turn) => (turn.id === turnId ? patch(turn) : turn)));
    },
    []
  );

  // 只在用户本来就贴着底部时自动跟随；上翻看历史时不拽回（N-8）
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current =
      el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);
  useEffect(() => {
    if (stickToBottomRef.current) {
      bottomRef.current?.scrollIntoView({ block: "end" });
    }
  }, [turns]);

  /** 刷新岗位元信息（页头标题 / 状态 / 建议短语的 jobBound 判定）。 */
  const refreshJobOptions = useCallback(() => {
    void listJobs()
      .then((jobs) => setJobOptions(jobs))
      .catch(() => {
        // 岗位元信息刷新失败不阻断当前对话，下轮或刷新后恢复
      });
  }, []);

  /**
   * 会话主键绑定：首轮 create_job 回传的 job_id 真正生效的唯一入口。
   *
   * 必须在 setTurns 的 updater 之外调用（React 渲染期内的 setState 不保证落到
   * 外层 state，此前在 updater 里 setJobId 被丢弃，jobId 停在 "new"，流结束的
   * effect 直接把整段对话 setTurns([]) 清空）。
   * 同时写回 ?job= 深链：刷新/分享可回到本会话，侧栏高亮也依赖地址栏。
   */
  const bindJob = useCallback(
    (id: string) => {
      if (!id || jobIdRef.current === id) return;
      jobIdRef.current = id;
      turnsJobIdRef.current = id;
      setJobId(id);
      refreshJobOptions();
      router.replace({ to: "/app/dashboard/match", search: { job: id } });
    },
    [refreshJobOptions, router]
  );

  const updateQueue = useCallback((next: QueuedMessage[]) => {
    queueRef.current = next;
    setQueue(next);
  }, []);

  /**
   * 发送一轮对话的完整生命周期（写入轮次 → SSE 投影）。
   * 由 drainQueue 串行调用：本轮结束后自动取队列中的下一条继续。
   */
  const runTurn = async (content: string, includeJdImages: boolean) => {
    setNotice("");
    const turnId = uid();
    // 轮次序号取当前列表长度（排队续发时闭包里的 turns 已是旧值）
    setTurns((prev) => [
      ...prev,
      { ...newTurn(prev.length + 1, content), id: turnId },
    ]);
    turnsJobIdRef.current = jobIdRef.current;

    // 首轮（jobId="new"）：用户这条消息即岗位描述，后端据此确定性建档
    // （DESIGN §2.1 首轮建档是 create_job 工具，不是单独的表单字段）。
    // 贴了 JD 截图时一并提交（仅首轮消费一次，OCR 并入 jd_text）。
    const payload: ConversationSendPayload = {
      content,
      scene: "greeting",
      ...(jobIdRef.current === "new"
        ? {
            jd_text: content,
            ...(includeJdImages && jdImages.length > 0
              ? { jd_images: jdImages.map((item) => item.dataUrl) }
              : {}),
          }
        : {}),
    };

    const controller = new AbortController();
    abortRef.current = controller;
    let currentStepId: string | null = null;

    const onEvent = (event: SSEEvent) => {
      const data = event.data ?? {};
      switch (event.event) {
        case "reasoning": {
          // 一格 = 一次 Reason；工具三帧共享同一 reasoning 格。
          currentStepId = uid();
          patchTurn(turnId, (cur) => ({
            ...cur,
            steps: [...cur.steps, { id: currentStepId!, reasoning: str(data.text) }],
            status: "running",
          }));
          break;
        }
        case "tool_call": {
          patchTurn(turnId, (cur) => {
            const steps = [...cur.steps];
            const toolName = str(data.tool);
            if (toolName === "create_job") {
              // 首轮建档在 ReAct 之前，标前置、不占步数。
              steps.push({
                id: uid(), reasoning: t("preambleNoStep"), tool: toolName,
                toolArgs: (data.args ?? {}) as Record<string, unknown>, preamble: true,
              });
              // job_id 由随后的 tool_result 帧回传，此处只画前置行。
              return { ...cur, steps };
            }
            const idx = currentStepId ? steps.findIndex((s) => s.id === currentStepId) : -1;
            if (idx >= 0) {
              steps[idx] = {
                ...steps[idx], tool: toolName,
                toolArgs: (data.args ?? {}) as Record<string, unknown>,
              };
            } else {
              steps.push({
                id: uid(), reasoning: "", tool: toolName,
                toolArgs: (data.args ?? {}) as Record<string, unknown>,
              });
            }
            return { ...cur, steps };
          });
          break;
        }
        case "tool_result": {
          const outer = data.result as Record<string, unknown> | undefined;
          const toolName = str(data.tool);
          // create_job 的 job_id 在 tool_result 帧回传（tool_call 只有 args）。
          // 建档绑定必须在 updater 外执行：updater 可能在下一次渲染才求值，
          // 且渲染期 setState 不可靠（会丢失 jobId 的更新）。
          if (toolName === "create_job") {
            const inner = outer?.result as Record<string, unknown> | undefined;
            const created = str(inner?.job_id) || str(data.job_id);
            if (created) bindJob(created);
          }
          // Agent 在对话中写入记忆 / 更新偏好：即时刷新抽屉数据源，避免看到旧值。
          if (toolName === "remember_memory") {
            void refreshMemories();
            // 长期记忆会影响之后每一次生成：在界面上明示写入结果，
            // 并指向「记忆与偏好」抽屉，避免 Agent 静默落库用户却看不到。
            const inner = outer?.result as Record<string, unknown> | undefined;
            const action = str(inner?.action);
            if (outer?.ok && (action === "add" || action === "update")) {
              setNotice(t("agentMemorySaved"));
            }
          }
          if (toolName === "update_preferences") void refreshPreferences();
          patchTurn(turnId, (cur) => {
            const steps = [...cur.steps];
            const targetId = toolName === "create_job"
              ? steps.find((s) => s.preamble)?.id
              : currentStepId;
            const idx = targetId ? steps.findIndex((s) => s.id === targetId) : -1;
            const observation = JSON.stringify(data.result ?? {}).slice(0, 160);
            if (idx >= 0) steps[idx] = { ...steps[idx], observation };
            return { ...cur, steps };
          });
          break;
        }
        case "resume_selected": {
          // 生成分支内部的参数解析：折角子行，不新建步。
          const title = str(data.title);
          patchTurn(turnId, (cur) => {
            const steps = [...cur.steps];
            const idx = currentStepId ? steps.findIndex((s) => s.id === currentStepId) : -1;
            const parse = { title, reason: str(data.reason) };
            if (idx >= 0) steps[idx] = { ...steps[idx], parse };
            else steps.push({ id: uid(), reasoning: "", parse });
            return { ...cur, steps };
          });
          break;
        }
        case "stage": {
          // 阶段进度（解析 JD / 分析匹配度 / 优化简历…）归入当前步的运行流程，
          // 流结束后保留在工序清单里，而不是单独一行并在 done 时消失。
          const text = str(data.text);
          if (!text) break;
          if (!currentStepId) currentStepId = uid();
          const stepId = currentStepId;
          patchTurn(turnId, (cur) => {
            const steps = [...cur.steps];
            const idx = steps.findIndex((s) => s.id === stepId);
            if (idx < 0) {
              steps.push({ id: stepId, reasoning: "", stages: [text] });
            } else {
              const prev = steps[idx];
              const stages = prev.stages ? [...prev.stages] : [];
              if (stages[stages.length - 1] !== text) stages.push(text);
              steps[idx] = { ...prev, stages };
            }
            return { ...cur, steps };
          });
          break;
        }
        case "message":
          patchTurn(turnId, (cur) => ({
            ...cur,
            deliverable: {
              ...cur.deliverable,
              content: cur.deliverable.content + str(data.delta),
            },
          }));
          break;
        case "done": {
          const full = str(data.content);
          const action = str(data.action, "final");
          // 匹配产物 id：优先 derived_resume_id，兼容旧帧的 artifact_id
          const artifactId = str(data.derived_resume_id) || str(data.artifact_id);
          const cost = Number(data.cost ?? 0);
          const remaining = data.remaining_credits === undefined
            ? undefined
            : Number(data.remaining_credits);
          const matchData: MatchDeliverableData | undefined =
            action === "match"
              ? {
                  analysis:
                    data.match_analysis && typeof data.match_analysis === "object"
                      ? (data.match_analysis as MatchAnalysis)
                      : null,
                  keywords: asStringArray(data.keywords),
                  markdownContent: str(data.markdown_content),
                  resumeId: str(data.resume_id) || undefined,
                  resumeTitle: str(data.resume_title) || undefined,
                  derivedId: artifactId || undefined,
                }
              : undefined;
          // 生成成功才带 remaining_credits；final 分支无此字段，不得据此清零。
          if (remaining !== undefined && Number.isFinite(remaining)) {
            applyCredits(remaining);
          }
          patchTurn(turnId, (cur) => {
            const steps = [...cur.steps];
            const idx = currentStepId ? steps.findIndex((s) => s.id === currentStepId) : -1;
            // 生成动作标在最后一步；域外 final 无生成行。
            if (action !== "final" && idx >= 0) {
              steps[idx] = {
                ...steps[idx],
                generation: { action, fee: feeForAction(action) },
              };
            }
            const capped = data.limit_reached === true;
            const status: TurnStatus = capped
              ? "capped"
              : action === "final" && !full
                ? "offdomain"
                : "awaiting";
            return {
              ...cur,
              steps,
              status,
              repliedAt: new Date().toISOString(),
              deliverable: {
                ...cur.deliverable,
                content: full || cur.deliverable.content,
                action,
                cost,
                remainingCredits: remaining,
                pending: false,
                ...(matchData ? { match: matchData } : {}),
              },
            };
          });
          // P1-2：新链路产出匹配简历后接回增长漏斗，与旧 createMatch() 同通道。
          if (action === "match") void trackGrowthEvent("first_match_success");
          const doneJob = str(data.job_id);
          if (doneJob) bindJob(doneJob);
          break;
        }
        case "error": {
          const message = str(data.message) || t("errorPrefix");
          patchTurn(turnId, (cur) => ({
            ...cur,
            status: "error",
            notice: message,
            repliedAt: new Date().toISOString(),
            deliverable: { ...cur.deliverable, pending: false },
          }));
          setNotice(message);
          break;
        }
        default:
          break;
      }
    };

    try {
      await streamConversationMessage(jobIdRef.current, payload, onEvent, controller.signal);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        patchTurn(turnId, (cur) => ({
          ...cur,
          status: "interrupted",
          repliedAt: new Date().toISOString(),
          deliverable: {
            ...cur.deliverable,
            pending: false,
            interrupted: cur.deliverable.content.trim().length > 0,
          },
        }));
      } else {
        setNotice(error instanceof Error ? error.message : t("errorPrefix"));
      }
    }
  };

  /**
   * 串行发送：先发本轮，结束后若队列非空则按先进先出取下一轮继续。
   * 排队续发期间保持 streaming=true，避免历史快照 effect 中途覆盖在线轮次。
   */
  const drainQueue = async (firstContent: string) => {
    let content: string | null = firstContent;
    let first = true;
    while (content) {
      await runTurn(content, first);
      first = false;
      const next = queueRef.current[0];
      if (next) {
        updateQueue(queueRef.current.slice(1));
        content = next.content;
      } else {
        content = null;
      }
    }
    streamingRef.current = false;
    setStreaming(false);
    if (jobIdRef.current !== "new") {
      setJdImages([]);
      // 整批发送结束后：刷新页头岗位元信息，并通知侧栏重拉会话列表（含刚建档的新会话）
      refreshJobOptions();
      emitConversationsChanged();
    }
    abortRef.current = null;
  };

  /**
   * 发送入口：
   * - Agent 回复中：消息进入等待队列，本轮结束后按顺序自动发出；
   * - 空闲：立即发出一轮。
   * 两种情况都先清空输入框，让消息立刻进入「已提交 / 排队」可见状态。
   */
  const handleSend = () => {
    const content = input.trim();
    if (!content) return;
    if (!authed) {
      handleUnauthorized();
      return;
    }
    setNotice("");
    setInput("");
    if (streamingRef.current) {
      updateQueue([...queueRef.current, { id: uid(), content }]);
      return;
    }
    streamingRef.current = true;
    setStreaming(true);
    void drainQueue(content);
  };

  /** 停止 = 结束整批：清空等待中的队列并中止当前轮（队列卡片随之消失）。 */
  const handleStop = () => {
    if (queueRef.current.length > 0) updateQueue([]);
    abortRef.current?.abort();
  };

  /**
   * 点击建议短语：只填入输入框，由用户在输入框里确认发送（不直接发出、不扣分）；
   * 生成类费用已在 chip 与发送提示中标明，按发送键即确认。
   */
  const handleSuggestion = (phrase: string, requiresJob: boolean) => {
    if (requiresJob && !jobBound) {
      setNotice(t("needJd"));
      return;
    }
    setNotice("");
    setInput(phrase);
  };

  const handleRemoveQueued = (id: string) => {
    updateQueue(queueRef.current.filter((item) => item.id !== id));
  };

  const handleClear = async () => {
    if (jobIdRef.current === "new") {
      turnsJobIdRef.current = "new";
      setTurns([]);
      return;
    }
    // 二次确认：仅清消息，岗位与产物保留（M13）。
    if (!window.confirm(t("clearConfirm"))) return;
    try {
      await deleteConversation(jobIdRef.current);
      turnsJobIdRef.current = jobIdRef.current;
      setTurns([]);
      emitConversationsChanged();
      setNotice(t("cleared"));
    } catch {
      setNotice(t("loadFailed"));
    }
  };

  const handleSavePreferences = async () => {
    const patch: PreferencesPatch = {
      tone: toneDraft,
      salutation: salutationDraft,
      max_length: lengthDraft.trim() === "" ? null : Number(lengthDraft),
      default_resume_id: defaultResumeDraft || null,
    };
    try {
      setPreferences(await updatePreferences(patch));
      setNotice(t("saved"));
    } catch {
      setNotice(t("loadFailed"));
    }
  };

  const handleAddMemory = async () => {
    const content = memoryDraft.trim();
    if (!content || memorySaving) return;
    setMemorySaving(true);
    try {
      const created = await createMemory(content);
      // 幂等：重复内容后端返回既有条目，按 id 去重避免渲染两条
      setMemories((prev) => [created, ...prev.filter((m) => m.id !== created.id)]);
      setMemoryDraft("");
      setNotice(t("memoryAdded"));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t("memoryAddFailed"));
    } finally {
      setMemorySaving(false);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    try {
      await deleteMemory(id);
      setMemories((prev) => prev.filter((m) => m.id !== id));
      setNotice(t("memoryDeleted"));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t("memoryDeleteFailed"));
    }
  };

  /** 行内编辑保存：成功后用服务端返回的条目替换本地项，失败保留编辑态并提示。 */
  const handleUpdateMemory = async (
    id: string,
    content: string
  ): Promise<boolean> => {
    const trimmed = content.trim();
    if (!trimmed) return false;
    try {
      const updated = await updateMemory(id, trimmed);
      setMemories((prev) => prev.map((m) => (m.id === id ? updated : m)));
      setNotice(t("memoryUpdated"));
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t("memoryUpdateFailed"));
      return false;
    }
  };

  /**
   * 匹配产物「编辑简历」：先采纳落库为「我的简历」（acceptMatch 幂等，重复触发复用
   * 同一 masterResumeId），再跳编辑器工作台。失败向上抛给卡片展示错误提示。
   */
  const handleEditMatch = useCallback(
    async (derivedId: string) => {
      if (!derivedId) throw new Error("missing derived id");
      const res = await acceptMatch(derivedId, true);
      if (!res.masterResumeId) throw new Error("missing master resume id");
      router.push({
        to: "/app/workbench/$id",
        params: { id: res.masterResumeId },
      });
    },
    [router]
  );

  const handleCopy = (text: string) => {
    void navigator.clipboard?.writeText(text);
  };

  const boundJob = jobOptions.find((j) => j.id === jobId);
  const jobBound = jobId !== "new" && Boolean(boundJob);
  // 已产出动作（final / 中断 / 运行中不算）决定下一组建议短语（N-29）。
  const usedActions = new Set(
    turns
      .filter((turn) => turn.status !== "running" && turn.status !== "interrupted")
      .map((turn) => turn.deliverable.action)
      .filter((action) => action === "cover_letter" || action === "match")
  );

  if (!authed) {
    return (
      <div className="mx-auto my-16 max-w-sm rounded-2xl border border-line bg-ppcard p-8 text-center">
        <h1 className="text-lg font-semibold">{t("title")}</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-xai-mute">{t("loginRequired")}</p>
        <button
          type="button"
          className="mt-6 inline-flex h-10 items-center justify-center rounded-lg bg-cobalt px-5 text-[13px] font-medium text-paper transition-colors hover:bg-cobalt-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cobalt/30"
          onClick={handleUnauthorized}
        >
          {t("login")}
        </button>
      </div>
    );
  }

  return (
    <ConversationShell
      jobBound={jobBound}
      jobTitle={boundJob?.title || t("newSessionTitle")}
      company={boundJob?.company || ""}
      status={str(boundJob?.status, "")}
      turnCount={turns.length}
      costHint={t("costHint")}
      onPreferences={() => setShowPreferences((v) => !v)}
      onClear={() => void handleClear()}
      onContext={() => setShowContext(true)}
      notice={notice}
      composer={<ComposerDock
        value={input}
        onChange={setInput}
        onSend={handleSend}
        onStop={handleStop}
        streaming={streaming}
        jobBound={jobBound}
        usedActions={usedActions}
        jdImages={jdImages}
        onJdImagesChange={setJdImages}
        onSuggestion={handleSuggestion}
        queue={queue}
        onRemoveQueued={handleRemoveQueued}
      />}
    >
      {showContext && (
        <ContextInspector
          open
          onClose={() => setShowContext(false)}
          context={contextDetail}
          loading={contextLoading}
          error={contextError}
          jobBound={jobId !== "new"}
        />
      )}
      <PreferencesDrawer
        key={showPreferences ? "memories-open" : "memories-closed"}
        open={showPreferences}
        onClose={() => setShowPreferences(false)}
        preferences={preferences}
        toneDraft={toneDraft}
        salutationDraft={salutationDraft}
        lengthDraft={lengthDraft}
        defaultResumeDraft={defaultResumeDraft}
        resumeOptions={resumeOptions}
        onToneChange={setToneDraft}
        onSalutationChange={setSalutationDraft}
        onLengthChange={setLengthDraft}
        onDefaultResumeChange={setDefaultResumeDraft}
        onSave={() => void handleSavePreferences()}
        memories={memories}
        memoriesLoading={memoriesLoading}
        memoriesError={memoriesError}
        memoryDraft={memoryDraft}
        memoryLimit={memoryLimit}
        memoryMaxChars={memoryMaxChars}
        memorySaving={memorySaving}
        onMemoryDraftChange={setMemoryDraft}
        onAddMemory={() => void handleAddMemory()}
        onDeleteMemory={(id) => void handleDeleteMemory(id)}
        onUpdateMemory={handleUpdateMemory}
      />
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-7 py-6"
      >
        {/* 全宽对话流（取消 66ch 上限，避免右侧大片空白）；
            每轮先用户墨块（右对齐）再 Agent 回复区（左对齐全宽），角色分明。 */}
        <div className="w-full">
        {turns.length === 0 && <p className="pt-16 text-center text-[13px] text-xai-mute">{t("empty")}</p>}
        {turns.map((turn, idx) => {
          const isCurrent = idx === turns.length - 1;
          const used = stepCount(turn);
          const isMatch = turn.deliverable.action === "match";
          const derivedId = turn.deliverable.match?.derivedId;
          return (
            <article key={turn.id} className="mb-10 last:mb-0">
              <UserMessage text={turn.request} time={turn.createdAt} />
              <section className="mt-4" aria-label={t("assistantRole")}>
                <TurnHeader
                  number={turn.number}
                  used={used}
                  status={turn.status}
                  capped={turn.status === "capped"}
                  time={turn.repliedAt}
                  startedAt={turn.createdAt}
                />
                <ProcessSheet
                  steps={turn.steps}
                  stepCount={used}
                  running={turn.status === "running"}
                  reveal={Boolean(turn.live)}
                />
                {isMatch ? (
                  <MatchDeliverable
                    data={turn.deliverable}
                    reveal={Boolean(turn.live)}
                    onEdit={
                      derivedId ? () => handleEditMatch(derivedId) : undefined
                    }
                  />
                ) : (
                  <Deliverable
                    data={turn.deliverable}
                    reveal={Boolean(turn.live)}
                    onCopy={turn.deliverable.content ? () => handleCopy(turn.deliverable.content) : undefined}
                  />
                )}
                {turn.notice && (
                  <p className="mb-2 rounded-lg border-l-2 border-danger bg-blush/40 px-3 py-2 text-[12px] leading-relaxed text-danger">
                    {turn.notice}
                  </p>
                )}
                {/* 匹配产物自带「预览简历 / 编辑简历」两个动作，不再叠加通用确认带 */}
                {!isMatch && !isCurrent && turn.deliverable.content && (
                  <HandoffStrip
                    action={turn.deliverable.action}
                    onMarkApplied={() => setInput(t("markAppliedPrompt"))}
                  />
                )}
                {!isMatch && isCurrent && turn.status === "awaiting" && turn.deliverable.content && (
                  <HandoffStrip
                    action={turn.deliverable.action}
                    onMarkApplied={() => setInput(t("markAppliedPrompt"))}
                    onRewrite={() => setInput(t("rewritePrompt"))}
                    busy={streaming}
                  />
                )}
              </section>
              <div ref={isCurrent ? bottomRef : undefined} />
            </article>
          );
        })}
        </div>
      </div>
    </ConversationShell>
  );
}
