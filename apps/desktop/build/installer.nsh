; Every PowerShell step runs the native powershell.exe and is bounded.
;
; NSIS installers are 32-bit, so on 64-bit Windows $SYSDIR is SysWOW64 and its
; powershell.exe is the 32-bit one; on Windows on ARM that is x86 emulation,
; which has been seen spinning at full CPU inside Get-CimInstance for hours
; (T3 Code, pingdotgg/t3code#45719). With no timeout the installer then never
; finishes, keeps its single-instance mutex, and every later update quits DAEX,
; meets the mutex and exits without installing. A 32-bit process reaches the
; native System32 through Sysnative; 32-bit Windows has no Sysnative and keeps
; $SYSDIR. Each macro that starts PowerShell inserts adeResolvePowerShell
; first, inline, so the installer and the uninstaller (built separately) both
; resolve it. nsExec kills the child at /TIMEOUT and pushes "timeout", which
; each step below handles the way it handles a failure.
Var adePowerShell
!macro adeResolvePowerShell
  StrCpy $adePowerShell "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $adePowerShell "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
!macroend
; The app-running check and the release-window step bound themselves at about
; 15s; setup and cleanup can wait on a brain service install or handover (up to
; about 2.5 minutes of their own waits).
!define ADE_PS_CHECK_TIMEOUT_MS 30000
!define ADE_PS_SHORTCUT_TIMEOUT_MS 15000
!define ADE_PS_FIREWALL_TIMEOUT_MS 60000
!define ADE_PS_SETUP_TIMEOUT_MS 300000
!define ADE_PS_HOLDERS_TIMEOUT_MS 60000

; nsExec::ExecToLog, not ExecToStack, on every PowerShell step below.
;
; ExecToStack buffers the child's entire output and hands it back only after the
; child exits, so for the whole of a step -- and step 1 registers and starts the
; per-user brain, which is not instant -- the page shows one stale status line
; and looks hung. ExecToLog DetailPrints each line as it arrives, and the
; InstFiles page mirrors the newest detail line into the status text above the
; progress bar, so the step visibly talks the whole time it runs. That status
; text is the surface that matters here: electron-builder's common.nsh sets
; `ShowInstDetails nevershow`, so the detail listbox itself is never on screen.
;
; The trade: ExecToLog pushes only the exit code, so a failing step no longer
; hands its message back for the MessageBox. Rather than point at a log the user
; cannot open, each failure modal reports the exit code and names the PowerShell
; install path, which runs the same work in a console where the error is visible.

; Replaces electron-builder's _CHECK_APP_RUNNING, which runs in the installer and
; again in the old uninstaller. Its chain starts powershell.exe three or four
; times per pass (Get-Command Get-CimInstance, Get-ExecutionPolicy, then a
; Get-CimInstance probe per retry), 1.5-2.5s each: about 15s of every update,
; measured in Windows Sandbox, before a single file was copied. This does the
; same job, stop every process whose image lives under $INSTDIR and wait until
; they are gone, in one PowerShell run per pass, with the same dialogs and the
; same silent-mode answers. The install folder and this process's own id ride in
; the environment, so a path holding a quote stays data and an uninstaller
; running in place never stops itself. If PowerShell cannot start at all, the
; check steps aside the way the default does without PowerShell.
; A pass that times out is read like one where PowerShell cannot start: the
; probe goes on to the stop pass, and the stop pass steps aside.
; ADE_CHECK_MODE picks the pass: "probe" only reports (exit 1 = running),
; "stop" stops them (exit 0 = gone, 2 = still running 10s after forcing began).
; A process query that fails is retried, never read as "nothing running"; one
; that keeps failing past the deadline answers 2. The command is compact on
; purpose: the expanded line has to stay under NSIS's 1024-character limit.
; ADE_CHECK_GRACE_SECONDS is how long "stop" only waits before it forces. An
; update gets 4s: electron-updater starts the installer and then quits ADE, and
; ADE's quit is what ends its agent and terminal children (they live outside
; $INSTDIR, so nothing here would). The default check waited about as long.
!define ADE_CHECK_APP_RUNNING_COMMAND `"$adePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d=($$env:ADE_CHECK_INSTDIR.TrimEnd([char]92)+[char]92).ToLowerInvariant();$$s=[int]$$env:ADE_CHECK_SELF_PID;$$g=(Get-Date).AddSeconds([int]$$env:ADE_CHECK_GRACE_SECONDS);$$e=$$g.AddSeconds(10);while(1){try{$$p=@(Get-CimInstance Win32_Process -Filter 'ExecutablePath IS NOT NULL' -ErrorAction Stop|?{$$_.ProcessId -ne $$s -and $$_.ExecutablePath.ToLowerInvariant().StartsWith($$d)})}catch{if((Get-Date) -gt $$e){exit 2};sleep -m 200;continue};if(!$$p.Count){exit 0};if($$env:ADE_CHECK_MODE -eq 'probe'){exit 1};if((Get-Date) -lt $$g){sleep -m 200;continue};$$p|%{Stop-Process -Id $$_.ProcessId -Force -EA 0};if((Get-Date) -gt $$e){exit 2};sleep -m 200}"`
!macro customCheckAppRunning
  !insertmacro adeResolvePowerShell
  System::Call 'kernel32::GetCurrentProcessId()i.r9'
  System::Call 'kernel32::SetEnvironmentVariable(t "ADE_CHECK_INSTDIR", t "$INSTDIR")i'
  System::Call 'kernel32::SetEnvironmentVariable(t "ADE_CHECK_SELF_PID", t "$9")i'
  ${If} ${isUpdated}
    System::Call 'kernel32::SetEnvironmentVariable(t "ADE_CHECK_GRACE_SECONDS", t "4")i'
  ${Else}
    System::Call 'kernel32::SetEnvironmentVariable(t "ADE_CHECK_GRACE_SECONDS", t "0")i'
  ${EndIf}
  ${IfNot} ${isUpdated}
    System::Call 'kernel32::SetEnvironmentVariable(t "ADE_CHECK_MODE", t "probe")i'
    nsExec::Exec /TIMEOUT=${ADE_PS_CHECK_TIMEOUT_MS} `${ADE_CHECK_APP_RUNNING_COMMAND}`
    Pop $R0
    ${If} $R0 == 1
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK +2
      Quit
    ${EndIf}
  ${EndIf}
  System::Call 'kernel32::SetEnvironmentVariable(t "ADE_CHECK_MODE", t "stop")i'
  DetailPrint "$(appClosing)"
  ${Do}
    nsExec::Exec /TIMEOUT=${ADE_PS_CHECK_TIMEOUT_MS} `${ADE_CHECK_APP_RUNNING_COMMAND}`
    Pop $R0
    ${If} $R0 == 0
    ${OrIf} $R0 == "error"
    ${OrIf} $R0 == "timeout"
      ${Break}
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY +2
    Quit
  ${Loop}
