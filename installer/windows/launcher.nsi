Unicode true
!include "LogicLib.nsh"
!ifndef APP_VERSION
  !define APP_VERSION "1.1.0"
!endif
!ifndef OUTPUT_FILE
  !error "Pass /DOUTPUT_FILE=<MemoJournal.exe>"
!endif
!ifndef ICON_FILE
  !error "Pass /DICON_FILE=<journal.ico>"
!endif
Name "记忆手帐"
OutFile "${OUTPUT_FILE}"
Icon "${ICON_FILE}"
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
ShowInstDetails nevershow
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "记忆手帐"
VIAddVersionKey /LANG=2052 "FileDescription" "记忆手帐本地网页启动器"
VIAddVersionKey /LANG=2052 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=2052 "LegalCopyright" "AnselKocen"
Var PowerShellPath
Section
  StrCpy $PowerShellPath "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 +2
    StrCpy $PowerShellPath "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::Exec '"$PowerShellPath" -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "$EXEDIR\launcher\Launcher.ps1" -InstallDir "$EXEDIR"'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "记忆手帐未正常启动。请重新运行安装包修复；你的记录会保留。"
  ${EndIf}
SectionEnd
