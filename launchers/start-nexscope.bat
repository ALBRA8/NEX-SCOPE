@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
title NEX-SCOPE Launcher

REM ============================================================
REM  NEX-SCOPE - Launcher Windows (doble click)
REM  - Verifica Node + Git
REM  - Clona o actualiza el repo desde GitHub
REM  - Instala dependencias con npm
REM  - Inicializa la base de datos SQLite
REM  - Levanta el servidor Next.js + scheduler worker via .vbs
REM  - Abre el navegador
REM ============================================================

set "REPO_URL=https://github.com/ALBRA8/NEX-SCOPE.git"
set "INSTALL_DIR=%USERPROFILE%\NEX-SCOPE"
set "PORT=3000"
set "GIT_BRANCH=main"

echo.
echo ============================================================
echo   NEX-SCOPE - Iniciando...
echo ============================================================
echo.

REM --- 1. Verificar Node.js ---
where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js no esta instalado.
    echo Descargalo desde: https://nodejs.org/es/download
    pause
    exit /b 1
)
for /f "tokens=*" %%v in ('node -v') do set "NODE_VER=%%v"
echo [OK] Node.js !NODE_VER! detectado.

REM --- 2. Verificar Git ---
where git >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Git no esta instalado.
    echo Descargalo desde: https://git-scm.com/download/win
    pause
    exit /b 1
)
echo [OK] Git detectado.

REM --- 3. Clonar o actualizar el repo ---
if not exist "%INSTALL_DIR%\.git" (
    echo.
    echo [..] Descargando NEX-SCOPE por primera vez en: %INSTALL_DIR%
    git clone --branch %GIT_BRANCH% %REPO_URL% "%INSTALL_DIR%"
    if errorlevel 1 (
        echo [ERROR] No se pudo clonar el repo. Verifica tu conexion.
        pause
        exit /b 1
    )
    echo [OK] Repo descargado.
) else (
    echo.
    echo [..] Actualizando NEX-SCOPE a la ultima version...
    cd /d "%INSTALL_DIR%"
    git fetch origin %GIT_BRANCH% >nul 2>nul
    git reset --hard origin/%GIT_BRANCH% >nul 2>nul
    git pull origin %GIT_BRANCH% >nul 2>nul
    echo [OK] Repo actualizado.
)

cd /d "%INSTALL_DIR%"

REM --- 4. Crear .env.local si no existe ---
if not exist ".env.local" (
    echo.
    echo [..] Generando secretos aleatorios (JWT_SECRET y SCHEDULER_WORKER_SECRET) y creando .env.local...
    set "RAND_SECRET="
    for /f "usebackq delims=" %%S in (`powershell -NoProfile -Command "[System.Guid]::NewGuid().ToString('N') + [System.Guid]::NewGuid().ToString('N')"` ) do set "RAND_SECRET=%%S"
    if not defined RAND_SECRET (
        for /f "usebackq delims=" %%S in (`powershell -NoProfile -Command "$b = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { '{0:x2}' -f $_ })"` ) do set "RAND_SECRET=%%S"
    )
    set "RAND_JWT="
    for /f "usebackq delims=" %%J in (`powershell -NoProfile -Command "[System.Guid]::NewGuid().ToString('N') + [System.Guid]::NewGuid().ToString('N')"` ) do set "RAND_JWT=%%J"
    if not defined RAND_JWT (
        for /f "usebackq delims=" %%J in (`powershell -NoProfile -Command "$b = New-Object byte[] 32; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { '{0:x2}' -f $_ })"` ) do set "RAND_JWT=%%J"
    )
    (
        echo # Configuracion de NEX-SCOPE
        echo NEXT_PUBLIC_APP_URL=http://localhost:3000
        echo DATABASE_URL=file:./db/custom.db
        echo JWT_SECRET=!RAND_JWT!
        echo JWT_EXPIRES_IN=7d
        echo.
        echo # YouTube Data API v3
        echo YOUTUBE_API_KEY=
        echo.
        echo # Scheduler worker secret ^>= 16 chars ^(generado aleatoriamente^)
        echo SCHEDULER_WORKER_SECRET=!RAND_SECRET!
        echo.
        echo # Trust proxy ^(true si hay Caddy/Nginx/Cloudflare delante^)
        echo TRUST_PROXY=false
        echo.
        echo # Factory URL ^(FastAPI local^)
        echo FACTORY_URL=http://127.0.0.1:8000
    ) > .env.local
    echo [OK] .env.local creado con secretos aleatorios seguros.
    echo.
    echo ============================================================
    echo   AVISO IMPORTANTE
    echo ============================================================
    echo  Edita .env.local si deseas agregar:
    echo   - YOUTUBE_API_KEY
    echo  (JWT_SECRET y SCHEDULER_WORKER_SECRET ya fueron generados aleatoriamente)
    echo ============================================================
    echo.
    notepad .env.local
)

