@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
set "TARGET=%~dp0"
set "SRC=%~1"
if not defined SRC set "SRC=%~dp0更新包"
if not exist "%SRC%\RhineWeb.exe" goto usage
for %%A in ("%SRC%\.") do set "SRC=%%~fA"
for %%A in ("%TARGET%.") do set "DEST=%%~fA"
if /i "%SRC%"=="%DEST%" goto same
set "PREV=%TARGET%runtime\.previous"
set "FILES=Microsoft.Web.WebView2.Core.dll Microsoft.Web.WebView2.WinForms.dll WebView2Loader.dll rhine.ico 使用说明.txt"
set "OPTS=/R:1 /W:1 /XJ /IS /IT /NFL /NDL /NJH /NJS /NP"

rem Only the target installation must be closed.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$p=Join-Path $env:DEST 'RhineWeb.exe'; foreach($app in (Get-Process -Name RhineWeb -ErrorAction SilentlyContinue)){if(!$app.Path -or $app.Path -eq $p){exit 2}}; exit 0"
if errorlevel 1 goto running
for %%F in (RhineWeb.exe %FILES% runtime\node\node.exe runtime\resources\rhine\scripts\music-server.mjs) do (
  if not exist "%SRC%\%%F" goto incomplete
  if not exist "%TARGET%%%F" goto invalidtarget
)
rem The installed Node checks the new program before any backup or write.
set "CHECK=const fs=require('fs'),p=require('path'),{SRC:s,DEST:t}=process.env;"
set "CHECK=%CHECK%const a=fs.realpathSync(s),b=fs.realpathSync(t);"
set "CHECK=%CHECK%if(a.toLowerCase()===b.toLowerCase()||b.toLowerCase().startsWith(a.toLowerCase()+p.sep))process.exit(1);"
set "CHECK=%CHECK%for(const d of [a,b])for(const n of ['runtime','runtime/node','runtime/resources','runtime/resources/rhine','runtime/.previous']){const f=p.join(d,n);if(fs.existsSync(f)&&fs.lstatSync(f).isSymbolicLink())process.exit(1)}"
set "CHECK=%CHECK%const r=p.join(a,'runtime/resources/rhine');"
set "CHECK=%CHECK%for(const n of ['package.json','scripts/music-library.mjs','scripts/metadata-worker.mjs','node_modules/music-metadata/package.json','qq-api/package.json','qq-api/node_modules/@yakult-green-tea/qq-music-api/package.json','dist/index.html','dist/sw.js'])if(!fs.statSync(p.join(r,n)).size)process.exit(1);"
set "CHECK=%CHECK%for(const n of ['music-library','metadata-worker','metadata-parser']){const f=p.join(r,'scripts',n+'.mjs');if(fs.existsSync(f))for(const m of fs.readFileSync(f,'utf8').matchAll(/from\s+['\x22](\.\/[\w.-]+\.mjs)['\x22]/g))if(!fs.existsSync(p.join(r,'scripts',m[1])))process.exit(1)}"
set "CHECK=%CHECK%const files=JSON.parse(fs.readFileSync(p.join(r,'dist/pwa-build.json'),'utf8')).files;if(!files.includes('index.html')||!files.every(n=>fs.statSync(p.join(r,'dist',n)).isFile()))process.exit(1)"
"%TARGET%runtime\node\node.exe" -e "%CHECK%" 2>nul
if errorlevel 1 goto incomplete

echo 正在备份当前版本...
robocopy "%TARGET%runtime\node" "%PREV%\node" /MIR %OPTS% >nul
if errorlevel 8 goto backupfail
robocopy "%TARGET%runtime\resources\rhine" "%PREV%\resources\rhine" /MIR %OPTS% >nul
if errorlevel 8 goto backupfail
robocopy "%DEST%" "%PREV%" RhineWeb.exe %OPTS% >nul
if errorlevel 8 goto backupfail
robocopy "%DEST%" "%PREV%\root" %FILES% %OPTS% >nul
if errorlevel 8 goto backupfail

echo 正在更新程序文件...
robocopy "%SRC%\runtime\node" "%TARGET%runtime\node" /MIR %OPTS% >nul
if errorlevel 8 goto rollback
robocopy "%SRC%\runtime\resources\rhine" "%TARGET%runtime\resources\rhine" /MIR %OPTS% >nul
if errorlevel 8 goto rollback
robocopy "%SRC%" "%DEST%" RhineWeb.exe %FILES% %OPTS% >nul
if errorlevel 8 goto rollback
echo 更新完成。曲库、账号、歌单和界面设置均保留。
echo 上一版程序已备份在 runtime\.previous。双击 RhineWeb.exe 即可启动。
pause
exit /b 0

:rollback
echo 更新失败，正在恢复上一版...
set "FAILED="
robocopy "%PREV%\node" "%TARGET%runtime\node" /MIR %OPTS% >nul
if errorlevel 8 set "FAILED=1"
robocopy "%PREV%\resources\rhine" "%TARGET%runtime\resources\rhine" /MIR %OPTS% >nul
if errorlevel 8 set "FAILED=1"
robocopy "%PREV%" "%DEST%" RhineWeb.exe %OPTS% >nul
if errorlevel 8 set "FAILED=1"
robocopy "%PREV%\root" "%DEST%" %FILES% %OPTS% >nul
if errorlevel 8 set "FAILED=1"
if defined FAILED goto restorefail
echo 已恢复上一版程序。
pause
exit /b 1

:restorefail
echo 自动恢复未完成。请保留 runtime\.previous 备份，关闭占用的程序后从备份手动恢复。
pause
exit /b 2

:backupfail
echo 备份失败，未更新程序。请检查磁盘空间和目录权限。
pause
exit /b 1

:running
echo 请先从系统托盘完全退出要更新的播放器，再重试。
pause
exit /b 1

:invalidtarget
echo 当前目录缺少旧版程序文件。请在原播放器目录运行更新.cmd。
pause
exit /b 1

:incomplete
echo 新版目录不完整、路径无效或文件无法读取，更新已中止。
pause
exit /b 1

:same
echo 新旧文件夹相同，无需更新。
pause
exit /b 1

:usage
echo 将已解压、含 RhineWeb.exe 的新版文件夹拖到旧版的更新.cmd 上。
echo 也可将新版文件夹命名为「更新包」，放在旧版更新.cmd 旁，再双击脚本。
pause
exit /b 1
