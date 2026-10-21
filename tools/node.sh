#!/bin/sh
# 本机未安装 Node.js 时，借用 VS Code 内置的 Node 运行时（Electron 以 Node 模式运行）。
if command -v node >/dev/null 2>&1; then exec node "$@"; fi
ELECTRON_RUN_AS_NODE=1 exec "/c/Program Files/Microsoft VS Code/Code.exe" "$@"
