@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Error: Node.js 18+ is required. Download from https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing DropBeam dependencies...
  call npm install --omit=dev
)

if "%PORT%"=="" set PORT=3456
start "" "http://localhost:%PORT%"
node server.js --port %PORT% %*
pause
