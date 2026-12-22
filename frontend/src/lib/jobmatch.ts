// 简历匹配 Agent 后端 API 客户端。
// 后端为独立 Python(FastAPI) 服务，地址通过 VITE_JOBMATCH_API 配置，默认本地 8005。
// 所有接口都要求登录：请求统一携带 Bearer 令牌，401 时跳登录页。
import { ResumeData } from "@/types/resume";
import { API_BASE } from "./apiBase";
import { authHeaders, handleUnauthorized } from "./auth";
import { trackGrowthEvent } from "./telemetry";

export { API_BASE };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
      ...(init?.headers || {}),
    },
  });
  if (res.status === 401) {
    handleUnauthorized();
  }
  if (!res.ok) {
    let detail = `请求失败 (${res.status})`;
    try {
      const body = await res.json();
      detail = body.detail || detail;
    } catch {
      /* ignore */
    }
    const error = new Error(detail) as Error & { status?: number };
    error.status = res.status;
    throw error;
  }
  return res.json() as Promise<T>;
}

// ---------- 简历（用户上传/保存的简历，作为匹配来源） ----------
export interface MasterResumeSummary {
  id: string;
  title: string;
  /** 简历正文：PDF 解析原文；编辑器保存的记录回退为 markdown 内容 */
  rawText: string;
  markdownContent: string | null;
  /** 导入 PDF 时由后端从版式元数据反推，使字体大小/间距贴合原文件 */
  globalSettings?: Record<string, any> | null;
  templateId?: string | null;
  /** 来源：pdf=上传的 PDF 解析；editor=编辑器保存 */
  source: "pdf" | "editor";
  createdAt: string;
  updatedAt: string;
}

export interface MasterResumeDetail extends MasterResumeSummary {
  rawText: string;
  resumeJson: ResumeData;
  updatedAt: string;
}

