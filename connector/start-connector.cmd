@echo off
title Solvance gateway connector
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is missing. Install the LTS version from https://nodejs.org and start this again. & pause & exit /b 1)
if not exist connector.env (copy connector.env.example connector.env >nul & echo Fill in the key, the user name and the password, save the file, and start this again. & notepad connector.env & exit /b 1)
:start
node --env-file=connector.env dinstar-connector.mjs
echo The connector stopped. It starts again in 10 seconds. Close this window to end it.
timeout /t 10 >nul
goto start
