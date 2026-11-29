@echo off
title ScraperLabs Windows Residential Worker
echo ======================================================
echo   Iniciando ScraperLabs Windows Residential Worker
echo ======================================================
echo.

IF NOT EXIST node_modules (
    echo Instalando dependencias de Node.js...
    npm install
)

IF NOT EXIST .env (
    echo Creando archivo .env desde .env.example...
    copy .env.example .env
)

echo Iniciando worker en puerto 3005...
node server.js
pause