export interface CreateMasterResumeResult {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

/** 上传简历 PDF。标题（文件名）重复时后端返回 409，错误对象带 status */
export async function uploadMasterResume(file: File): Promise<MasterResumeSummary> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${API_BASE}/api/master-resumes`, {
    method: "POST",
    body: form,
    headers: authHeaders(),
  });
  if (res.status === 401) {
    handleUnauthorized();
  }
  if (!res.ok) {
    let detail = `上传失败 (${res.status})`;
    try {
      detail = (await res.json()).detail || detail;
    } catch {
      /* ignore */
    }
    const error = new Error(detail) as Error & { status?: number };
    error.status = res.status;
    throw error;
  }
  const created = (await res.json()) as MasterResumeSummary;
  void trackGrowthEvent("resume_created");
  return created;
}

export async function listMasterResumes(): Promise<MasterResumeSummary[]> {
  return request("/api/master-resumes");
}

/** 删除一份简历（后端按 id 删除；衍生简历不引用主简历，可安全删除） */
export async function deleteMasterResume(id: string): Promise<{ id: string }> {
  return request(`/api/master-resumes/${id}`, { method: "DELETE" });
}

export async function getMasterResume(id: string): Promise<MasterResumeDetail> {
  return request(`/api/master-resumes/${id}`);
}

export async function updateMasterResume(
  data: ResumeData,
  backendId?: string
): Promise<{ id: string }> {
  // PUT 目标 id 必须为真实后端记录 id：resume_json 内嵌的 id 可能为空（历史脏数据）
  // 或前端临时 uuid，应以 store 中的真实后端 id（backendId）为准。
  const targetId = backendId ?? data.id;
  return request(`/api/master-resumes/${targetId}`, {
    method: "PUT",
    body: JSON.stringify({ ...data, id: targetId }),
  });
}

/** 以结构化 JSON 创建简历（无需 PDF），返回后端生成的记录 id */
export async function createMasterResumeJson(
  data: ResumeData
): Promise<CreateMasterResumeResult> {
  const created = await request<CreateMasterResumeResult>("/api/master-resumes/json", {
    method: "POST",
    body: JSON.stringify(data),
  });
  void trackGrowthEvent("resume_created");
  return created;
}

/**
 * 保存简历到后端数据库。简历 id 恒等于后端 master_resumes 记录 id：
 * - 已是后端 id -> PUT 更新；
 * - 仍是前端临时 id（后端无此记录，PUT 返回 404）-> 回退 POST 创建，返回新的后端 id。
 * 调用方（store.syncResumeToBackend）拿到返回 id 后会把临时 id 替换为后端 id。
 */
export async function saveResumeToBackend(
  data: ResumeData
): Promise<{ id: string }> {
  try {
    const updated = await request<{ id: string }>(
      `/api/master-resumes/${data.id}`,
      {
        method: "PUT",
        body: JSON.stringify(data),
      }
    );
    return { id: updated.id };
  } catch (err) {
    const status = (err as Error & { status?: number }).status;
    const isNotFound = status === 404;
    if (!isNotFound) throw err;
    // 临时 id 在后端不存在 -> 创建新记录
    const created = await createMasterResumeJson(data);
    return { id: created.id };
  }
}

// ---------- 衍生简历（匹配结果） ----------
export interface DerivedResumeSummary {
  id: string;
  title: string;
  createdAt: string;
}

/**
 * 匹配项：字段名与后端 `app/schemas/agent.py` 的 MatchItem 严格对齐。
 * 后端产出的是 requirement / evidence / strength / suggestion，
 * 早期前端误用 name / status / detail，导致匹配项全部读不到而显示成「缺失」。
 */
export interface MatchRequirement {
  requirement: string;
  evidence: string;
  strength: "matched" | "weak" | "missing" | "unspported";
  suggestion?: string | null;
}

/**
 * 匹配分析：字段与后端 `app/schemas/agent.py` 的 MatchResult 严格对齐。
 *
 * 注意字段名是 snake_case：该对象由 `match_results.model_dump(exclude_none=True)`
 * 直接序列化（agent.py run_match），未走其他字段那样的手工 camelCase 映射。
 * 且 exclude_none=True 意味着值为 None 的字段不会出现在响应里，故全部可选。
 *
 * 话术（cover letter）已解耦为独立资源，不再内嵌在匹配分析里，
 * 由 `/api/cover-letters` 单独生成与存储（见下方 CoverLetter 类型）。
 */
export interface MatchAnalysis {
  role?: string;
  /** 匹配得分：后端约定为 0~1 的浮点数（0.595 表示 59.5%），展示时需要 ×100 */
  score?: number;
  requirements?: MatchRequirement[];
  summary?: string;
}

export interface MatchResult {
  id: string;
  title: string;
  keywords: string[];
  /** Agent 产出的匹配后简历，markdown 文本 */
  markdownContent: string;
  /** 匹配分析（岗位角色、得分、匹配项、总结），由后端 resume_match 节点产出 */
  matchAnalysis?: MatchAnalysis | null;
  /** 用户是否已确认接受该匹配结果 */
  accepted: boolean;
  /** 本次匹配后剩余的积分（-1 表示无限制），失败时不存在 */
  remainingCredits?: number;
  /** 归属岗位卡 id（写链路自动挂载；未命中历史/未开启时为 null） */
  jobId: string | null;
  createdAt: string;
}

export interface CreateMatchPayload {
  /** 匹配基准简历文本（从已上传简历中选取的 markdown 文本） */
  resumeText: string;
  jdText: string;
  title?: string;
  /** JD 截图 data URL（最多 4 张）；后端先转写为文本再并入 jdText */
  jdImages?: string[];
}

// ---------- 话术（JD 话术，与匹配解耦的独立资源） ----------
/** 话术场景：打招呼 / 跟进 / 邀约，与后端 COVER_LETTER_SCENES 取值一致 */
export type CoverLetterScene = "greeting" | "followup" | "interview";

/**
 * 话术资源：字段与后端 `app/schemas/agent.py` 的 CoverLetterResult 对齐。
 * 话术由 `/api/cover-letters` 独立生成、存储，不依赖匹配结果。
 */
export interface CoverLetter {
  id: string;
  content: string;
  scene: CoverLetterScene;
  /** 生成所用模型（审计用），可能为 null */
  model: string | null;
  /** 关联的衍生简历（匹配结果）id，可能为空 */
  derived_resume_id: string | null;
  /** 生成时快照的简历文本，可能为空 */
  resume_text: string | null;
  /** 生成时快照的岗位描述，可能为空 */
  jd_text: string | null;
  /** 归属岗位卡 id（写链路自动挂载；未命中历史/未开启时为 null） */
  job_id: string | null;
  created_at: string;
  updated_at: string;
  /** 本次生成/重生成后剩余积分（-1=无限制）；非消耗型操作不返回 */
  remaining_credits?: number | null;
}

export interface CreateCoverLetterPayload {
  resume_text: string;
  jd_text: string;
  /** JD 截图 data URL（最多 4 张）；后端先转写为文本再并入 jd_text */
  jd_images?: string[];
  scene?: CoverLetterScene;
  /** 关联衍生简历（匹配结果）id，可选；传入时须为本人的记录 */
  derived_resume_id?: string;
}

export interface RegenerateCoverLetterPayload {
  scene?: CoverLetterScene;
}

export async function createCoverLetter(
  payload: CreateCoverLetterPayload
): Promise<CoverLetter> {
  return request("/api/cover-letters", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function listCoverLetters(
  derivedResumeId?: string,
  jobId?: string
): Promise<CoverLetter[]> {
  const params = new URLSearchParams();
  if (derivedResumeId) params.set("derived_resume_id", derivedResumeId);
  if (jobId) params.set("job_id", jobId);
  const qs = params.toString();
  return request(`/api/cover-letters${qs ? `?${qs}` : ""}`);
}

export async function getCoverLetter(id: string): Promise<CoverLetter> {
  return request(`/api/cover-letters/${id}`);
}

export async function updateCoverLetter(
  id: string,
  patch: { content: string }
): Promise<CoverLetter> {
  return request(`/api/cover-letters/${id}`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export async function deleteCoverLetter(
  id: string
): Promise<{ id: string; deleted: boolean }> {
  return request(`/api/cover-letters/${id}`, { method: "DELETE" });
}

export async function regenerateCoverLetter(
  id: string,
  payload?: RegenerateCoverLetterPayload
): Promise<CoverLetter> {
  return request(`/api/cover-letters/${id}/regenerate`, {
    method: "POST",
    body: JSON.stringify(payload ?? {}),
  });
}

export async function createMatch(payload: CreateMatchPayload): Promise<MatchResult> {
  const result = await request<MatchResult>("/api/derived-resumes", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  void trackGrowthEvent("first_match_success");
  return result;
}

export async function listDerivedResumes(): Promise<DerivedResumeSummary[]> {
  return request("/api/derived-resumes");
}

export async function getDerivedResume(id: string): Promise<MatchResult> {
  return request(`/api/derived-resumes/${id}`);
}

export async function updateDerivedResume(
  id: string,
  patch: { markdownContent?: string; title?: string }
): Promise<{ id: string }> {
  return request(`/api/derived-resumes/${id}`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

/** 确认接受匹配结果（接受即落库为我的简历，返回落库的 master resume id） */
export async function acceptMatch(
  id: string,
  accepted = true
): Promise<{
  id: string;
  accepted: boolean;
  masterResumeId: string | null;
  deduped: boolean;
}> {
  return request(`/api/derived-resumes/${id}/accept`, {
    method: "POST",
    body: JSON.stringify({ accepted }),
  });
}

// ---------- 岗位卡（Job Tracking：以 JD 为中心的机会管理） ----------
/** 岗位状态枚举（V2 4 态），与后端 app/models/job.py::JOB_STATUSES 严格对齐 */
export type JobStatus = "greeting_sent" | "resume_ready" | "applied" | "closed";

/** 岗位卡下的话术子记录（详情内嵌） */
export interface JobCoverLetterBrief {
  id: string;
  scene: CoverLetterScene;
  content: string;
  created_at: string;
}

/** 岗位卡下的定制简历子记录（详情内嵌，含匹配分析回看） */
export interface JobDerivedResumeBrief {
  id: string;
  title: string;
  accepted: boolean;
  /** 匹配分析（MatchResult 结构）；V2 前历史记录为 None */
  analysis: MatchAnalysis | null;
  markdown_content: string;
  created_at: string;
}

/**
 * 岗位摘要：字段与后端 `app/schemas/job.py::JobSummary` 对齐。
 * 列表与详情结构一致（jd_text 全量返回，供「恢复 JD 上下文」直接使用）。
 */
export interface JobSummary {
  id: string;
  user_id: string;
  title: string;
  company: string;
  status: JobStatus;
  /** 归一化后的 JD 全文（前端「恢复 JD 上下文」直接回填此字段） */
  jd_text: string;
  created_at: string;
  updated_at: string;
  /** 聚合字段（列表一次返回，避免 N+1） */
  cover_letter_count: number;
  derived_count: number;
  /** 该卡子记录最大 created_at，无则取 jobs.updated_at */
  last_activity_at: string | null;
  /** 是否有已接受的衍生简历（前端决定徽章展示） */
  latest_acceptance: boolean;
}

/** 岗位详情：摘要 + 内嵌子记录（话术 / 定制简历含匹配分析），供详情区一次渲染 */
export interface JobDetail extends JobSummary {
  cover_letters: JobCoverLetterBrief[];
  derived_resumes: JobDerivedResumeBrief[];
}

/** 岗位更新：PATCH 仅允许元数据（title/company）；状态经 mark/reopen 语义端点 */
export interface JobUpdate {
  title?: string;
  company?: string;
}

/** 手动确认投递结果：applied=投递成功（须先有定制简历）；closed=失败/放弃归档 */
export type JobMarkOutcome = "applied" | "closed";

export interface JobDetectResult {
  job_id: string | null;
}

/** 会话列表单行（侧栏数据源；与岗位列表区别：只返回有消息的 job） */
export interface ConversationSummary {
  job_id: string;
  title: string;
  company: string;
  status: JobStatus;
  last_message_at: string;
  last_preview: string;
  step_count: number;
  msg_count: number;
}

export interface ConversationList {
  items: ConversationSummary[];
  next_cursor: string | null;
}

/**
 * 会话列表：游标分页，按 last_message_at desc。
 * 新消息会让 offset 列表重排，因此用 (last_message_at, job_id) 复合游标。
 */
export async function listConversations(
  limit = 30,
  cursor: string | null = null,
  q?: string
): Promise<ConversationList> {
  const qs = [`limit=${limit}`];
  if (cursor) qs.push(`cursor=${encodeURIComponent(cursor)}`);
  const term = q?.trim();
  if (term) qs.push(`q=${encodeURIComponent(term)}`);
  return request(`/api/conversations?${qs.join("&")}`);
}

/**
 * 活跃岗位列表（归档 closed 不出现），按最近活跃 desc。
 * includeClosed=true 时额外返回已归档卡（置于列表后，供「重新开启」入口）。
 */
export async function listJobs(includeClosed = false): Promise<JobSummary[]> {
  const qs = includeClosed ? "?include_closed=true" : "";
  return request(`/api/jobs${qs}`);
}

export async function getJob(id: string): Promise<JobDetail> {
  return request(`/api/jobs/${id}`);
}

export async function updateJob(id: string, patch: JobUpdate): Promise<JobDetail> {
  return request(`/api/jobs/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

/** 手动确认投递结果（V2 仅剩的两个手动状态写入）；返回更新后的岗位摘要 */
export async function markJob(
  id: string,
  outcome: JobMarkOutcome
): Promise<JobSummary> {
  return request(`/api/jobs/${id}/mark`, {
    method: "POST",
    body: JSON.stringify({ outcome }),
  });
}

/** 重新开启已结束的岗位（按有无定制简历回 resume_ready / greeting_sent） */
export async function reopenJob(id: string): Promise<JobSummary> {
  return request(`/api/jobs/${id}/reopen`, { method: "POST" });
}

/**
 * 删除岗位卡。
 * - purge 缺省/ false：仅删卡片，子记录 job_id 置空转「未归类」，话术/匹配资产保留；
 * - purge=true：级联删除该卡下全部话术与匹配记录（已接受简历在「我的简历」的副本不受影响）。
 */
export async function deleteJob(
  id: string,
  purge = false
): Promise<{ id: string; purged: boolean; deleted: boolean }> {
  const qs = purge ? "?purge=true" : "";
  return request(`/api/jobs/${id}${qs}`, { method: "DELETE" });
}

/** 按归一化 jd_text 查重：命中返回 job_id，未命中返回 null */
export async function detectJob(jdText: string): Promise<JobDetectResult> {
  return request("/api/jobs/detect", {
    method: "POST",
    body: JSON.stringify({ jd_text: jdText }),
  });
}

// ---------- 投递统计（Delivery Analytics） ----------
/**
 * 统计区间与汇总：字段与后端 `app/schemas/job.py::JobStats` 严格对齐。
 * 口径的权威说明见 `docs/ANALYTICS.md`；此处只做类型映射，不在前端二次计算。
 */
export interface JobStatsRange {
  days: number;
  /** 本地日历日 YYYY-MM-DD（闭区间起点） */
  start: string;
  end: string;
  /** 后端实际生效的时区偏移（分钟） */
  tz_offset: number;
}

export interface JobStatsTotals {
  jobs: number;
  active: number;
  /** 所选时间段新建的岗位 cohort 中，当前仍处于进行中阶段的卡数 */
  active_now: number;
  /** 所选时间段新建的岗位 cohort 中，当前状态仍为「已投递」的卡数 */
  applied_now: number;
  /** 所选时间段新建的岗位 cohort 中，当前状态为「已结束」的卡数 */
  closed_now: number;
  /** 全部现存岗位历史上曾投递过的卡数；保留用于总览 KPI */
  applied_ever: number;
  closed_ever: number;
  applied_in_range: number;
  created_in_range: number;
  closed_in_range: number;
  /** applied_ever / jobs，0~1 */
  applied_rate: number;
  /** 建卡 → 首次确认投递 的平均天数；无投递记录为 null */
  avg_days_to_apply: number | null;
  /** 每张已投递卡平均产出多少份定制简历；无投递记录为 null */
  avg_derived_per_applied: number | null;
  cover_letters: number;
  cover_letter_jobs: number;
  derived_resumes: number;
  /** 日期为近似值（迁移按 updated_at 回填）的岗位卡数 */
  backfilled_jobs: number;
}

export interface JobDailyPoint {
  date: string;
  created: number;
  greeting: number;
  resume_ready: number;
  applied: number;
  closed: number;
  /** 当日含回填事件 ⇒ 日期为近似值，图表以斜纹底纹区分 */
  backfill: boolean;
}

export interface JobFunnelStage {
  key: "created" | "resume_ready" | "applied";
  count: number;
  rate: number;
}

export interface JobStreak {
  current: number;
  best: number;
}

export interface JobStats {
  range: JobStatsRange;
  totals: JobStatsTotals;
  /** 所选时间段新建岗位 cohort 的当前存量状态分布，键恒为四个状态的并集 */
  status_distribution: Record<JobStatus, number>;
  /** 累计到达口径，单调不增 */
  funnel: JobFunnelStage[];
  /** 区间内每一天（缺日补零，按日期升序） */
  daily: JobDailyPoint[];
  /** 周一…周日（长度恒为 7） */
  weekday: number[];
  streak: JobStreak;
}

/**
 * 统计区间白名单，与后端 `app/services/job_stats.py::ALLOWED_DAYS` 保持一致。
 * 上限 180 = 归档岗位保留期（JOB_RETENTION_DAYS）：更早的事件已随过期归档卡
 * 清理，长于保留期的区间会缺数，故刻意不提供。
 */
export const ANALYTICS_DAYS = [7, 14, 30, 90, 180] as const;
export type AnalyticsDays = (typeof ANALYTICS_DAYS)[number];

/**
 * 拉取投递统计。
 *
 * `tzOffset` 传 **分钟且东为正**（与后端一致），浏览器可直接用
 * `-new Date().getTimezoneOffset()` 得到；不传则后端按 UTC+8 处理。
 * 必须显式传：库里存 UTC，若由后端假定时区，跨时区用户的「某天」会被算错。
 */
export async function getJobStats(
  days: AnalyticsDays | number = 30,
  tzOffset?: number
): Promise<JobStats> {
  const params = new URLSearchParams({ days: String(days) });
  const offset =
    tzOffset ?? (typeof window !== "undefined" ? -new Date().getTimezoneOffset() : 480);
  params.set("tz_offset", String(offset));
  return request(`/api/jobs/stats?${params.toString()}`);
}

// ---------- 简历匹配可观测性 ----------
export interface MatchObservabilityRange extends JobStatsRange {}

export interface MatchObservabilityOverview {
  total: number;
  success: number;
  error: number;
  running: number;
  success_rate: number;
  avg_latency_ms: number | null;
  p95_latency_ms: number | null;
  total_tokens: number;
  avg_tokens: number | null;
  avg_score: number | null;
}

export interface MatchDailyPoint {
  date: string;
  total: number;
  success: number;
  error: number;
  avg_latency_ms: number | null;
}

export interface MatchStepSummary {
  step_key: string;
  calls: number;
  success: number;
  error: number;
  success_rate: number;
  avg_latency_ms: number | null;
}

export interface MatchQuality {
  matched: number;
  weak: number;
  missing: number;
  unsupported: number;
  total_requirements: number;
}

export interface MatchRunSummary {
  id: string;
  job_id: string | null;
  job_title: string;
  company: string;
  job_status: JobStatus | null;
  status: "running" | "success" | "error";
  score: number | null;
  latency_ms: number;
  total_tokens: number;
  started_at: string | null;
  completed_at: string | null;
  error_type: string | null;
}

export interface MatchObservability {
  range: MatchObservabilityRange;
  overview: MatchObservabilityOverview;
  daily: MatchDailyPoint[];
  steps: MatchStepSummary[];
  quality: MatchQuality;
  outcome: {
    success_runs: number;
    applied_runs: number;
    applied_rate: number;
  };
  recent_runs: MatchRunSummary[];
}

export interface MatchRunDetail {
  run: MatchRunSummary;
  quality: MatchQuality;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    model: string;
  };
  error: { type: string | null; message: string | null };
  steps: Array<{
    step_key: string;
    status: string;
    attempt: number;
    latency_ms: number;
    started_at: string | null;
    completed_at: string | null;
    error_type: string | null;
  }>;
}

