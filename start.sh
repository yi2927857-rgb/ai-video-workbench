#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "=================================================="
echo "  AI 视频工作台 - 一键启动"
echo "=================================================="

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node.js 22.6+：https://nodejs.org/"
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "[错误] 当前 Node.js 版本过低，需要 Node.js 22.6+。"
  exit 1
fi

if [ ! -f ".env" ] && [ -f ".env.example" ]; then
  cp .env.example .env
  echo "[提示] 已生成 .env（可在页面右上角「API 设置」中直接填写密钥）"
fi

if [ ! -d "node_modules" ]; then
  echo "[1/3] 首次运行，正在安装依赖..."
  npm install
fi

if [ ! -f "dist/index.html" ]; then
  echo "[2/3] 正在构建前端..."
  npm run build
fi

echo "[3/3] 启动服务：http://127.0.0.1:${PORT:-3001}"
(
  sleep 2
  if command -v open >/dev/null 2>&1; then
    open "http://127.0.0.1:${PORT:-3001}" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://127.0.0.1:${PORT:-3001}" >/dev/null 2>&1 || true
  fi
) &

exec node --experimental-strip-types server/index.ts
