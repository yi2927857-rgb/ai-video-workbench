@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo ==================================================
echo   AI 视频工作台 - 一键启动
echo ==================================================
echo.

set "NODE_BIN=node"
set "NPM_BIN=npm"
if exist "%~dp0runtime\node.exe" (
  set "NODE_BIN=%~dp0runtime\node.exe"
  set "PATH=%~dp0runtime;%PATH%"
)

"%NODE_BIN%" -v >nul 2>&1
if errorlevel 1 (
  echo [错误] 未检测到 Node.js 环境。
  echo 请先下载安装 Node.js 22 LTS（推荐 22.12+）：https://nodejs.org/
  echo 安装完成后重新双击本脚本即可。
  echo.
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%a in ('"%NODE_BIN%" -p "process.versions.node"') do set "NODE_MAJOR=%%a"
if !NODE_MAJOR! LSS 22 (
  echo [错误] 当前 Node.js 版本过低，本项目需要 Node.js 22.6 及以上版本。
  echo 请前往 https://nodejs.org/ 升级 Node.js 后重试。
  echo.
  pause
  exit /b 1
)

if not exist ".env" (
  if exist ".env.example" (
    copy /y ".env.example" ".env" >nul
    echo [提示] 已自动生成 .env 配置文件（可在启动后直接于页面右上角「API 设置」填写密钥）。
  )
)

if not exist "node_modules" (
  echo [1/3] 首次运行，正在安装依赖（请保持网络畅通）...
  call %NPM_BIN% install
  if errorlevel 1 (
    echo [错误] 依赖安装失败，请检查网络连接后重试。
    pause
    exit /b 1
  )
)

if not exist "dist\index.html" (
  echo [2/3] 正在构建前端页面...
  call %NPM_BIN% run build
  if errorlevel 1 (
    echo [错误] 前端构建失败。
    pause
    exit /b 1
  )
)

echo [3/3] 正在启动本地服务...
echo 启动成功后将自动打开浏览器：http://127.0.0.1:3001
echo 提示：关闭本窗口将停止服务。
echo.

start "" cmd /c "timeout /t 3 /nobreak >nul && start http://127.0.0.1:3001"
"%NODE_BIN%" --experimental-strip-types server/index.ts
pause