export async function getMatchObservability(
  days: AnalyticsDays | number = 30,
  tzOffset?: number
): Promise<MatchObservability> {
  const params = new URLSearchParams({ days: String(days) });
  params.set(
    "tz_offset",
    String(tzOffset ?? (typeof window !== "undefined" ? -new Date().getTimezoneOffset() : 480))
  );
  return request(`/api/derived-resumes/observability?${params.toString()}`);
}

export async function getMatchRunDetail(runId: string): Promise<MatchRunDetail> {
  return request(`/api/derived-resumes/observability/runs/${runId}`);
}

// ---------- AI 翻译可观测性 ----------
// 口径与后端 app/services/ai_stats.py 对齐：字段统计来自 llm_usage.detail，
// 只含字段路径与计数，不含简历正文。
export interface TranslationSummary {
  target_lang: string | null;
  fields_total: number;
  fields_translated: number;
  fields_unchanged: number;
  fields_missing: number;
}

export type AiCallStatus = "success" | "error" | "running";

export interface AiCallSummary {
  id: string;
  endpoint: string;
  user_id: string;
  status: AiCallStatus;
  error_type: string | null;
  model: string;
  latency_ms: number;
  total_tokens: number;
  /** 生效 prompt 指纹：用来判断「行为变了」是不是「指令变了」导致 */
  prompt_version: string | null;
  created_at: string | null;
  /** false 表示旧记录（观测上线前），页面应显示「无明细」而不是「0 字段」 */
  detail_available: boolean;
  summary: TranslationSummary | null;
}

