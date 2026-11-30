Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!ifndef APP_VERSION
  !define APP_VERSION "1.1.0"
!endif
!ifndef STAGING_DIR
  !error "Pass /DSTAGING_DIR=<directory containing app/, install-manifest.json, MemoJournal.exe>"
!endif
!ifndef OUTPUT_FILE
  !error "Pass /DOUTPUT_FILE=<Windows installer.exe>"
!endif
!ifndef ICON_FILE
  !error "Pass /DICON_FILE=<journal.ico>"
!endif
!define SOURCE_DIR "."
!macro MemoMessage Flags Text
  IfSilent +2 0
    MessageBox ${Flags} "${Text}"
!macroend

!define PRODUCT_NAME "记忆手帐"
!define PRODUCT_VERSION "${APP_VERSION}"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\MemoJournal"
Name "${PRODUCT_NAME}"
OutFile "${OUTPUT_FILE}"
Icon "${ICON_FILE}"
UninstallIcon "${ICON_FILE}"
InstallDir "$LOCALAPPDATA\Programs\MemoJournal"
InstallDirRegKey HKCU "Software\MemoJournal" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ManifestDPIAware true
ShowInstDetails show
ShowUninstDetails show
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "记忆手帐安装程序"
VIAddVersionKey /LANG=2052 "FileDescription" "记忆手帐 Windows 安装程序"
VIAddVersionKey /LANG=2052 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=2052 "LegalCopyright" "AnselKocen"

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "安装记忆手帐"
!define MUI_WELCOMEPAGE_TEXT "安装后点击图标，在浏览器中使用本地手帐。$\r$\n$\r$\n安装器会复用兼容的运行环境；缺少时下载手帐专用环境。AI 助手可以打开手帐后再配置，基础记录无需 AI。$\r$\n$\r$\n升级会先退出后台服务，保留你的记录。"
!insertmacro MUI_PAGE_WELCOME
!define MUI_DIRECTORYPAGE_TEXT_TOP "请选择空文件夹，或使用已登记的记忆手帐安装位置。你的记录保存在个人数据文件夹，与安装位置分开。"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "打开记忆手帐"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenInstalledJournal
!define MUI_FINISHPAGE_TEXT "安装完成。以后点击桌面或开始菜单中的小猫图标即可打开。$\r$\n$\r$\n关闭网页后后台继续运行，可在系统托盘里选择“退出服务”。你的记录保存在个人数据文件夹，更新或卸载程序不会删除记录。"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Var PowerShellPath
Var PreparationResult
Var PreviousInstallDir
Var SetupMutex
Var StagingStarted

Function .onInit
  SetShellVarContext current
  StrCpy $StagingStarted 0
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\MemoJournal.Setup") p.r0 ?e'
  Pop $1
  StrCpy $SetupMutex $0
  ${If} $1 == 183
    !insertmacro MemoMessage MB_OK|MB_ICONINFORMATION "另一个记忆手帐安装或卸载程序正在运行，请等待它完成。"
    Abort
  ${EndIf}
  ReadRegStr $PreviousInstallDir HKCU "Software\MemoJournal" "InstallDir"
  StrCpy $PowerShellPath "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 +2
    StrCpy $PowerShellPath "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
FunctionEnd

Function CleanupStaging
  ${If} $StagingStarted == 1
    RMDir /r "$INSTDIR\app.staging"
    RMDir /r "$INSTDIR\launcher.staging"
    Delete "$INSTDIR\install-manifest.staging.json"
    Delete "$INSTDIR\MemoJournal.staging.exe"
    RMDir "$INSTDIR"
  ${EndIf}
FunctionEnd

Function .onInstFailed
  Call CleanupStaging
FunctionEnd

Function .onGUIEnd
  Call CleanupStaging
FunctionEnd

