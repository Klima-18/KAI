@echo off
title Ask KAI
set "KAI_TARGET=%~1"
if "%KAI_TARGET%"=="" set "KAI_TARGET=%CD%"

rem Strip trailing backslash unless it is a drive root (e.g., C:\)
if "%KAI_TARGET:~-1%"=="\" (
    if not "%KAI_TARGET:~-2%"==":\" set "KAI_TARGET=%KAI_TARGET:~0,-1%"
)

rem Change into clicked folder (or parent folder of clicked file) so follow-up KAI; commands run there
if exist "%KAI_TARGET%\NUL" (
    cd /d "%KAI_TARGET%" 2>nul
) else (
    for %%I in ("%KAI_TARGET%") do cd /d "%%~dpI" 2>nul
)

rem Pass drive roots as C:\. to avoid trailing-backslash quote escaping in Windows argv
if "%KAI_TARGET:~-2%"==":\" (
    node "%~dp0..\kai.mjs" --inspect "%KAI_TARGET%."
) else (
    node "%~dp0..\kai.mjs" --inspect "%KAI_TARGET%"
)
set "KAI_TARGET="