export interface TranslationDailyPoint {
  date: string;
  total: number;
  success: number;
  error: number;
  total_tokens: number;
}

export interface TranslationObservability {
  range: JobStatsRange;
  scope: "self" | "global";
  overview: {
    total: number;
    success: number;
    error: number;
    success_rate: number;
    avg_latency_ms: number | null;
    p95_latency_ms: number | null;
    total_tokens: number;
    fields_total: number;
    fields_translated: number;
    fields_unchanged: number;
    fields_missing: number;
    unchanged_rate: number;
    avg_fields_per_call: number | null;
  };
  daily: TranslationDailyPoint[];
  unchanged_groups: Array<{ group: string; count: number }>;
  recent_calls: AiCallSummary[];
}

export interface TranslationCallDetail {
  call: AiCallSummary;
  detail: Record<string, unknown> | null;
  unchanged_keys: string[];
  unchanged_keys_truncated: number;
  truncated: boolean;
}

export interface AdminAiEndpointRow {
  endpoint: string;
  calls: number;
  success: number;
  error: number;
  total_tokens: number;
  success_rate: number;
  avg_latency_ms: number | null;
}

export interface AdminAiObservability {
  range: JobStatsRange;
  overview: {
    total: number;
    success: number;
    error: number;
    total_tokens: number;
    endpoints: number;
  };
  endpoints: AdminAiEndpointRow[];
  failures: AiCallSummary[];
  recent_calls: AiCallSummary[];
}

