@echo off
title 鱼鱼猫代理 - 运行中

:: 切换到脚本所在目录（不依赖写死的路径）
cd /d "%~dp0"

:: 端口：默认 9960，也可以带参数启动，例如：启动代理.bat 9961
set AGENT_PORT=9960
if not "%~1"=="" set AGENT_PORT=%~1
set PORT=%AGENT_PORT%

echo ========================================
echo   鱼鱼猫代理启动器
echo ========================================
echo.

:: 检查 node 是否安装
where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 没有检测到 Node.js
    echo 请先安装 Node.js：https://nodejs.org
    echo.
    pause
    exit /b 1
)

:: 检查代理脚本是否存在
if not exist "proxy-fix.js" (
    echo [错误] 当前目录下找不到 proxy-fix.js
    echo 请确认 启动代理.bat 和 proxy-fix.js 在同一个文件夹里
    echo 当前目录：%cd%
    echo.
    pause
    exit /b 1
)

:: 已经在运行就不重复启动（否则会端口冲突）
netstat -ano | findstr /r /c:":%AGENT_PORT% " | findstr "LISTENING" >nul
if not errorlevel 1 (
    echo [提示] 代理已经在运行了（端口 %AGENT_PORT% 被占用）。
    echo 监控面板：http://localhost:%AGENT_PORT%/dashboard
    echo.
    echo 想重启：先双击 停止代理.bat，再运行本脚本。
    start "" http://localhost:%AGENT_PORT%/dashboard
    echo.
    pause
    exit /b 0
)

:: 检查依赖是否安装
if not exist "node_modules\express" (
    echo [提示] 首次运行，正在安装依赖...
    call npm install express
    if errorlevel 1 (
        echo [错误] 依赖安装失败，请检查网络
        pause
        exit /b 1
    )
    echo.
)

echo 正在启动代理...
echo 启动后请勿关闭这个窗口，关闭窗口 = 停止代理
echo 监控面板：http://localhost:%AGENT_PORT%/dashboard
echo.
echo ----------------------------------------
echo.

:: 启动代理
node proxy-fix.js

:: 如果 node 异常退出，暂停让用户看到错误
echo.
echo ----------------------------------------
echo 代理已退出。按任意键关闭窗口。
pause >nul
