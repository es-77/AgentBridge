@echo off
rem One step on Windows: installs Chrome Bridge's server and puts everything in place for your agents.
rem See server\scripts\setup.mjs for what it does; flags: --yes, --no-others, --no-open.
where node >nul 2>nul || (echo Chrome Bridge needs Node.js 18 or newer: https://nodejs.org ^(or: winget install OpenJS.NodeJS.LTS^) & exit /b 1)
cd /d "%~dp0server" || exit /b 1
call npm install --no-fund --no-audit || exit /b 1
node scripts\setup.mjs %*
