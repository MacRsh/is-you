@echo off
setlocal
echo is-you - Windows x64
echo Checking the Dubias reference bank...
"%~dp0node.exe" "%~dp0dist\index.js" --update
if errorlevel 1 (
  echo Update failed. Check your internet connection and try again.
  if not "%~1"=="--silent" pause
  exit /b 1
)
echo.
echo Add this STDIO server in your MCP client:
echo Name:    is-you
echo Command: "%~dp0node.exe"
echo Args:    "%~dp0dist\index.js"
echo.
echo The client starts the server automatically. You may close this window.
if not "%~1"=="--silent" pause
