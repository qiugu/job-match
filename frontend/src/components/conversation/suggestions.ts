/**
 * 建议短语的上下文轮换（DESIGN §10 N-30）。
 *
 * 社区实践：示例 prompt 用过一次后应轮换，避免老用户永远面对同一组。
 * 轮换依据是「本会话尚未尝试的能力」——不是重复确认带已有的动作
 * （按缺口改写 / 记一笔已投递 / 存为我的简历），否则同一能力出现两个入口。
 *
 * 纯函数：只依赖已产出动作集合，便于不依赖渲染环境直接单测。
 */
import { COVER_LETTER_COST, RESUME_MATCH_COST } from "./types";

export interface Suggestion {
  phraseKey: string;
  fee: number;
  requiresJob: boolean;
}

export const SUGGESTIONS = {
  greeting: { phraseKey: "suggestGreeting", fee: COVER_LETTER_COST, requiresJob: false },
  match: { phraseKey: "suggestMatch", fee: RESUME_MATCH_COST, requiresJob: true },
  followup: { phraseKey: "suggestFollowup", fee: COVER_LETTER_COST, requiresJob: false },
  interview: { phraseKey: "suggestInterview", fee: COVER_LETTER_COST, requiresJob: false },
  resumes: { phraseKey: "suggestResumes", fee: 0, requiresJob: false },
} as const;

/** 一轮 done 帧里的 action；只有生成动作参与轮换，final / 工具动作不算。 */
export type UsedActions = ReadonlySet<string>;

/**
 * 恒返回三枚：先补尚未尝试的核心能力，两类都做过后转向场景化进阶。
 * 「有哪些简历」恒在第三位，保留一个零积分探索入口。
 */
export function nextSuggestions(used: UsedActions): Suggestion[] {
  const hasLetter = used.has("cover_letter");
  const hasMatch = used.has("match");

  if (!hasMatch && !hasLetter) {
    return [SUGGESTIONS.match, SUGGESTIONS.greeting, SUGGESTIONS.resumes];
  }
  if (!hasMatch) {
    return [SUGGESTIONS.match, SUGGESTIONS.followup, SUGGESTIONS.resumes];
  }
  if (!hasLetter) {
    return [SUGGESTIONS.greeting, SUGGESTIONS.followup, SUGGESTIONS.resumes];
  }
  return [SUGGESTIONS.followup, SUGGESTIONS.interview, SUGGESTIONS.resumes];
}