Function .onVerifyInstDir
  ; Never accept an unrelated nonempty directory merely because it contains a manifest.
  StrCmp $INSTDIR $PreviousInstallDir allowed
  FindFirst $0 $1 "$INSTDIR\*"
  IfErrors allowed
  find_next:
    StrCmp $1 "" empty
    StrCmp $1 "." next_entry
    StrCmp $1 ".." next_entry
    FindClose $0
    Abort
  next_entry:
    FindNext $0 $1
    IfErrors empty find_next
  empty:
    FindClose $0
  allowed:
FunctionEnd

Function OpenInstalledJournal
  Exec '"$INSTDIR\MemoJournal.exe"'
FunctionEnd

Section "记忆手帐" Main
  SetShellVarContext current
  Call .onVerifyInstDir
  StrCpy $StagingStarted 1
  SetOutPath "$INSTDIR\app.staging"
  File /r "${STAGING_DIR}/app/*"
  SetOutPath "$INSTDIR\launcher.staging"
  File "${SOURCE_DIR}/Runtime.ps1"
  File "${SOURCE_DIR}/Prepare.ps1"
  File "${SOURCE_DIR}/Launcher.ps1"
  File "${SOURCE_DIR}/LauncherCore.ps1"
  File /oname=journal.ico "${ICON_FILE}"
  SetOutPath "$INSTDIR"
  File /oname=install-manifest.staging.json "${STAGING_DIR}/install-manifest.json"
  File /oname=MemoJournal.staging.exe "${STAGING_DIR}/MemoJournal.exe"

  DetailPrint "检查程序文件与已有运行环境…"
  nsExec::ExecToLog '"$PowerShellPath" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\launcher.staging\Prepare.ps1" -InstallDir "$INSTDIR" -ManifestPath "$INSTDIR\install-manifest.staging.json" -PayloadDir "$INSTDIR\app.staging"'
  Pop $PreparationResult
  ${If} $PreparationResult != 0
    RMDir /r "$INSTDIR\app.staging"
    RMDir /r "$INSTDIR\launcher.staging"
    Delete "$INSTDIR\install-manifest.staging.json"
    Delete "$INSTDIR\MemoJournal.staging.exe"
    !insertmacro MemoMessage MB_OK|MB_ICONSTOP "运行环境准备未完成。请确认网络可访问 nodejs.org 后重试。已有程序和记录已保留。"
    Abort
  ${EndIf}

  ; Signal the per-user launcher regardless of the previous installation directory.
  ; The staged controller can also stop a detached service left by a crashed launcher.
  DetailPrint "正在退出已有后台服务…"
  nsExec::ExecToLog '"$PowerShellPath" -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "$INSTDIR\launcher.staging\Launcher.ps1" -InstallDir "$INSTDIR" -ManifestPath "$INSTDIR\install-manifest.staging.json" -PayloadDir "$INSTDIR\app.staging" -Action Stop'
  Pop $PreparationResult
  ${If} $PreparationResult != 0
    !insertmacro MemoMessage MB_OK|MB_ICONSTOP "已有服务尚未退出，请先在系统托盘中退出记忆手帐，再重试安装。"
    Abort
  ${EndIf}
  Sleep 600

  ; Keep a rollback copy until all new files are in place.
  RMDir /r "$INSTDIR\app.previous"
  RMDir /r "$INSTDIR\launcher.previous"
  Delete "$INSTDIR\install-manifest.previous.json"
  Delete "$INSTDIR\MemoJournal.previous.exe"
  ClearErrors
  IfFileExists "$INSTDIR\app\*.*" 0 +2
    Rename "$INSTDIR\app" "$INSTDIR\app.previous"
  IfErrors commit_failed
  IfFileExists "$INSTDIR\launcher\*.*" 0 +2
    Rename "$INSTDIR\launcher" "$INSTDIR\launcher.previous"
  IfErrors rollback_app
  IfFileExists "$INSTDIR\install-manifest.json" 0 +2
    Rename "$INSTDIR\install-manifest.json" "$INSTDIR\install-manifest.previous.json"
  IfErrors rollback_launcher
  IfFileExists "$INSTDIR\MemoJournal.exe" 0 +2
    Rename "$INSTDIR\MemoJournal.exe" "$INSTDIR\MemoJournal.previous.exe"
  IfErrors rollback_manifest
  Rename "$INSTDIR\app.staging" "$INSTDIR\app"
  IfErrors rollback_executable
  Rename "$INSTDIR\launcher.staging" "$INSTDIR\launcher"
  IfErrors rollback_new_app
  Rename "$INSTDIR\install-manifest.staging.json" "$INSTDIR\install-manifest.json"
  IfErrors rollback_new_launcher
  Rename "$INSTDIR\MemoJournal.staging.exe" "$INSTDIR\MemoJournal.exe"
  IfErrors rollback_new_manifest
  Goto commit_done

  rollback_new_manifest:
    Delete "$INSTDIR\install-manifest.json"
  rollback_new_launcher:
    RMDir /r "$INSTDIR\launcher"
  rollback_new_app:
    RMDir /r "$INSTDIR\app"
  rollback_executable:
    Rename "$INSTDIR\MemoJournal.previous.exe" "$INSTDIR\MemoJournal.exe"
  rollback_manifest:
    Rename "$INSTDIR\install-manifest.previous.json" "$INSTDIR\install-manifest.json"
  rollback_launcher:
    Rename "$INSTDIR\launcher.previous" "$INSTDIR\launcher"
  rollback_app:
    Rename "$INSTDIR\app.previous" "$INSTDIR\app"
  commit_failed:
    !insertmacro MemoMessage MB_OK|MB_ICONSTOP "无法替换程序文件。已尝试恢复旧版本，请关闭正在使用安装目录的程序后重试。你的记录未被删除。"
    Abort

  commit_done:
  RMDir /r "$INSTDIR\app.previous"
  RMDir /r "$INSTDIR\launcher.previous"
  Delete "$INSTDIR\install-manifest.previous.json"
  Delete "$INSTDIR\MemoJournal.previous.exe"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\记忆手帐"
  CreateShortcut "$SMPROGRAMS\记忆手帐\记忆手帐.lnk" "$INSTDIR\MemoJournal.exe" "" "$INSTDIR\launcher\journal.ico"
  CreateShortcut "$SMPROGRAMS\记忆手帐\卸载记忆手帐.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\记忆手帐.lnk" "$INSTDIR\MemoJournal.exe" "" "$INSTDIR\launcher\journal.ico"
  WriteRegStr HKCU "Software\MemoJournal" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "记忆手帐"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "AnselKocen"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\launcher\journal.ico"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
