@echo off
net session >nul 2>nul
if errorlevel 1 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
schtasks /end /tn "Osmo Home Server" >nul 2>nul
schtasks /delete /tn "Osmo Home Server" /f
netsh advfirewall firewall delete rule name="Osmo Home Server"
echo Autostart removed.
pause