function observabilityParams(
  days: AnalyticsDays | number,
  tzOffset?: number
): URLSearchParams {
  const params = new URLSearchParams({ days: String(days) });
  params.set(
    "tz_offset",
    String(
      tzOffset ?? (typeof window !== "undefined" ? -new Date().getTimezoneOffset() : 480)
    )
  );
  return params;
}

export async function getTranslationObservability(
  days: AnalyticsDays | number = 30,
  tzOffset?: number
): Promise<TranslationObservability> {
  return request(
    `/api/ai/translate/observability?${observabilityParams(days, tzOffset).toString()}`
  );
}

export async function getTranslationCallDetail(
  callId: string
): Promise<TranslationCallDetail> {
  return request(`/api/ai/translate/observability/calls/${callId}`);
}

export async function getAdminAiObservability(
  days: AnalyticsDays | number = 30,
  tzOffset?: number,
  endpoint?: string
): Promise<AdminAiObservability> {
  const params = observabilityParams(days, tzOffset);
  if (endpoint) params.set("endpoint", endpoint);
  return request(`/api/admin/ai/observability?${params.toString()}`);
}

// ---------- 统一可观测性（traces/spans） ----------
// 口径与后端 app/services/observability_stats.py 对齐：从 traces/spans 聚合出
// 成功率 + 节点执行状态（P50/P95/重试/错误归因）+ 成本用量三类信号。

