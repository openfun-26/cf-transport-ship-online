@echo off
chcp 65001 >nul
title 穿越火线 - 运输船 Online
cd /d "%~dp0"

echo ======================================
echo   穿越火线 - 运输船 Online
echo ======================================

where node >nul 2>nul
if errorlevel 1 (
  echo [X] 未检测到 Node.js，请先安装: https://nodejs.org ^(16 或以上^)
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node -v') do echo [OK] Node.js %%v

if not exist "node_modules\express" goto install
if not exist "node_modules\ws" goto install
goto checkdist

:install
echo [..] 首次运行，正在安装依赖，请稍候...
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo [X] 依赖安装失败，请检查网络后重试
  pause
  exit /b 1
)

:checkdist
if exist "dist\index.html" goto run
echo [..] 未发现构建产物，正在打包前端...
call npm run build

:run
if "%PORT%"=="" set PORT=3000
echo.
echo [OK] 启动成功后请访问:  http://localhost:%PORT%
echo      手机接入同一局域网访问: http://本机IP:%PORT%
echo      关闭本窗口即停止服务器
echo.
start "" "http://localhost:%PORT%"
node server.js
pause
