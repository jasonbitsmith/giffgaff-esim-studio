#!/bin/bash
cd "$(dirname "$0")"
PORT_NUM="${PORT:-8765}"
echo "正在启动 Giffgaff eSIM 极简转码工具 (http://127.0.0.1:${PORT_NUM})..."
(sleep 1 && open "http://127.0.0.1:${PORT_NUM}") &
exec node src/server.js