export type ObservabilityStatus = "running" | "success" | "error";

export interface ObservabilityOverview {
  total: number;
  success: number;
  error: number;
  running: number;
  success_rate: number;
  avg_latency_ms: number | null;
  p95_latency_ms: number | null;
  total_tokens: number;
  span_count: number;
}

export interface ObservabilityNode {
  step_key: string;
  calls: number;
  success: number;
  error: number;
  attempts_total: number;
  total_tokens: number;
  success_rate: number;
  avg_latency_ms: number | null;
  p50_latency_ms: number | null;
  p95_latency_ms: number | null;
  avg_attempt: number | null;
  error_types: Array<[string, number]>;
}

export interface ObservabilityEndpoint {
  endpoint: string;
  calls: number;
  success: number;
  error: number;
  total_tokens: number;
  success_rate: number;
  avg_latency_ms: number | null;
}

export interface ObservabilityTraceSummary {
  id: string;
  endpoint: string;
  user_id: string;
  status: ObservabilityStatus;
  error_type: string | null;
  model: string;
  latency_ms: number;
  prompt_version: string | null;
  context_id: string | null;
  started_at: string | null;
  completed_at: string | null;
  detail_available: boolean;
  detail: Record<string, unknown> | null;
}

export interface Observability {
  range: JobStatsRange;
  scope: "self" | "global";
  overview: ObservabilityOverview;
  nodes: ObservabilityNode[];
  endpoints: ObservabilityEndpoint[];
  cost: {
    total_tokens: number;
    prompt_tokens: number;
    completion_tokens: number;
    by_node: Array<{ step_key: string; total_tokens: number }>;
  };
  daily: TranslationDailyPoint[];
  recent_traces: ObservabilityTraceSummary[];
}

