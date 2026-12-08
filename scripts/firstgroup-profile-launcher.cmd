@echo off
setlocal
chcp 65001 >nul
set "APP=%~dp0..\FirstGroup Signal.exe"

if not exist "%APP%" (
  echo FirstGroup Signal.exe was not found next to the resources folder.
  echo Expected: "%APP%"
  pause
  exit /b 1
)

echo.
echo FirstGroup Signal - isolated account profile
echo Use the same profile ID to reopen an existing account.
echo Use a new ID to create another independent Signal account.
echo Allowed: letters, numbers, underscore, hyphen. 1-40 characters.
echo.
set /p "PROFILE=Profile ID: "

if "%PROFILE%"=="" (
  echo No profile ID entered.
  pause
  exit /b 1
)

start "" "%APP%" "--firstgroup-profile=%PROFILE%"
exit /b 0
