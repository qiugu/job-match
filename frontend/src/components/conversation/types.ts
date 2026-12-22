/**
 * 工序台的数据模型（docs/v2/DESIGN_conversation_page.md §5 / §8）。
 *
 * 关键口径（最易错，改动前先读）：
 * - 一格 = 一次 Reason（后端 run.steps），不是帧数。一次工具调用会发
 *   reasoning + tool_call + tool_result 三帧，但仍只算一步；
 * - select_resume 在生成分支内部，只有 resume_selected 帧，**不占步数**，
 *   画成生成格内的折角子行；
 * - 首轮 create_job 在 run_react 之前，标「前置 · 不占步数」。
 */

export type TurnStatus =
  | "running"
  | "awaiting"
  | "done"
  | "capped"
  | "error"
  | "interrupted"
  | "offdomain";

/** 一步工序：思考 / 动作 / 观察 / 计费，一步一行。 */
export interface TurnStep {
  id: string;
  reasoning: string;
  tool?: string;
  toolArgs?: Record<string, unknown>;
  observation?: string;
  /** 参数解析子行（resume_selected），不占步数 */
  parse?: { title: string; reason: string };
  /** 生成阶段进度（stage 帧，如「正在解析 JD…」），属于运行流程的一部分，流结束后保留 */
  stages?: string[];
  /** 生成行标记 */
  generation?: { action: string; fee: number };
  /** 首轮建档的前置工具，不占步数 */
  preamble?: boolean;
}

/**
 * 匹配产物的结构化数据（action = match）：由后端 done 帧 / 历史消息 payload 提供，
 * 在对话内直接渲染匹配度、匹配项、优化理由与优化后简历（不再要求去岗位卡查看）。
 */
export interface MatchDeliverableData {
  analysis: import("@/lib/jobmatch").MatchAnalysis | null;
  keywords: string[];
  /** 优化后简历 markdown */
  markdownContent: string;
  /** 选用的主简历 id / 标题（原文用于计算改动明细） */
  resumeId?: string;
  resumeTitle?: string;
  /** 匹配产物 id（DerivedResume），「编辑简历」先据此采纳落库再进编辑器 */
  derivedId?: string;
}

/** 排队待发送的用户消息（Agent 回复期间输入的内容，本轮结束后依次发出）。 */
export interface QueuedMessage {
  id: string;
  content: string;
}

export interface Deliverable {
  content: string;
  action: string;
  cost: number;
  remainingCredits?: number;
  pending: boolean;
  interrupted: boolean;
  title?: string;
  /** 仅 action = match 时存在 */
  match?: MatchDeliverableData;
}

export interface ConversationTurn {
  id: string;
  number: number;
  jobId?: string;
  /** 用户输入（3px 墨规引文） */
  request: string;
  steps: TurnStep[];
  deliverable: Deliverable;
  status: TurnStatus;
  notice?: string;
  /** 状态推进条：from → to（只读事件的结果） */
  transition?: { from: string; to: string };
  /** 用户消息时间（ISO；历史来自 created_at，在线取发送时刻） */
  createdAt?: string;
  /** Agent 回复完成时间（ISO；历史来自 assistant.created_at，在线取 done 时刻） */
  repliedAt?: string;
  /**
   * 本页在线发起的轮次（非历史恢复）：产物卡正文需要平滑展开，
   * 避免推理模型「正文集中在一瞬间到达」看起来像没在流式（见 useRevealText）。
   */
  live?: boolean;
}

export const MAX_STEPS = 5;
export const COVER_LETTER_COST = 1;
export const RESUME_MATCH_COST = 5;

export function feeForAction(action: string): number {
  if (action === "match") return RESUME_MATCH_COST;
  if (action === "cover_letter") return COVER_LETTER_COST;
  return 0;
}

/** 当前步序号（= 已收到的 reasoning 帧数），首轮 create_job 不计入。 */
export function stepCount(turn: ConversationTurn): number {
  return turn.steps.filter((s) => !s.preamble).length;
}
