@echo off
setlocal EnableExtensions
chcp 65001 >nul

title AdbOrbit
cd /d "%~dp0"

echo ==========================================
echo   AdbOrbit Start
echo ==========================================
echo.

if not defined PORT set "PORT=8787"
if "%PORT%"=="0" set "PORT=8787"
if not defined ADBORBIT_URL set "ADBORBIT_URL=http://127.0.0.1:%PORT%"
set "URL=http://127.0.0.1:%PORT%"

echo [1/5] Prüfe Bun...
call :check_bun
if errorlevel 1 goto :fail

echo [2/5] Prüfe adb...
call :check_adb
if errorlevel 1 goto :fail

echo [3/5] Prüfe scrcpy (optional)...
call :check_scrcpy

echo [4/5] Prüfe Abhängigkeiten...
call :check_deps
if errorlevel 1 goto :fail

echo [5/5] Prüfe Android-SDK (optional)...
call :check_sdk
echo.

REM Läuft AdbOrbit schon? Dann nur den Browser öffnen.
curl.exe -s -m 2 "http://127.0.0.1:%PORT%/api/devices" 2>nul | findstr /c:"devices" >nul
if not errorlevel 1 (
    echo AdbOrbit läuft bereits auf %URL%.
    start "" "%URL%"
    goto :end
)

echo Starte AdbOrbit auf %URL% ...
echo Beenden mit Strg+C.
echo.
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process '%URL%'"
bun run start
set "EXITCODE=%ERRORLEVEL%"
goto :end

:check_bun
where bun >nul 2>&1
if not errorlevel 1 (
    echo [OK] Bun ist installiert.
    exit /b 0
)
if exist "%USERPROFILE%\.bun\bin\bun.exe" (
    set "PATH=%USERPROFILE%\.bun\bin;%PATH%"
    echo [OK] Bun gefunden in %USERPROFILE%\.bun\bin.
    exit /b 0
)
echo [FEHLT] Bun wird installiert...
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm bun.sh/install.ps1 | iex"
if exist "%USERPROFILE%\.bun\bin\bun.exe" (
    set "PATH=%USERPROFILE%\.bun\bin;%PATH%"
    echo [OK] Bun wurde installiert.
    exit /b 0
)
where bun >nul 2>&1
if not errorlevel 1 (
    echo [OK] Bun wurde installiert.
    exit /b 0
)
echo [FEHLER] Bun konnte nicht installiert werden. Siehe README.md.
exit /b 1

:check_adb
if defined ADB_PATH if exist "%ADB_PATH%" (
    echo [OK] adb gefunden: %ADB_PATH%
    exit /b 0
)
where adb >nul 2>&1
if not errorlevel 1 (
    echo [OK] adb ist installiert.
    exit /b 0
)
echo [FEHLT] adb (Android Platform-Tools) wird installiert...
call :winget_install Google.PlatformTools
call :refresh_path
where adb >nul 2>&1
if errorlevel 1 call :find_in_winget adb.exe ADB_PATH
if defined ADB_PATH if exist "%ADB_PATH%" (
    echo [OK] adb wurde installiert: %ADB_PATH%
    exit /b 0
)
where adb >nul 2>&1
if not errorlevel 1 (
    echo [OK] adb wurde installiert.
    exit /b 0
)
echo [FEHLER] adb konnte nicht automatisch installiert werden.
echo          Installiere die Platform-Tools von Hand oder setze ADB_PATH.
exit /b 1

:check_scrcpy
if defined SCRCPY_PATH if exist "%SCRCPY_PATH%" (
    echo [OK] scrcpy gefunden: %SCRCPY_PATH%
    exit /b 0
)
where scrcpy >nul 2>&1
if not errorlevel 1 (
    echo [OK] scrcpy ist installiert.
    exit /b 0
)
echo [FEHLT] scrcpy (Bildschirmspiegelung) wird installiert...
call :winget_install Genymobile.scrcpy
call :refresh_path
where scrcpy >nul 2>&1
if errorlevel 1 call :find_in_winget scrcpy.exe SCRCPY_PATH
if defined SCRCPY_PATH if exist "%SCRCPY_PATH%" (
    echo [OK] scrcpy wurde installiert: %SCRCPY_PATH%
    exit /b 0
)
where scrcpy >nul 2>&1
if not errorlevel 1 (
    echo [OK] scrcpy wurde installiert.
    exit /b 0
)
echo [HINWEIS] scrcpy fehlt. Die Bildschirmspiegelung ist erst nach einer
echo           Installation verfügbar. Der Rest funktioniert normal.
exit /b 0

:check_deps
if exist "node_modules\" (
    echo [OK] Abhängigkeiten sind installiert.
    exit /b 0
)
echo [FEHLT] Abhängigkeiten werden installiert (bun install)...
call bun install
if not exist "node_modules\" (
    echo [FEHLER] bun install ist fehlgeschlagen.
    exit /b 1
)
echo [OK] Abhängigkeiten wurden installiert.
exit /b 0

:check_sdk
set "SDK_FOUND="
if defined ADBORBIT_SDK_ROOT if exist "%ADBORBIT_SDK_ROOT%\emulator\emulator.exe" set "SDK_FOUND=1"
if defined ANDROID_HOME if exist "%ANDROID_HOME%\emulator\emulator.exe" set "SDK_FOUND=1"
if defined ANDROID_SDK_ROOT if exist "%ANDROID_SDK_ROOT%\emulator\emulator.exe" set "SDK_FOUND=1"
if exist "%LOCALAPPDATA%\Android\Sdk\emulator\emulator.exe" set "SDK_FOUND=1"
if defined SDK_FOUND (
    echo [OK] Android-SDK mit Emulator gefunden.
) else (
    echo [HINWEIS] Kein Android-SDK mit Emulator gefunden. Emulatoren sind optional.
    echo           In der Weboberfläche unter "Emulatoren" gibt es "SDK-Werkzeuge laden".
    echo           Details stehen im README.md.
)
exit /b 0

:winget_install
where winget >nul 2>&1
if errorlevel 1 (
    echo [HINWEIS] winget fehlt. Automatische Installation nicht möglich.
    exit /b 1
)
winget install -e --id %~1 --source winget --accept-package-agreements --accept-source-agreements --disable-interactivity
exit /b 0

:refresh_path
call :add_path_from User
call :add_path_from Machine
if exist "%LOCALAPPDATA%\Microsoft\WinGet\Links" set "PATH=%LOCALAPPDATA%\Microsoft\WinGet\Links;%PATH%"
exit /b 0

:add_path_from
for /f "usebackq delims=" %%p in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','%~1')"`) do set "PATH=%%p;%PATH%"
exit /b 0

:find_in_winget
set "%~2="
for /f "delims=" %%i in ('dir /b /s "%LOCALAPPDATA%\Microsoft\WinGet\Packages\%~1" 2^>nul') do if not defined %~2 set "%~2=%%i"
exit /b 0

:fail
echo.
echo Start abgebrochen. Fehlende Teile bitte von Hand installieren. Siehe README.md.
echo.
pause
exit /b 1

:end
echo.
echo AdbOrbit wurde beendet.
echo.
pause
exit /b %EXITCODE%