REM --- 5. Instalar dependencias ---
if not exist "node_modules" (
    echo.
    echo [..] Instalando dependencias ^(puede tardar 2-5 min^)...
    call npm install --no-audit --no-fund
    if errorlevel 1 (
        echo [ERROR] Fallo la instalacion de dependencias.
        pause
        exit /b 1
    )
    echo [OK] Dependencias instaladas.
) else (
    echo [OK] Dependencias ya instaladas.
)

REM --- 6. Inicializar base de datos ---
if not exist "db\custom.db" (
    echo.
    echo [..] Inicializando base de datos...
    if not exist "db" mkdir "db"
    call npx prisma db push >nul 2>nul
    call npx prisma generate >nul 2>nul
    echo [OK] Base de datos lista.
)

REM --- 7. Build si falta .next/standalone ---
if not exist ".next\standalone\server.js" (
    echo.
    echo [..] Compilando NEX-SCOPE ^(puede tardar 1-3 min^)...
    set "DATABASE_URL=file:./db/custom.db"
    set "JWT_SECRET=build-placeholder"
    call npm run build
    if errorlevel 1 (
        echo [ERROR] Fallo el build.
        pause
        exit /b 1
    )
    echo [OK] Build listo.
)

REM --- 8. Matar procesos que usen el puerto ---
echo.
echo [..] Verificando puerto %PORT%...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":%PORT% " ^| findstr "LISTENING"') do (
    echo [..] Liberando puerto %PORT% ^(PID %%a^)...
    taskkill /F /PID %%a >nul 2>nul
)

REM --- 9. Levantar servidor + worker via .vbs ---
echo.
echo [..] Iniciando servidor + scheduler worker ^(via .vbs, en segundo plano^)...
wscript "launchers\start-nexscope.vbs"

REM --- 10. Esperar a que el servidor este listo ---
echo [..] Esperando que arranque el servidor...
set "WAIT=0"
:wait_loop
timeout /t 2 /nobreak >nul
set /a WAIT+=2
powershell -Command "try { $r = Invoke-WebRequest -Uri 'http://localhost:%PORT%' -UseBasicParsing -TimeoutSec 2 -MaximumRedirection 0; if ($r.StatusCode -gt 0) { exit 0 } } catch { exit 1 }" >nul 2>nul
if errorlevel 1 (
    if %WAIT% lss 60 (
        goto :wait_loop
    )
    echo [ERROR] El servidor no respondio despues de 60 segundos.
    pause
    exit /b 1
)
echo [OK] Servidor listo ^(tardo %WAIT%s^).

REM --- 11. Abrir navegador ---
echo.
echo [OK] Abriendo http://localhost:%PORT% en el navegador...
start "" "http://localhost:%PORT%"

echo.
echo ============================================================
echo   NEX-SCOPE esta corriendo!
echo ============================================================
echo.
echo   URL:        http://localhost:%PORT%
echo   Carpeta:    %INSTALL_DIR%
echo.
echo   Para DETENER el bot:
echo     - Busca procesos 'node' en el Task Manager y finalizalos
echo     - O ejecuta: taskkill /F /IM node.exe
echo.
echo   Esta ventana se cerrara en 5 segundos...
echo ============================================================
timeout /t 5 /nobreak >nul
exit /b 0