export interface TraceDetail {
  trace: ObservabilityTraceSummary;
  spans: Array<{
    id: string;
    step_key: string;
    status: string;
    attempt: number;
    latency_ms: number;
    started_at: string | null;
    completed_at: string | null;
    total_tokens: number;
    model: string;
    error_type: string | null;
  }>;
}

export async function getObservability(
  days: AnalyticsDays | number = 30,
  tzOffset?: number,
  endpoint?: string
): Promise<Observability> {
  const params = observabilityParams(days, tzOffset);
  if (endpoint) params.set("endpoint", endpoint);
  return request(`/api/observability?${params.toString()}`);
}

export async function getTraceDetail(traceId: string): Promise<TraceDetail> {
  return request(`/api/observability/traces/${traceId}`);
}

export async function getAdminObservability(
  days: AnalyticsDays | number = 30,
  tzOffset?: number,
  endpoint?: string
): Promise<Observability> {
  const params = observabilityParams(days, tzOffset);
  if (endpoint) params.set("endpoint", endpoint);
  return request(`/api/observability/admin?${params.toString()}`);
}

// ---------- 2.0 对话式入口（Agent MVP） ----------
// 契约与 app/schemas/conversation.py 一一对应；旧的表单端点仍保留一个迭代
// 作为 strangler 回滚通道（见 docs/v2/PLAN_conversation_memory.md §4.2）。
export interface ConversationMessage {
  id: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  intent: string | null;
  payload: Record<string, unknown> | null;
  /** complete | interrupted（客户端在 done 前断连时后端落片段） */
  status: string;
  created_at: string;
}

