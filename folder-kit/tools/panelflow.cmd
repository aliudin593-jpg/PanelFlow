@echo off
rem PanelFlow tools. Contoh:  tools\panelflow.cmd status
rem Pakai Node kalau ada, kalau tidak pakai runtime dari aplikasi PanelFlow.
setlocal
set "HERE=%~dp0"
where node >nul 2>nul
if %errorlevel%==0 (
  node "%HERE%pf.cjs" %*
  exit /b %errorlevel%
)
set ELECTRON_RUN_AS_NODE=1
"%HERE%..\app\PanelFlow.exe" "%HERE%pf.cjs" %*
exit /b %errorlevel%
