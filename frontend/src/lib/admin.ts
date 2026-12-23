import { API_BASE } from "./apiBase";
import { authHeaders, handleUnauthorized } from "./auth";

export type AdminRange = 1 | 7 | 30 | 90;

export interface AdminDashboard {
  range: AdminRange;
  // 全部 daily 指标按该偏移（分钟）换算的本地自然日切分。
  tzOffset: number;
  overview: {
    users: number;
    newUsers: number;
    // 所选区间活跃用户（登录或有业务行为的注册用户，按 user_id 去重）。
    activeUsers: number;
    masterResumes: number;
    derivedResumes: number;
    jobs: number;
    llmCalls: number;
    totalTokens: number;
    creditsConsumed: number;
    // 区间口径由后端给出：PV 可加总，UV 必须在整个窗口内去重。
    totalPv: number;
    uniqueVisitors: number;
  };
  // 日活 / 周活 / 月活固定按 1 / 7 / 30 天窗口独立去重，与所选区间无关。
  active: {
    dau: number;
    wau: number;
    mau: number;
  };
  daily: Array<{
    date: string;
    pv: number;
    uv: number;
    activeUsers: number;
    newUsers: number;
    matches: number;
    jobs: number;
    llmCalls: number;
  }>;
  growthFunnel: GrowthFunnel;
}

export interface GrowthFunnel {
  landingView: number;
  ctaClick: number;
  registerStart: number;
  registerSuccess: number;
  resumeCreated: number;
  firstMatchSuccess: number;
  sessionStart: number;
}

export function growthConversionRate(current: number, previous: number): number {
  if (previous <= 0) return 0;
  return Math.min(100, Math.round((Math.max(0, current) / previous) * 100));
}

export async function fetchAdminDashboard(days: AdminRange): Promise<AdminDashboard> {
  // 与同页 AI 观测一致：按浏览器本地时区切分「今日」与日界。
  const tzOffset =
    typeof window !== "undefined" ? -new Date().getTimezoneOffset() : 480;
  const response = await fetch(
    `${API_BASE}/api/admin/dashboard?days=${days}&tz_offset=${tzOffset}`,
    {
      headers: { "Content-Type": "application/json", ...authHeaders() },
    }
  );
  if (response.status === 401) handleUnauthorized();
  if (!response.ok) throw new Error("加载运营分析失败");
  return response.json() as Promise<AdminDashboard>;
}
