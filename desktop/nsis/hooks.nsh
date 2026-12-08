; Crunch Code NSIS hooks (Tauri v2 bundle.windows.nsis.installerHooks).
; Prevents Tauri issue #15134 (sidecar node.exe / crunch-sh.exe file locks during upgrade or uninstall)
; by asking the previously installed `crunch-desktop.exe --stop-running` to gracefully stop the
; running server using ONLY the exact PID recorded in `%USERPROFILE%\.crunch-code\server.lock`
; (never searching or killing processes by image name or command line).

!macro NSIS_HOOK_PREINSTALL
  IfFileExists "$INSTDIR\crunch-desktop.exe" 0 +4
    DetailPrint "Stopping running Crunch Code instance via server.lock..."
    nsExec::ExecToLog '"$INSTDIR\crunch-desktop.exe" --stop-running'
    Sleep 300
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  IfFileExists "$INSTDIR\crunch-desktop.exe" 0 +4
    DetailPrint "Stopping running Crunch Code instance via server.lock..."
    nsExec::ExecToLog '"$INSTDIR\crunch-desktop.exe" --stop-running'
    Sleep 300
!macroend
