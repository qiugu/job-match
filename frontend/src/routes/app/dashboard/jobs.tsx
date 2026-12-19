import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * 旧「岗位卡」一级菜单已移除（DESIGN v3 §1.2）：岗位是会话属性，
 * 看板是同一数据集的视图。保留路由做 1:1 重定向，避免旧书签 404。
 */
export const Route = createFileRoute("/app/dashboard/jobs")({
  beforeLoad: () => {
    throw redirect({
      to: "/app/dashboard/match",
      search: { view: "board", job: undefined },
    });
  },
});