!macroend

; Replaces the end of electron-builder's handleUninstallResult (installUtil.nsh),
; which runs after the old uninstaller has been tried five times. Its failure
; box, "$(uninstallFailed): $R0", has no /SD answer, so a silent update shows it
; anyway and waits for a click. Nobody is there to click when the update was
; started from another machine or the phone: on 2026-11-18 a PC sat on that
; hidden box for two hours, with ADE closed and its background service removed,
; and dropped off the relay. The old uninstaller fails when it cannot rename a
; file out of $INSTDIR, which a process outside the folder can cause by holding
; one open (there it was a dev brain with resources\app.asar open).
;
; Same outcome as the default, answered: say why, leave the old install in
; place (the uninstaller already put its files back), exit with code 2. A silent
; update also reopens that old ADE, which puts its background service back, so
; the machine comes back online on the old version and can retry later.
;
; That reopen must not meet a live "Updating ADE" window first. The window is
; the INSTALLED release's script (ADE copies it before starting this installer),
; and while it beats a non-failed heartbeat the old ADE takes any launch as a
; hand-launch mid-install, brings the window forward and exits
; (deferToRunningWindowsInstall). A window from before the watchdog never opens
; ADE itself, so the machine would stay offline. ADE_RELEASE_UPDATE_WINDOW
; closes each live window through its own cancel file (progress-args.json names
; the run), which every released script honors and which removes its heartbeat,
; and stops it after 5s if it is still up. Only a window beating in the last 30s
; counts, so a stale heartbeat whose pid now names another PowerShell is
; skipped; a heartbeat it cannot read is skipped too, and so is a window for
; another install (Stable and Beta share %LOCALAPPDATA%\ADE): its appExe must be
; this install's exe, which rides in ADE_RELEASE_APP_EXE. A window for an install
; the person quit into is left alone and answers 1: they closed ADE themselves,
; so it is not reopened, the same rule the watchdog follows. Unless they opened
; ADE again during the install: that launch left launch-requested.json beside
; the window (deferToRunningWindowsInstall), and then the window is closed and
; ADE reopened.
!define ADE_RELEASE_UPDATE_WINDOW `"$adePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$r=0;foreach($$d in @(Get-ChildItem -Directory -LiteralPath (Join-Path $$env:LOCALAPPDATA ADE) -Filter update-progress-* -EA 0)){try{$$f=$$d.FullName+[char]92;$$b=[IO.File]::ReadAllText($$f+'progress.json')|ConvertFrom-Json;$$a=[IO.File]::ReadAllText($$f+'progress-args.json')|ConvertFrom-Json;if([IO.Path]::GetFullPath($$a.appExe) -ne [IO.Path]::GetFullPath($$env:ADE_RELEASE_APP_EXE)){continue};$$p=Get-Process -Id ([int]$$b.pid) -EA 0;if(!$$p -or $$p.ProcessName -ne 'powershell' -or ([DateTimeOffset]::UtcNow-[DateTimeOffset]$$b.updatedAt).TotalSeconds -gt 30){continue};if($$a.quitInstall -and !(Test-Path -LiteralPath ($$f+'launch-requested.json'))){$$r=1;continue};[IO.File]::WriteAllText($$f+'progress.json.cancel',[string]$$a.runId);if(!$$p.WaitForExit(5000)){Stop-Process -Id $$p.Id -Force -EA 0}}catch{continue}};exit $$r"`
!macro adeHandleUninstallResult
  ${If} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
    Return
  ${EndIf}
  ${If} $R0 != 0
    DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
    ; Name what kept the old files in place (ade-update-holders.ps1), before ADE
    ; reopens and opens files there itself. The brain reports it to other
    ; machines; nothing here changes the outcome.
    StrCpy $1 "stable"
    ${If} "${PRODUCT_NAME}" == "ADE Alpha"
      StrCpy $1 "alpha"
    ${ElseIf} "${PRODUCT_NAME}" == "ADE Beta"
      StrCpy $1 "beta"
    ${EndIf}
    InitPluginsDir
    File "/oname=$PLUGINSDIR\ade-update-holders.ps1" "${BUILD_RESOURCES_DIR}\ade-update-holders.ps1"
    DetailPrint "Looking for what kept the old DAEX files in use..."
    !insertmacro adeResolvePowerShell
    ; Bounded: nothing may hold a silent update that nobody is watching.
    nsExec::Exec /TIMEOUT=${ADE_PS_HOLDERS_TIMEOUT_MS} '"$adePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\ade-update-holders.ps1" -InstallDir "$INSTDIR" -PackageChannel "$1" -TargetVersion "${VERSION}"'
    Pop $1
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0" /SD IDOK
    ${If} ${isUpdated}
    ${AndIf} ${Silent}
      System::Call 'kernel32::SetEnvironmentVariable(t "ADE_RELEASE_APP_EXE", t "$INSTDIR\${APP_EXECUTABLE_FILENAME}")i'
      ; A timeout reads as "not left closed": DAEX reopens, as on any failure.
      nsExec::Exec /TIMEOUT=${ADE_PS_CHECK_TIMEOUT_MS} `${ADE_RELEASE_UPDATE_WINDOW}`
      Pop $0
      ${If} $0 == 1
        DetailPrint "The update ran on quit: leaving DAEX closed."
      ${Else}
        DetailPrint "Reopening the installed DAEX so its background service comes back."
        Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
      ${EndIf}
    ${EndIf}
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend
!macro customUnInstallCheck
  !insertmacro adeHandleUninstallResult