SectionEnd

Function un.onInit
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\MemoJournal.Setup") p.r0 ?e'
  Pop $1
  StrCpy $SetupMutex $0
  ${If} $1 == 183
    !insertmacro MemoMessage MB_OK|MB_ICONINFORMATION "另一个记忆手帐安装或卸载程序正在运行，请等待它完成。"
    Abort
  ${EndIf}
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  StrCpy $PowerShellPath "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 +2
    StrCpy $PowerShellPath "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  nsExec::ExecToLog '"$PowerShellPath" -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "$INSTDIR\launcher\Launcher.ps1" -InstallDir "$INSTDIR" -Action Stop'
  Pop $PreparationResult
  ${If} $PreparationResult != 0
    !insertmacro MemoMessage MB_OK|MB_ICONSTOP "请先退出后台服务再卸载。你的记录会保留。"
    Abort
  ${EndIf}
  Delete "$DESKTOP\记忆手帐.lnk"
  RMDir /r "$SMPROGRAMS\记忆手帐"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\launcher"
  RMDir /r "$INSTDIR\app.previous"
  RMDir /r "$INSTDIR\launcher.previous"
  Delete "$INSTDIR\install-manifest.json"
  Delete "$INSTDIR\MemoJournal.exe"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  DeleteRegKey HKCU "Software\MemoJournal"
  ; Deliberately preserve LocalAppData\记忆手帐 (records, backups and private runtime).
SectionEnd
