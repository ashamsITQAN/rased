@echo off
rem Starts Rased, the recitation timing tool, on this computer only (localhost), and opens it in Chrome or Edge.
rem Close this window to stop it.
chcp 65001 >nul
cd /d "%~dp0"
start "" "http://localhost:8771/"
echo راصد يعمل على http://localhost:8771/
echo أغلق هذه النافذة لإيقافه.
python serve.py 8771
if errorlevel 1 pause