export interface ConversationHistory {
  job_id: string;
  messages: ConversationMessage[];
}

export interface UserPreferences {
  default_resume_id: string | null;
  tone: "formal" | "friendly" | "concise";
  salutation: string;
  max_length: number | null;
  updated_at: string | null;
}

/** PUT 语义：只提交显式字段；null 表示清空该字段。 */
export interface PreferencesPatch {
  tone?: string;
  salutation?: string;
  max_length?: number | null;
  default_resume_id?: string | null;
}

export interface ResumeSelection {
  resume_id: string | null;
  title: string;
  reason: string;
  fallback: boolean;
  /** auto | user（纠正） | fallback | none */
  selected_by: string;
}

export function getConversation(jobId: string): Promise<ConversationHistory> {
  return request(`/api/conversations/${encodeURIComponent(jobId)}`);
}

/** 上下文抽屉数据（与后端 build_context() 同一装配口径的真实内容）。 */
export interface ConversationContextDetail {
  job_id: string;
  job: {
    id: string;
    title: string;
    company: string;
    status: string;
    jd_text: string;
    jd_summary: string;
    jd_total_chars: number;
  };
  resume: {
    id: string;
    title: string;
    selected_by: string;
    reason: string;
  } | null;
  last_artifact: {
    type: string;
    id: string;
    created_at: string;
  } | null;
  preferences: {
    tone: string | null;
    salutation: string | null;
    max_length: number | null;
    default_resume_id: string | null;
    default_resume_title: string | null;
  };
  /** L3 自由文本长期记忆：一句一条，与固定偏好一起注入上下文 */
  memories: {
    id: string;
    content: string;
    source: string;
  }[];
  earlier: {
    turns: number;
    actions: Record<string, number>;
  };
  history: {
    role: string;
    content: string;
    intent: string | null;
    message_id: string;
  }[];
  window: {
    turn_limit: number;
    message_cap: number;
    turns_in_window: number;
    messages_in_window: number;
    messages_total: number;
  };
  excluded: {
    system: number;
    tool: number;
    interrupted: number;
    payload: number;
    out_of_window: number;
  };
  tokens: number;
}

export function getConversationContext(
  jobId: string
): Promise<ConversationContextDetail> {
  return request(`/api/conversations/${encodeURIComponent(jobId)}/context`);
}

/** 仅清消息：岗位卡、话术、匹配结果全部保留。 */
export function deleteConversation(
  jobId: string
): Promise<{ job_id: string; deleted_messages: number; assets_preserved: boolean }> {
  return request(`/api/conversations/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
  });
}

export function getPreferences(): Promise<UserPreferences> {
  return request("/api/preferences");
}

export function updatePreferences(patch: PreferencesPatch): Promise<UserPreferences> {
  return request("/api/preferences", {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

/** 长期记忆条目：一句跨会话仍成立的偏好/背景/硬性要求。 */
export interface UserMemory {
  id: string;
  content: string;
  /** user = 用户手填；agent = 对话中由工具写入 */
  source: string;
  created_at: string;
  updated_at: string;
}

export interface MemoryList {
  items: UserMemory[];
  limit: number;
  max_chars: number;
}

export function listMemories(): Promise<MemoryList> {
  return request("/api/memories");
}

export function createMemory(content: string): Promise<UserMemory> {
  return request("/api/memories", {
    method: "POST",
    body: JSON.stringify({ content }),
  });
}

export function updateMemory(id: string, content: string): Promise<UserMemory> {
  return request(`/api/memories/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ content }),
  });
}

export function deleteMemory(id: string): Promise<{ id: string; deleted: boolean }> {
  return request(`/api/memories/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/** 按 JD 单次比较式选简历（0 积分），供「换一份」入口使用。 */
export function selectResume(jdText: string): Promise<ResumeSelection> {
  return request("/api/conversations/resumes/select", {
    method: "POST",
    body: JSON.stringify({ jd_text: jdText }),
  });
}
