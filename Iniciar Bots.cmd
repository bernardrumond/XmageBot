@echo off
setlocal
cd /d "%~dp0"
node -e "process.exit(+process.versions.node.split('.')[0] >= 24 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
    echo Install Node.js 24 or later, then open Nexus Bot again.
    goto :failed
)
python -c "import sys, tkinter; assert sys.version_info >= (3, 10); root = tkinter.Tk(); root.withdraw(); root.destroy()" >nul 2>&1
if errorlevel 1 (
    echo Install Python 3.10 or later for Windows with Tcl/Tk and add Python to PATH.
    goto :failed
)
where java >nul 2>&1 || goto :missing_jdk
where javac >nul 2>&1 || goto :missing_jdk
if not exist "nexus-bot\node_modules\ws\package.json" (
    echo Installing Nexus Bot dependencies...
    call npm ci --prefix "nexus-bot" --omit=dev --ignore-scripts
    if errorlevel 1 goto :failed
)
python "nexus-bot\tests\chatgpt-multiplayer-gui.py"
if errorlevel 1 goto :failed
exit /b 0

:missing_jdk
echo Install JDK 17 or later and add Java and javac to PATH.

:failed
pause
exit /b 1
