@echo off
py -3 "%~dp0quest\installer.py" auto
set "INSTALL_RESULT=%ERRORLEVEL%"
echo.
pause
exit /b %INSTALL_RESULT%
