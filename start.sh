#!/usr/bin/env bash
# 开发环境一键启动前后端（实时日志，Ctrl+C 关闭）
# 后端 8005（app/main.py），前端 3005（frontend/vite.config.ts）
cd "$(dirname "$0")"

# 后端
( uv run uvicorn app.main:app --host 0.0.0.0 --port 8005 --reload 2>&1 | sed -u 's/^/[后端] /' ) &
BACK=$!

# 前端：显式绑定双栈 "::"（macOS IPv6 通配默认接受 IPv4-mapped），
# 否则 Vite 默认只绑 localhost/::1 或只绑 127.0.0.1，另一类地址会连不上；
# --strictPort 防止端口被占用时静默漂移到 3006 造成「3005 打不开」。
( cd frontend && pnpm dev --port 3005 --strictPort --host :: 2>&1 | sed -u 's/^/[前端] /' ) &
FRONT=$!

echo "前后端已启动，Ctrl+C 关闭。前端 http://localhost:3005  后端 http://localhost:8005/health"

# 阻塞主脚本，直到被 Ctrl+C；退出时关掉两个服务
trap 'kill $BACK $FRONT 2>/dev/null' EXIT INT TERM
wait
