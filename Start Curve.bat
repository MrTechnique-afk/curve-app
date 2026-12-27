@echo off
rem Double-click this file on Windows to start Curve.
setlocal
title Curve
cd /d "%~dp0"

if not exist "server.mjs" goto files_missing
if not exist "device\launch.mjs" goto files_missing

set "NODE_EXE="
for /f "delims=" %%F in ('where node 2^>nul') do call :try "%%F"
call :try "%ProgramFiles%\nodejs\node.exe"
call :try "%LOCALAPPDATA%\Programs\nodejs\node.exe"
call :try "%LOCALAPPDATA%\Volta\bin\node.exe"
call :try "%NVM_SYMLINK%\node.exe"
if defined NODE_EXE goto run

rem Live Suite contains a copy of Node inside Max for Live.
for /f "delims=" %%F in ('where /r "%ProgramData%\Ableton" node.exe 2^>nul') do call :try "%%F"
if defined NODE_EXE goto run
goto node_missing

:run
"%NODE_EXE%" device\launch.mjs
if errorlevel 1 (
  echo.
  echo Curve stopped because of the problem shown above.
  pause
)
exit /b

:try
if defined NODE_EXE exit /b
if not exist "%~1" exit /b
"%~1" -e "process.exit(parseInt(process.versions.node, 10) >= 18 ? 0 : 1)" >nul 2>nul
if not errorlevel 1 set "NODE_EXE=%~1"
exit /b

:files_missing
echo Some Curve files are missing.
echo If you opened this file from inside the zip, right-click the zip, choose
echo "Extract All", and start Curve from the extracted folder.
pause
exit /b 1

:node_missing
echo Curve needs Node.js, version 18 or later, and it was not found on this computer.
echo.
echo 1. Go to https://nodejs.org and download the LTS version for Windows.
echo 2. Open the downloaded file and follow the steps.
echo 3. Double-click "Start Curve.bat" again.
echo.
echo Or use the Curve device in Ableton Live, which does not need Node.js.
pause
exit /b 1
