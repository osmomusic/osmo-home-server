@echo off
REM Runs Osmo Home Server automatically when Windows starts (run as Administrator)
cd /d "%~dp0"
net session >nul 2>nul
if errorlevel 1 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
set "NODE="
for /f "delims=" %%i in ('where node') do if not defined NODE set "NODE=%%i"
if not defined NODE (
  echo Node.js is not installed. Download it from https://nodejs.org
  pause
  exit /b 1
)
schtasks /create /tn "Osmo Home Server" /tr "\"%NODE%\" \"%~dp0server.js\"" /sc onstart /ru SYSTEM /rl HIGHEST /f
netsh advfirewall firewall delete rule name="Osmo Home Server" >nul 2>nul
netsh advfirewall firewall add rule name="Osmo Home Server" dir=in action=allow protocol=TCP localport=8420 remoteip=LocalSubnet,100.64.0.0/10 profile=any
schtasks /run /tn "Osmo Home Server"
echo.
echo Done. Osmo Home Server will now start with Windows.
echo Open http://localhost:8420
pause