!macroend
!macro customUnInstallCheckCurrentUser
  !insertmacro adeHandleUninstallResult
!macroend

!macro customInit
  Var /GLOBAL adeHadPreviousInstall
  StrCpy $adeHadPreviousInstall "0"
  ReadRegStr $R9 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  ${If} $R9 != ""
    StrCpy $adeHadPreviousInstall "1"
  ${EndIf}
!macroend

; The Start menu shortcut is named DAEX (nsis.shortcutName, set per channel by
; run-electron-builder.mjs) while productName, the exe and the install folder
; stay ADE. On an update electron-builder's addStartMenuLink renames the old
; shortcut (its name comes from ShortcutName in the install key, "ADE" before
; the rename) to the new one and stamps the AUMID on it again. That Rename
; fails when a shortcut with the new name already exists, which would leave
; both in the Start menu. Then the old one goes, but only when it opens this
; install's exe. Exit 0 = it does. Runs only in that rare case.
!define ADE_OLD_SHORTCUT_OPENS_APP `"$adePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try{$$t=(New-Object -ComObject WScript.Shell).CreateShortcut($$env:ADE_OLD_SHORTCUT).TargetPath;if($$t -and [IO.Path]::GetFullPath($$t) -eq [IO.Path]::GetFullPath($$env:ADE_SHORTCUT_APP_EXE)){exit 0}}catch{};exit 1"`
!macro adeRemoveStaleStartMenuLink
  ${If} $oldStartMenuLink != $newStartMenuLink
  ${AndIf} ${FileExists} "$oldStartMenuLink"
  ${AndIf} ${FileExists} "$newStartMenuLink"
    System::Call 'kernel32::SetEnvironmentVariable(t "ADE_OLD_SHORTCUT", t "$oldStartMenuLink")i'
    System::Call 'kernel32::SetEnvironmentVariable(t "ADE_SHORTCUT_APP_EXE", t "$appExe")i'
    !insertmacro adeResolvePowerShell
    nsExec::Exec /TIMEOUT=${ADE_PS_SHORTCUT_TIMEOUT_MS} `${ADE_OLD_SHORTCUT_OPENS_APP}`
    Pop $0
    ${If} $0 == 0
      Delete "$oldStartMenuLink"
      DetailPrint "Removed the old $oldShortcutName Start menu shortcut."
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  !insertmacro adeRemoveStaleStartMenuLink
  !insertmacro adeResolvePowerShell

  StrCpy $2 "stable"
  ${If} "${PRODUCT_NAME}" == "ADE Alpha"
    StrCpy $2 "alpha"
  ${ElseIf} "${PRODUCT_NAME}" == "ADE Beta"
    StrCpy $2 "beta"
  ${EndIf}

  ; An update refreshes only the terminal shim here: the relaunched app
  ; reinstalls, restarts and verifies the background service itself, so doing
  ; it here too only kept ADE closed longer (see windows-install-setup.ps1).
  StrCpy $3 ""
  ${If} ${isUpdated}
    StrCpy $3 "-Updating"
  ${EndIf}

  DetailPrint "Step 1 of 2: configuring the DAEX terminal command and starting the background service..."
  nsExec::ExecToLog /TIMEOUT=${ADE_PS_SETUP_TIMEOUT_MS} '"$adePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\ade-cli\windows-install-setup.ps1" -InstallDir "$INSTDIR" -AppExecutableName "${APP_EXECUTABLE_FILENAME}" -PackageChannel "$2" $3'
  Pop $0
  ${If} $0 != 0
    DetailPrint "Step 1 of 2 failed with exit code $0."
    MessageBox MB_ICONSTOP|MB_OK "DAEX could not configure its terminal command or background startup.$\r$\n$\r$\nThe setup step exited with code $0. Run the installer again. If it fails the same way, install from PowerShell with:$\r$\n$\r$\nirm https://ade-app.dev/install.ps1 | iex$\r$\n$\r$\nThat path prints the full error." /SD IDOK
    ${If} $adeHadPreviousInstall != "1"
      DetailPrint "Rolling back the incomplete DAEX installation..."
      ExecWait '"$INSTDIR\${UNINSTALL_FILENAME}" /currentuser /S' $3
      ${If} $3 != 0
        DetailPrint "Incomplete product rollback exited with code $3."
      ${EndIf}
    ${EndIf}
    Abort
  ${EndIf}
  DetailPrint "Step 1 of 2 done."

  ; This runs on updates too. An uninstaller older than the -Updating branch
  ; below removes the rule on every update, and the script is idempotent and
  ; about a second, so putting the rule back costs less than losing it.
  ;
  ; Pre-authorize the LAN sync listener so first run does not raise the Windows
  ; Firewall prompt. Windows only accepts firewall rules from an elevated
  ; process and this installer is per-user (perMachine/allowElevation are both
  ; false), so the script usually reports that it skipped the change instead of
  ; making one. Never fatal: a missing firewall rule costs one Windows prompt,
  ; it does not break the install.
  DetailPrint "Step 2 of 2: pre-authorizing DAEX local network sync in Windows Firewall..."
  nsExec::ExecToLog /TIMEOUT=${ADE_PS_FIREWALL_TIMEOUT_MS} '"$adePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\ade-cli\windows-firewall-rules.ps1" -Action install -InstallDir "$INSTDIR" -AppExecutableName "${APP_EXECUTABLE_FILENAME}" -PackageChannel "$2"'
  Pop $0
  ${If} $0 != 0
    DetailPrint "DAEX could not pre-authorize local network sync. Windows will ask once when you first use sync on this network."
  ${EndIf}
  DetailPrint "Step 2 of 2 done."
