#!/usr/bin/env bash
# 穿越火线 · 运输船 Online —— 一键启动脚本 (macOS / Linux)
set -e
cd "$(dirname "$0")"

echo "======================================"
echo "  穿越火线 · 运输船 Online"
echo "======================================"

# 检查 Node.js
if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装：https://nodejs.org (≥16)"
  exit 1
fi
echo "[就绪] Node.js $(node -v)"

# 安装依赖（node_modules 不存在或缺少 express 时）
if [ ! -d node_modules/express ] || [ ! -d node_modules/ws ]; then
  echo "[安装] 首次运行，正在安装依赖（约 10 秒）…"
  npm install --no-audit --no-fund
fi

# 前端产物检查
if [ ! -f dist/index.html ]; then
  echo "[构建] 未发现构建产物，正在打包前端…"
  npm run build
fi

PORT="${PORT:-3000}"
echo ""
echo "[启动] 成功后请访问:  http://localhost:$PORT"
echo "   手机接入同一局域网访问:  http://<本机IP>:$PORT"
echo "   按 Ctrl+C 停止服务器"
echo ""
# 延迟 1.2 秒后自动打开浏览器（macOS / Linux）
( sleep 1.2; open "http://localhost:$PORT" 2>/dev/null || xdg-open "http://localhost:$PORT" 2>/dev/null || true ) &
PORT=$PORT exec node server.js
