@echo off
chcp 65001 >nul
title NEX-SCOPE - Asistente de Inicio y Auto-Reparación

echo ============================================================
echo   🔍 NEX-SCOPE - RADAR ESTRATEGICO Y DE MONETIZACION
echo ============================================================
echo.

cd /d "%~dp0\.."

:: 1. Comprobar Node.js
where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js no esta instalado o no se encuentra en el PATH.
    echo Descargalo e instalalo desde: https://nodejs.org/
    pause
    exit /b 1
)

:: 2. Crear .env y .env.local si no existen con secretos aleatorios
if not exist ".env" (
    if exist ".env.example" copy ".env.example" ".env" >nul
)
if not exist ".env.local" (
    if exist ".env.example" copy ".env.example" ".env.local" >nul
    powershell -NoProfile -Command "$jwt = [System.Guid]::NewGuid().ToString('N') + [System.Guid]::NewGuid().ToString('N'); $worker = [System.Guid]::NewGuid().ToString('N') + [System.Guid]::NewGuid().ToString('N'); $c = Get-Content '.env.local'; $c = $c -replace '^JWT_SECRET=.*', ('JWT_SECRET=' + $jwt); $c = $c -replace '^SCHEDULER_WORKER_SECRET=.*', ('SCHEDULER_WORKER_SECRET=' + $worker); Set-Content '.env.local' $c" >nul 2>nul
)

:: 3. Instalar node_modules si no existen
if not exist "node_modules\.bin\next.cmd" (
    echo [INFO] Instalando dependencias del proyecto (npm install)...
    echo Esto puede tardar 1 o 2 minutos en la primera ejecucion...
    call npm install
    if %errorlevel% neq 0 (
        echo [ERROR] Fallo la instalacion de dependencias con npm install.
        pause
        exit /b 1
    )
    echo [OK] Dependencias instaladas correctamente.
)

:: 4. Generar Prisma Client y sincronizar DB
echo [INFO] Inicializando base de datos local SQLite (Prisma)...
call npx prisma generate
call npx prisma db push --skip-generate >nul 2>nul

:: 5. Iniciar Servidor en Modo Dev
echo.
echo [OK] NEX-SCOPE listo para operar.
echo [INFO] Abriendo servidor en http://localhost:3000 ...
echo [INFO] Presiona Ctrl+C en esta ventana para detener el servidor.
echo ============================================================
echo.

timeout /t 2 /nobreak >nul
start "" "http://localhost:3000"
set PATH=%CD%\node_modules\.bin;%PATH%
call "%CD%\node_modules\.bin\next.cmd" dev -p 3000
