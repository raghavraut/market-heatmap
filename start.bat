@echo off
cd /d "%~dp0"
echo Starting US Equity Heatmap on http://localhost:8080/
echo Screensaver: http://localhost:8080/   (add ?full=1 for controls)
python server.py
pause
