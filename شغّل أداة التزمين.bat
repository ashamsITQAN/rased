@echo off
rem Starts the recitation timing page on this computer only (localhost), and opens it in Chrome or Edge.
rem Close this window to stop it.
chcp 65001 >nul
cd /d "%~dp0..\.."
start "" "http://localhost:8771/tools/tazmin/"
echo أداة التزمين تعمل على http://localhost:8771/tools/tazmin/
echo أغلق هذه النافذة لإيقافها.
python -m http.server 8771 --bind 127.0.0.1
