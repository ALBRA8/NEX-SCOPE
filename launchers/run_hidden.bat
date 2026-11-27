@echo off
cd /d "%~dp0\.."
if not exist ".env.local" (
    if exist ".env.example" copy ".env.example" ".env.local" >nul
)
set PORT=3000
set NODE_ENV=development
set PATH=%CD%\node_modules\.bin;%PATH%

start "" "http://localhost:3000"
call "%CD%\node_modules\.bin\next.cmd" dev -p 3000 > .server_log.txt 2>&1
