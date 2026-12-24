@echo off
cd /d "%~dp0"
echo Starting staff cash collection on port 3100...
echo Keep this window open.
node --env-file=.env server.js
pause
