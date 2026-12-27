@echo off
rem CLatch を起動する。最初の1回は、必要なものを入れてから起動する
setlocal
chcp 65001 >nul
title CLatch
pushd "%~dp0"

if not exist "package.json" (
  echo ファイルがそろっていません。
  echo zip を全部展開してから、その中の start.bat を開いてください。
  goto stop
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js が見つかりません。次のどちらかで入れてから、もう一度開いてください。
  goto nodehelp
)
set "MAJOR=0"
set "MINOR=0"
for /f "tokens=1,2 delims=v." %%a in ('node -v') do (
  set "MAJOR=%%a"
  set "MINOR=%%b"
)
if %MAJOR% lss 22 goto oldnode
if %MAJOR% equ 22 if %MINOR% lss 12 goto oldnode

if not exist "node_modules\.package-lock.json" (
  echo 最初の準備をしています。数分かかることがあります...
  call npm install --no-fund --no-audit --loglevel=error
  if errorlevel 1 goto failed
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Electron をダウンロードしています...
  node "node_modules\electron\install.js"
  if errorlevel 1 goto failed
)

echo 起動しています...
node build.cjs
if errorlevel 1 goto failed
start "" "node_modules\electron\dist\electron.exe" .
popd
exit /b 0

:oldnode
echo Node.js が古いです (今は %MAJOR%.%MINOR%)。22.12 以降が必要です。
echo 次のどちらかで新しくしてから、もう一度開いてください。
:nodehelp
echo.
echo   winget install -e --id OpenJS.NodeJS.LTS
echo   https://nodejs.org/
goto stop

:failed
echo.
echo うまくいきませんでした。上に出ているエラーを確かめてください。
echo ネットにつながっているのに直らないときは、node_modules フォルダを消して、もう一度開いてください。

:stop
echo.
pause
popd
exit /b 1
