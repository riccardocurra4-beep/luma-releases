@echo off
title Luma PWA
cd /d "%~dp0"
echo Avvio Luma PWA...
start "" http://localhost:3000
node server.js
pause
