@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install Node.js 22.12 or newer from https://nodejs.org
  pause
  exit /b 1
)
if not exist "node_modules\vite" (
  echo Installing dependencies, this only happens once...
  call npm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
if not exist "dist\index.html" (
  echo Building Track Profile...
  call npm run build
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
echo Track Profile is starting at http://127.0.0.1:5173
echo Leave this window open while using Track Profile. Press Ctrl+C to stop.
start "" http://127.0.0.1:5173
call npx vite preview --host 127.0.0.1 --port 5173 --strictPort
if errorlevel 1 pause
