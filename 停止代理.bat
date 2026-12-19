@echo off
chcp 936 >nul
title 停止鱼鱼猫场控（代理 + 切片雷达 + 机器人）
cd /d "%~dp0"

call :stopone 9960 场控代理
call :stopone 9961 切片雷达

echo 正在关闭机器人程序...
taskkill /IM GUI-BilibiliDanmuRobot.exe /F >nul 2>nul
if errorlevel 1 (
    echo [提示] 机器人程序本来就没在运行。
) else (
    echo [完成] 机器人程序已关闭。
)

echo.
echo [完成] 全部停止，可以关闭这个窗口了。
timeout /t 4 >nul
exit /b 0

:stopone
set "PORT=%~1"
set "NAME=%~2"
set "AGENT_PID="
for /f "tokens=5" %%a in ('netstat -ano ^| findstr /r /c:":%PORT% " ^| findstr "LISTENING"') do set "AGENT_PID=%%a"
if not defined AGENT_PID (
    echo [提示] %NAME%（端口 %PORT%）没有在运行。
    exit /b 0
)
echo 正在停止 %NAME%（端口 %PORT%，PID %AGENT_PID%）...
taskkill /PID %AGENT_PID% /F >nul 2>nul
if errorlevel 1 (
    echo [失败] %NAME% 停止失败，可能要在任务管理器里手动结束。
) else (
    echo [完成] %NAME% 已停止。
)
exit /b 0
