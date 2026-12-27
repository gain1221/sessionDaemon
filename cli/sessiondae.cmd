@echo off
rem Prefer bundled runtime\node.exe (no Node install needed), fallback to node on PATH
setlocal
set "SD_NODE=node"
if exist "%~dp0..\runtime\node.exe" set "SD_NODE=%~dp0..\runtime\node.exe"
"%SD_NODE%" "%~dp0index.mjs" %*
