@echo off
cd /d "%~dp0"
echo Starting the public tunnel for the staff website...
echo Keep this window open.
node start-tunnel.js
pause
