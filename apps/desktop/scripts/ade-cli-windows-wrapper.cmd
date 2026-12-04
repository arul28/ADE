@echo off
setlocal
rem cmd.exe ends a command at its first line feed, so a multi-line --prompt
rem or --text is cut here. The CLI reads this marker to warn about it.
set "ADE_CLI_VIA_CMD=1"

set "SCRIPT_DIR=%~dp0"
set "CLI_JS=%ADE_CLI_JS%"
if "%CLI_JS%"=="" set "CLI_JS=%SCRIPT_DIR%..\cli.cjs"

set "RESOURCES_DIR=%SCRIPT_DIR%..\.."
set "APP_EXE_NAME=ADE.exe"
set "CHANNEL_FILE=%SCRIPT_DIR%..\channel"
if exist "%CHANNEL_FILE%" (
  set /p ADE_BUNDLED_CHANNEL=<"%CHANNEL_FILE%"
)
if /I "%ADE_BUNDLED_CHANNEL%"=="beta" (
  set "APP_EXE_NAME=ADE Beta.exe"
  if not defined ADE_PACKAGE_CHANNEL set "ADE_PACKAGE_CHANNEL=beta"
  if not defined ADE_DESKTOP_APP_NAME set "ADE_DESKTOP_APP_NAME=ADE Beta"
  rem The channel's own home, as the packaged app sets it. Without this the
  rem channel CLI resolved the stable home and its pipe, so `brain status` and
  rem `brain stop` could not reach the running beta brain.
  if not defined DAEX_HOME if not defined ADE_HOME (
    if exist "%USERPROFILE%\.daex-beta\" (
      set "ADE_HOME=%USERPROFILE%\.daex-beta"
    ) else (
      set "ADE_HOME=%USERPROFILE%\.ade-beta"
    )
  )
)
if /I "%ADE_BUNDLED_CHANNEL%"=="alpha" (
  set "APP_EXE_NAME=ADE Alpha.exe"
  if not defined ADE_PACKAGE_CHANNEL set "ADE_PACKAGE_CHANNEL=alpha"
  if not defined ADE_DESKTOP_APP_NAME set "ADE_DESKTOP_APP_NAME=ADE Alpha"
  rem The channel's own home, as the packaged app sets it. Mirror chooseAdeDirName:
  rem prefer `.daex-alpha` unless only `.ade-alpha` exists, or both exist and only
  rem `.ade-alpha` holds machine state (`projects.json` or `secrets`).
  if not defined DAEX_HOME if not defined ADE_HOME (
    set "ADE_HOME=%USERPROFILE%\.daex-alpha"
    if exist "%USERPROFILE%\.ade-alpha\" (
      if not exist "%USERPROFILE%\.daex-alpha\" (
        set "ADE_HOME=%USERPROFILE%\.ade-alpha"
      ) else if not exist "%USERPROFILE%\.daex-alpha\projects.json" if not exist "%USERPROFILE%\.daex-alpha\secrets\" (
        if exist "%USERPROFILE%\.ade-alpha\projects.json" set "ADE_HOME=%USERPROFILE%\.ade-alpha"
        if exist "%USERPROFILE%\.ade-alpha\secrets\" set "ADE_HOME=%USERPROFILE%\.ade-alpha"
      )
    )
  )
)
rem Node's compile cache stops the ~19 MB cli.cjs bundle from being re-parsed on every
rem launch. Node ignores a cache directory it cannot use. An explicit
rem NODE_COMPILE_CACHE or NODE_DISABLE_COMPILE_CACHE from the caller wins.
set "ADE_CACHE_HOME="
if defined DAEX_HOME set "ADE_CACHE_HOME=%DAEX_HOME%"
if not defined ADE_CACHE_HOME if defined ADE_HOME set "ADE_CACHE_HOME=%ADE_HOME%"
if not defined ADE_CACHE_HOME (
  set "ADE_CACHE_HOME=%USERPROFILE%\.daex"
  if exist "%USERPROFILE%\.ade\" (
    if not exist "%USERPROFILE%\.daex\" (
      set "ADE_CACHE_HOME=%USERPROFILE%\.ade"
    ) else if not exist "%USERPROFILE%\.daex\projects.json" if not exist "%USERPROFILE%\.daex\secrets\" (
      if exist "%USERPROFILE%\.ade\projects.json" set "ADE_CACHE_HOME=%USERPROFILE%\.ade"
      if exist "%USERPROFILE%\.ade\secrets\" set "ADE_CACHE_HOME=%USERPROFILE%\.ade"
    )
  )
)
if not defined NODE_COMPILE_CACHE if not defined NODE_DISABLE_COMPILE_CACHE set "NODE_COMPILE_CACHE=%ADE_CACHE_HOME%\cache\node-compile"
set "APP_EXE=%RESOURCES_DIR%\..\%APP_EXE_NAME%"
if not defined ADE_AGENT_SKILLS_DIRS if exist "%RESOURCES_DIR%\agent-skills" set "ADE_AGENT_SKILLS_DIRS=%RESOURCES_DIR%\agent-skills"
set "NODE_PATH_VALUE=%RESOURCES_DIR%\app.asar.unpacked\node_modules;%RESOURCES_DIR%\app.asar\node_modules"
if defined NODE_PATH (
  if defined NODE_PATH_VALUE (
    set "NODE_PATH_VALUE=%NODE_PATH_VALUE%;%NODE_PATH%"
  ) else (
    set "NODE_PATH_VALUE=%NODE_PATH%"
  )
)

rem Every branch below runs the CLI through :run. `exit /b %ERRORLEVEL%` inside
rem a parenthesized block is expanded when the block is parsed, before the CLI
rem runs, so it always returned 0 and a failed command looked like a success.
if defined ADE_CLI_NODE (
  set "ADE_RUN_EXE=%ADE_CLI_NODE%"
  goto :run
)

if exist "%APP_EXE%" (
  set "ELECTRON_RUN_AS_NODE=1"
  set "ADE_RUN_EXE=%APP_EXE%"
  goto :run
)

where node >nul 2>nul
if not errorlevel 1 (
  node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" >nul 2>nul
  if not errorlevel 1 (
    set "ADE_RUN_EXE=node"
    goto :run
  )
)

echo %~n0: Node.js 22+ or the packaged DAEX app runtime is required to run this CLI. 1>&2
exit /b 127

:run
if defined NODE_PATH_VALUE set "NODE_PATH=%NODE_PATH_VALUE%"
"%ADE_RUN_EXE%" "%CLI_JS%" %*
exit /b %ERRORLEVEL%
