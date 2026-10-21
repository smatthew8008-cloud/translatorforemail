@echo off
rem 本机未安装 Node.js 时，借用 VS Code 内置的 Node 运行时。
where node >nul 2>nul && (node %* & exit /b %errorlevel%)
set ELECTRON_RUN_AS_NODE=1
"C:\Program Files\Microsoft VS Code\Code.exe" %*
