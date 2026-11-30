# Runs the real PowerShell HTTP client against an isolated real journal backend.
param([Parameter(Mandatory=$true)][string]$PayloadDir, [Parameter(Mandatory=$true)][string]$NodePath, [string]$EvidencePath)
$ErrorActionPreference='Stop'
Set-StrictMode -Version 2.0
. (Join-Path $PSScriptRoot 'Runtime.ps1')
. (Join-Path $PSScriptRoot 'LauncherCore.ps1')
$temporary=Join-Path ([IO.Path]::GetTempPath()) ('memo-win-protocol-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temporary)
$paths=@{Data=(Join-Path $temporary '中文 data');Config=(Join-Path $temporary 'config');Control=(Join-Path $temporary 'control')}
foreach ($path in $paths.Values) { [void][IO.Directory]::CreateDirectory($path) }
$listener=New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback,0)
$listener.Start();$port=$listener.LocalEndpoint.Port;$listener.Stop()
$script:MemoProtocol=@{Url=('http://localhost:'+$port);Identity=$null;Displays=0}
$payload=[IO.Path]::GetFullPath($PayloadDir)
$NodePath=[IO.Path]::GetFullPath($NodePath)
$controller=Join-Path $payload 'service-control.js'
$missing=Join-Path $temporary 'no-ai-cli'
$environment=@{MEMO_DATA_DIR=$paths.Data;MEMO_CONFIG_DIR=$paths.Config;MEMO_CONTROL_DIR=$paths.Control;PORT=[string]$port;
    MEMO_BROWSER_LAUNCHER='1';MEMO_NO_OPEN='1';CLAUDE_CLI=$missing;CODEX_CLI=$missing;CODEBUDDY_CLI=$missing}
$started=$false;$passed=$false
function Assert([bool]$Condition,[string]$Message) { if(-not $Condition){throw $Message} }
function Control([string]$Action) {
    $r=Invoke-MemoProcess -Executable $NodePath -Arguments @($controller,$Action) -WorkingDirectory $payload -Environment $environment -TimeoutSeconds 75
    if($r.Code -ne 0){throw ($r.Err+$r.Out)}
}
function Request([string]$Route,[hashtable]$Body) {
    return (Invoke-MemoNotificationRequest $script:MemoProtocol.Url $script:MemoProtocol.Identity $Route $Body)
}
try {
    Control 'start';$started=$true
    $script:MemoProtocol.Identity=Invoke-RestMethod ($script:MemoProtocol.Url+'/api/health') -UseBasicParsing
    $oldIdentity=$script:MemoProtocol.Identity
    $created=Request 'test' @{}
    $old=Invoke-RestMethod ($script:MemoProtocol.Url+'/api/scheduled/pending') -Headers @{'X-Memo-Notifications'='launcher'} -UseBasicParsing
    Assert (@($old.pending).Count -eq 0) 'legacy GET must not consume installed notifications'
    $claim=Request 'claim' @{consumer='windows';limit=1}
    Assert (@($claim.pending).Count -eq 1) 'claim must return the synthetic notification'
    $lease=$claim.pending[0]
    Assert ($lease.notificationId -ceq $created.notificationId) 'claim changed notification identity'
    [void](Request 'release' @{notificationId=$lease.notificationId;leaseToken=$lease.leaseToken})
    $state=New-MemoNotificationState $paths.Control $oldIdentity.dataId {}
    Invoke-MemoNotificationStep $state {param($r,$b) Request $r $b} {param($m) $script:MemoProtocol.Displays++}
    Assert ($state.Current.stage -eq 'waitingShown' -and [IO.File]::Exists($state.Path)) 'real claim must be durable before simulated OS display'
    $lease=$state.Current.notification
    Control 'stop';$started=$false
    Control 'start';$started=$true
    $script:MemoProtocol.Identity=Invoke-RestMethod ($script:MemoProtocol.Url+'/api/health') -UseBasicParsing
    $rejected=$false
    try { [void](Invoke-MemoNotificationRequest $script:MemoProtocol.Url $oldIdentity 'ack' @{notificationId=$lease.notificationId;leaseToken=$lease.leaseToken}) }
    catch {$rejected=$_.Exception.Data['StatusCode'] -eq 409}
    Assert $rejected 'stale expected service identity must be rejected'
    $state=New-MemoNotificationState $paths.Control $script:MemoProtocol.Identity.dataId {}
    Invoke-MemoNotificationStep -State $state -Request {param($r,$b) Request $r $b} -Show {} -Allowed $false
    Assert ($null -eq $state.Current) 'crash recovery must release an unconfirmed claim'
    Invoke-MemoNotificationStep -State $state -Request {param($r,$b) Request $r $b} -Show {param($m) $script:MemoProtocol.Displays++} -Now ([DateTime]::UtcNow.AddSeconds(61))
    Assert ($state.Current.notification.notificationId -ceq $created.notificationId) 'unconfirmed notification was lost across backend restart'
    $lease=$state.Current.notification
    $wrong=$script:MemoProtocol.Identity | ConvertTo-Json | ConvertFrom-Json
    $wrong.pid=[int]$wrong.pid+10000
    $rejected=$false
    try {[void](Invoke-MemoNotificationRequest $script:MemoProtocol.Url $wrong 'claim' @{consumer='windows';limit=1})}catch{$rejected=$true}
    Assert $rejected 'client must reject an unexpected response identity'
    Set-MemoBalloonShown -State $state -AttemptId $state.Current.attemptId
    $state=New-MemoNotificationState $paths.Control $script:MemoProtocol.Identity.dataId {}
    Invoke-MemoNotificationStep -State $state -Request {param($r,$b) Request $r $b} -Show {} -Allowed $false
    Assert ($null -eq $state.Current) 'accepted notification must recover and ack after launcher restart'
    [void](Request 'ack' @{notificationId=$lease.notificationId;leaseToken=$lease.leaseToken})
    $remaining=Request 'claim' @{consumer='windows';limit=1}
    Assert (@($remaining.pending).Count -eq 0) 'acknowledged notification was delivered twice'
    $passed=$true
    if($EvidencePath){Write-MemoJson $EvidencePath @{passed=$true;client='official PowerShell HTTP + persistent delivery core';nativeWindowsNotificationsVerified=$false;
        checks=@('real claim/release/ack protocol','legacy GET does not consume','durable lease before display','backend and launcher restart recovery','stale instance rejection','response PID identity rejection','idempotent ACK','simulated OS shown event before ACK') }}
    Write-Host 'PASS: real PowerShell notification HTTP protocol, lease persistence/recovery, stale/response identity rejection, idempotent ack. OS shown events were simulated.'
}finally{
    if($started){try{Control 'stop'}catch{Write-Warning 'isolated test backend did not stop'}}
    if($passed){Remove-Item -LiteralPath $temporary -Recurse -Force}else{Write-Host ('Evidence retained: '+$temporary)}
}
