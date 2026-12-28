@echo off
setlocal
where py.exe >nul 2>&1
if not errorlevel 1 (
  py -3 "%~dp0scripts\install-connector-windows.py" %*
) else (
  python "%~dp0scripts\install-connector-windows.py" %*
)
set "result=%ERRORLEVEL%"
if not "%result%"=="0" pause
exit /b %result%