!macroend

; The uninstall's own page, after Welcome: whether DAEX's data goes too.
; Unticked by default, and a silent uninstall (an update runs the old
; uninstaller with /S --updated) never shows it, so nothing is deleted unless
; the person ticks it. Inserted by electron-builder only in the uninstaller
; build, after MUI2, so the variable and functions exist only there (-WX
; would fail the installer build on an unreferenced one).
!macro customUnWelcomePage
  !insertmacro MUI_UNPAGE_WELCOME
  Var AdeDeleteDataCheckbox
  Var AdeDeleteData
  UninstPage custom un.adeDeleteDataPage un.adeDeleteDataPageLeave

  Function un.adeDeleteDataPage
    !insertmacro MUI_HEADER_TEXT "Your DAEX data" "Keep it, or delete it with the app."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 30u "DAEX keeps your chats, settings and saved secrets on this computer. Uninstalling leaves them, so reinstalling picks up where you left off."
    Pop $0
    ${NSD_CreateCheckbox} 0 38u 100% 12u "Also delete my DAEX data (chats, secrets, settings)"
    Pop $AdeDeleteDataCheckbox
    ${NSD_SetState} $AdeDeleteDataCheckbox $AdeDeleteData
    ${NSD_CreateLabel} 0 58u 100% 40u "This deletes the data of every DAEX version on this computer (Stable and Alpha too). Your code and repositories stay. Unsaved work in a lane is committed to that lane's own branch first."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  ; Ticked: ask once more, since the reset covers every DAEX version here,
  ; not only the one being uninstalled. No keeps the data and stays on the page.
  Function un.adeDeleteDataPageLeave
    ${NSD_GetState} $AdeDeleteDataCheckbox $AdeDeleteData
    ${If} $AdeDeleteData == ${BST_CHECKED}
      MessageBox MB_ICONEXCLAMATION|MB_YESNO|MB_DEFBUTTON2 "Delete DAEX's chats, settings and saved secrets for every DAEX version on this computer?$\r$\n$\r$\nAny other DAEX version still installed starts over as new." /SD IDNO IDYES adeDeleteDataConfirmed
      StrCpy $AdeDeleteData ${BST_UNCHECKED}
      ${NSD_SetState} $AdeDeleteDataCheckbox ${BST_UNCHECKED}
      Abort
      adeDeleteDataConfirmed:
    ${EndIf}
  FunctionEnd
