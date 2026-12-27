@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "PY="
where py >nul 2>nul
if %errorlevel%==0 set "PY=py -3"
if not defined PY (
  where python >nul 2>nul
  if %errorlevel%==0 set "PY=python"
)
if not defined PY (
  echo [ERROR] Python 3 not found. Install Python 3 and enable "Add to PATH".
  set "RC=1"
  goto done
)
%PY% fetch_shares.py %*
set "RC=%ERRORLEVEL%"
:done
if /i not "%~1"=="--no-pause" pause
exit /b %RC%
