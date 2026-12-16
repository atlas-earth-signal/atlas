@echo off
rem ------------------
rem ATLAS インストーラーのビルド（Windows + Inno Setup 6）。
rem 先に npm run build:exe で dist-exe\ATLAS.exe を作っておくこと。
rem ------------------
setlocal
cd /d %~dp0..\..

for /f "delims=" %%v in ('node -p "require('./package.json').version"') do set VERSION=%%v
if "%VERSION%"=="" (
  echo package.json からバージョンを読めませんでした。Node.js が必要です。
  exit /b 1
)

set ISCC=
where iscc >nul 2>nul && set ISCC=iscc
if "%ISCC%"=="" if exist "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" set ISCC=%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe
if "%ISCC%"=="" if exist "%ProgramFiles%\Inno Setup 6\ISCC.exe" set ISCC=%ProgramFiles%\Inno Setup 6\ISCC.exe
if "%ISCC%"=="" (
  echo Inno Setup 6 が見つかりません。https://jrsoftware.org/isinfo.php から入れてください。
  exit /b 1
)

"%ISCC%" /DMyAppVersion=%VERSION% platform\windows\installer\ATLAS.iss
if errorlevel 1 exit /b 1
echo 完了: dist-exe\ATLAS-Setup-%VERSION%.exe
endlocal