!macroend

!macro customUnInstall
  !insertmacro adeResolvePowerShell
  StrCpy $2 "stable"
  ${If} "${PRODUCT_NAME}" == "ADE Alpha"
    StrCpy $2 "alpha"
  ${ElseIf} "${PRODUCT_NAME}" == "ADE Beta"
    StrCpy $2 "beta"
  ${EndIf}

  ; electron-builder runs the OLD uninstaller with --updated whenever a new
  ; installer replaces this install, so ${isUpdated} here means "the product is
  ; not going away". Then only the background service stops (nothing may
  ; respawn a brain from the folder being replaced); the firewall rule, the
  ; terminal command, PATH, ade:// and file associations stay for the new
  ; version, which would put each one straight back.
  ${If} ${isUpdated}
    DetailPrint "Stopping the DAEX background service for the update..."
    nsExec::ExecToLog /TIMEOUT=${ADE_PS_SETUP_TIMEOUT_MS} '"$adePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\ade-cli\windows-uninstall-cleanup.ps1" -InstallDir "$INSTDIR" -AppExecutableName "${APP_EXECUTABLE_FILENAME}" -PackageChannel "$2" -Updating'
    Pop $0
    ${If} $0 != 0
      DetailPrint "Stopping the background service exited with code $0."
      MessageBox MB_ICONSTOP|MB_OK "DAEX could not stop its background service for the update. Close DAEX and try again.$\r$\n$\r$\nThe cleanup step exited with code $0." /SD IDOK
      Abort
    ${EndIf}
    Goto adeUninstallCleanupDone
  ${EndIf}

  ; Take the inbound allowance back out before the product goes away, so an
  ; uninstall never leaves a rule pointing at a deleted executable. Same
  ; elevation caveat as install, and same non-fatal handling.
  DetailPrint "Step 1 of 2: removing the DAEX local network sync firewall rules..."
  nsExec::ExecToLog /TIMEOUT=${ADE_PS_FIREWALL_TIMEOUT_MS} '"$adePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\ade-cli\windows-firewall-rules.ps1" -Action uninstall -InstallDir "$INSTDIR" -AppExecutableName "${APP_EXECUTABLE_FILENAME}" -PackageChannel "$2"'
  Pop $0
  ${If} $0 != 0
    DetailPrint "Firewall rule removal exited with code $0. Continuing the uninstall."
  ${EndIf}
  DetailPrint "Step 1 of 2 done."

  DetailPrint "Step 2 of 2: removing the DAEX background service and terminal command..."
  nsExec::ExecToLog /TIMEOUT=${ADE_PS_SETUP_TIMEOUT_MS} '"$adePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\ade-cli\windows-uninstall-cleanup.ps1" -InstallDir "$INSTDIR" -AppExecutableName "${APP_EXECUTABLE_FILENAME}" -PackageChannel "$2"'
  Pop $0
  ${If} $0 != 0
    DetailPrint "Step 2 of 2 failed with exit code $0."
    MessageBox MB_ICONSTOP|MB_OK "DAEX could not remove its background service or terminal command. Close DAEX and try uninstalling again.$\r$\n$\r$\nThe cleanup step exited with code $0." /SD IDOK
    Abort
  ${EndIf}
  DetailPrint "Step 2 of 2 done."

  ; Only when the person ticked "Also delete my DAEX data". The same hard
  ; reset as Settings > System > Advanced > Reset DAEX (`daex reset --all`),
  ; which covers every DAEX version here (the page says so and asks): it commits
  ; unsaved lane work to each lane's branch first and never touches code or
  ; repositories. It runs from this install's own CLI, before the files go,
  ; and the reset never stops its own parents, so this uninstaller survives it.
  ; A failure is reported and the uninstall goes on: the app is already gone.
  ${If} $AdeDeleteData == ${BST_CHECKED}
    DetailPrint "Deleting your DAEX data..."
    nsExec::ExecToLog '"$SYSDIR\cmd.exe" /d /s /c ""$INSTDIR\resources\ade-cli\bin\ade.cmd" reset --all --yes"'
    Pop $0
    ${If} $0 != 0
      DetailPrint "Deleting your DAEX data exited with code $0."
      MessageBox MB_ICONEXCLAMATION|MB_OK "DAEX was uninstalled, but some of its data could not be deleted.$\r$\n$\r$\nReinstall DAEX and use Settings > System > Advanced > Reset DAEX to finish." /SD IDOK
    ${Else}
      DetailPrint "Your DAEX data was deleted."
    ${EndIf}
  ${EndIf}
  adeUninstallCleanupDone:
!macroend
