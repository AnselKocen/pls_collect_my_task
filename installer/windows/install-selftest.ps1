# Windows CI / dedicated clean test account only. Never overwrites an existing user installation.
param([Parameter(Mandatory=$true)][string]$InstallerPath,[string]$EvidencePath)
$ErrorActionPreference='Stop'
Set-StrictMode -Version 2.0
. (Join-Path $PSScriptRoot 'Runtime.ps1')
. (Join-Path $PSScriptRoot 'LauncherCore.ps1')
if([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT){throw 'This smoke test requires Windows.'}
$registry='HKCU:\Software\MemoJournal'
$desktop=Join-Path ([Environment]::GetFolderPath('Desktop')) '记忆手帐.lnk'
$startMenu=Join-Path ([Environment]::GetFolderPath('Programs')) '记忆手帐'
if((Test-Path $registry) -or (Test-Path $desktop) -or (Test-Path $startMenu)){throw '请使用没有安装过记忆手帐的独立测试账户；自测不会覆盖现有安装。'}
$temporary=Join-Path ([IO.Path]::GetTempPath()) ('Memo Journal 静默安装 '+[Guid]::NewGuid().ToString('N'))
$target=Join-Path $temporary '程序 with spaces'
$dataRoot=Join-Path $temporary '个人记录'
[void][IO.Directory]::CreateDirectory($temporary)
$saved=@{}
foreach($name in @('MEMO_LAUNCHER_USER_DATA','MEMO_LAUNCHER_NO_BROWSER','MEMO_LAUNCHER_NO_UI','CLAUDE_CLI','CODEX_CLI','CODEBUDDY_CLI')){
    $saved[$name]=[Environment]::GetEnvironmentVariable($name,'Process')
}
$env:MEMO_LAUNCHER_USER_DATA=$dataRoot;$env:MEMO_LAUNCHER_NO_BROWSER='1';$env:MEMO_LAUNCHER_NO_UI='1'
$env:CLAUDE_CLI=Join-Path $temporary 'missing-ai.exe';$env:CODEX_CLI=$env:CLAUDE_CLI;$env:CODEBUDDY_CLI=$env:CLAUDE_CLI
$paths=Get-MemoPaths $target
$passed=$false
function Assert([bool]$Condition,[string]$Message){if(-not $Condition){throw $Message}}
function Run-Silent([string]$Executable,[string]$Arguments){
    $start=New-Object Diagnostics.ProcessStartInfo
    $start.FileName=$Executable;$start.Arguments=$Arguments;$start.UseShellExecute=$false;$start.CreateNoWindow=$true
    $p=New-Object Diagnostics.Process;$p.StartInfo=$start
    try{[void]$p.Start();if(-not $p.WaitForExit(180000)){$p.Kill();throw 'silent installer timeout'};Assert ($p.ExitCode -eq 0) ('native process failed: '+$p.ExitCode)}finally{$p.Dispose()}
}
function Stop-Installed {
    $r=Invoke-MemoProcess -Executable (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -Arguments @('-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass','-File',(Join-Path $target 'launcher\Launcher.ps1'),'-InstallDir',$target,'-Action','Stop') -TimeoutSeconds 100
    Assert ($r.Code -eq 0) ('installed launcher stop failed: '+$r.Err)
}
function Open-Installed([string]$Previous='') {
    [void](Start-Process (Join-Path $target 'MemoJournal.exe') -PassThru)
    $file=Join-Path $paths.Control 'last-launch-url.json'
    $deadline=[DateTime]::UtcNow.AddSeconds(90)
    while([DateTime]::UtcNow -lt $deadline){
        if([IO.File]::Exists($file)){
            try{$entry=[IO.File]::ReadAllText($file,[Text.Encoding]::UTF8)|ConvertFrom-Json;if($entry.url -cne $Previous){return [string]$entry.url}}catch{}
        }
        Start-Sleep -Milliseconds 200
    }
    throw 'installed desktop launcher did not record a fresh browser-open URL'
}
try{
    Run-Silent ([IO.Path]::GetFullPath($InstallerPath)) ('/S /D='+$target)
    foreach($file in @('MemoJournal.exe','Uninstall.exe','launcher\LauncherCore.ps1','app\server.js','install-manifest.json')){Assert ([IO.File]::Exists((Join-Path $target $file))) ('missing installed file '+$file)}
    Assert ((Test-Path $desktop) -and (Test-Path $startMenu)) 'installer did not create shortcuts'
    $first=Open-Installed
    Assert ($first -match '\?launch=[a-f0-9]{32}$') 'first desktop open has no launch token'
    $port=Get-MemoSavedPort $paths;$url='http://localhost:'+$port
    $health=Invoke-RestMethod ($url+'/api/health') -UseBasicParsing
    Assert (Test-MemoOwnedHealth $paths $port $health) 'installed service identity mismatch'
    $second=Open-Installed $first
    $again=Invoke-RestMethod ($url+'/api/health') -UseBasicParsing
    Assert ($second -cne $first -and $again.pid -eq $health.pid) 'repeat click did not refresh launch token or created a second backend'
    $body=[Text.Encoding]::UTF8.GetBytes((@{content='静默安装升级保留的合成记录';tags=@('CI')}|ConvertTo-Json))
    $memo=Invoke-RestMethod ($url+'/api/memos') -Method Post -Body $body -ContentType 'application/json;charset=utf-8' -UseBasicParsing
    [void](Invoke-MemoNotificationRequest $url $health 'test' @{})
    Stop-Installed
    Run-Silent ([IO.Path]::GetFullPath($InstallerPath)) ('/S /D='+$target)
    [void](Open-Installed $second)
    $port=Get-MemoSavedPort $paths;$url='http://localhost:'+$port
    $memos=@(Invoke-RestMethod ($url+'/api/memos') -UseBasicParsing)
    Assert (@($memos|Where-Object{$_.id -ceq $memo.id}).Count -eq 1) 'silent reinstall lost the saved record'
    Stop-Installed
    Run-Silent (Join-Path $target 'Uninstall.exe') ('/S _?='+$target)
    Assert (-not(Test-Path (Join-Path $target 'app'))) 'silent uninstall left program files'
    Assert ([IO.File]::Exists((Join-Path $paths.Data 'memo.sqlite'))) 'uninstall deleted user data'
    Assert (-not(Test-Path $registry) -and -not(Test-Path $desktop) -and -not(Test-Path $startMenu)) 'uninstall left registration or shortcuts'
    $passed=$true
    if($EvidencePath){Write-MemoJson $EvidencePath @{passed=$true;nativeWindowsNotificationsVerified=$false;checks=@('NSIS silent install','Unicode/custom path','desktop/start menu shortcuts','native launcher startup and duplicate click','fresh launch tokens','silent reinstall preserves records','native stop event and silent uninstall','user data retained')}}
    Write-Host 'PASS: NSIS silent install/reinstall/uninstall, native startup/duplicate open/stop, Unicode paths, data retention. OS notification display remains unverified.'
}finally{
    if(-not $passed -and (Test-Path (Join-Path $target 'launcher\Launcher.ps1'))){try{Stop-Installed}catch{}}
    foreach($name in $saved.Keys){[Environment]::SetEnvironmentVariable($name,$saved[$name],'Process')}
    if($passed){Remove-Item -LiteralPath $temporary -Recurse -Force}else{Write-Host ('Windows smoke evidence retained: '+$temporary)}
}
