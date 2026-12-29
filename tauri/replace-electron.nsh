; Extra steps for the Windows installer (Tauri's own template does the rest). Up to 0.0.4 spicytop was an Electron app, with another kind of
; installer: this one takes its place. Themes, extensions and settings stay, both apps keep them in the same folder.
!define ELECTRON_KEY "d71c1d73-4c96-5f83-8980-2e01d90cc073" ; electron-builder's id for app.spicytop

; The old app starts the new installer with "--updated" and expects no questions. Start again the way this installer does that.
!define MUI_CUSTOMFUNCTION_GUIINIT ComesFromElectron
Function ComesFromElectron
  ClearErrors
  ${GetOptions} $CMDLINE "--updated" $R0
  ${IfNot} ${Errors}
    Exec '"$EXEPATH" /P /R'
    Quit
  ${EndIf}
FunctionEnd

Var ElectronDir
Var ElectronDesktop
!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ELECTRON_KEY}" "UninstallString"
  ${If} $R0 != ""
    ReadRegStr $ElectronDir HKCU "Software\${ELECTRON_KEY}" "InstallLocation"
    ${If} $ElectronDir == ""
      StrCpy $ElectronDir "$LOCALAPPDATA\Programs\spicytop"
    ${EndIf}
    ${If} ${FileExists} "$DESKTOP\spicytop.lnk"
      StrCpy $ElectronDesktop 1
    ${EndIf}
    DetailPrint "Removing the old version…"
    ; from a copy, because the folder goes. It waits for the old app to close, and leaves your data alone.
    InitPluginsDir
    CopyFiles /SILENT "$ElectronDir\Uninstall spicytop.exe" "$PLUGINSDIR\old-uninstaller.exe"
    ExecWait '"$PLUGINSDIR\old-uninstaller.exe" /S /KEEP_APP_DATA /currentuser --updated _?=$ElectronDir' $R1
    DetailPrint "Old version: $R1"
    SetOutPath $INSTDIR
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; no new desktop icon for who had removed the old one
  ${If} $ElectronDir != ""
  ${AndIf} $ElectronDesktop != 1
    Delete "$DESKTOP\spicytop.lnk"
  ${EndIf}
!macroend
