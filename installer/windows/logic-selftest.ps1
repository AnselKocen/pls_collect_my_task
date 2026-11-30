# Runs on official PowerShell on macOS/Linux/Windows; does not simulate actual OS notification acceptance.
param([string]$EvidencePath)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
$checks = New-Object 'Collections.Generic.List[string]'
foreach ($file in Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1') {
    $tokens=$null; $errors=$null
    [void][Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$errors)
    if ($errors.Count -gt 0) { throw ($errors | Out-String) }
}
$checks.Add('official PowerShell AST: all Windows PS1 sources')
. (Join-Path $PSScriptRoot 'Runtime.ps1')
. (Join-Path $PSScriptRoot 'LauncherCore.ps1')
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('memo-notification-logic-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temporary)
$script:T = $null
$clock = [DateTime]::UtcNow

function Assert([bool]$Condition, [string]$Message) { if (-not $Condition) { if ($script:T) { Write-Host (@{current=$script:T.State.Current;status=$script:T.State.Status;calls=@($script:T.Calls);queue=$script:T.Queue.Count} | ConvertTo-Json -Depth 6) }; throw $Message } }
function New-Scenario([int]$Count = 1) {
    $dir = Join-Path $temporary ([Guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($dir)
    $queue = New-Object 'Collections.Generic.Queue[object]'
    for ($i=0; $i -lt $Count; $i++) { $queue.Enqueue([pscustomobject]@{notificationId=('n'+$i);leaseToken=('lease'+$i);message=('合成提醒'+$i);leaseUntil=([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+120000)}) }
    $script:T = @{Dir=$dir;Queue=$queue;State=(New-MemoNotificationState $dir 'data-test' {});Calls=(New-Object 'Collections.Generic.List[string]');
        Shown=(New-Object 'Collections.Generic.List[string]');Cancelled=(New-Object 'Collections.Generic.List[string]');Receipts=@{};AckLost=$false;AckExpired=$false;ShowThrows=$false}
}
function Fake-Request([string]$Route, [hashtable]$Body) {
    $script:T.Calls.Add($Route)
    switch ($Route) {
        'claim' {
            Assert ($Body.limit -eq 1 -and $Body.consumer -eq 'windows') 'claim must request exactly one Windows reminder'
            if ($script:T.Queue.Count -eq 0) { return @{pending=@()} }
            return @{pending=@($script:T.Queue.Peek());leaseMs=120000}
        }
        'ack' {
            if ($script:T.AckExpired) { $e=New-Object Exception('lease expired'); $e.Data['StatusCode']=409; throw $e }
            if (-not $script:T.Receipts.ContainsKey($Body.leaseToken)) {
                Assert ($script:T.Queue.Peek().leaseToken -ceq $Body.leaseToken) 'wrong ack token'
                [void]$script:T.Queue.Dequeue(); $script:T.Receipts[$Body.leaseToken]=$true
            }
            if ($script:T.AckLost) { $script:T.AckLost=$false; throw 'synthetic lost ACK response' }
            return @{ok=$true}
        }
        'release' { return @{ok=$true} }
        default { throw 'unexpected fake route' }
    }
}
function Fake-Show([string]$Message) {
    Assert ([IO.File]::Exists($script:T.State.Path)) 'claim must be durably saved before ShowBalloonTip'
    if ($script:T.ShowThrows) { throw 'synthetic OS rejection' }
    $script:T.Shown.Add($Message)
}
function Step([int]$Seconds, [bool]$Allowed=$true) {
    Invoke-MemoNotificationStep -State $script:T.State -Request { param($r,$b) Fake-Request $r $b } -Show { param($m) Fake-Show $m } -Allowed $Allowed -Now $clock.AddSeconds($Seconds) -CancelShow { param($attempt) $script:T.Cancelled.Add($attempt) }
}

try {
    $one=New-MemoLaunchUrl 'http://localhost:3013'; $two=New-MemoLaunchUrl 'http://localhost:3013'
    Assert ($one -cne $two -and $one -match '/\?launch=[a-f0-9]{32}$' -and $two -match '/\?launch=[a-f0-9]{32}$') 'each open must receive a fresh launch token'
    $checks.Add('fresh launch token on every browser-open request')
    $paths=@{Data=(Join-Path $temporary '中文 data');Control=(Join-Path $temporary '控制')}
    [void][IO.Directory]::CreateDirectory($paths.Control)
    $port=Find-MemoServicePort $paths 3013 { param($p) $null } { param($p) $p -eq 3014 }
    Assert ($port -eq 3014 -and (Get-MemoSavedPort $paths) -eq 3014) 'occupied port must be skipped and selected port persisted'
    $identity=@{application='memo-journal';protocol=1;ready=$true;pid=123;instanceId='instance-test';dataId=(Get-MemoDataIdentity $paths)}
    Write-MemoJson (Join-Path $paths.Control '.server-state.json') @{port=3014;pid=123;instanceId='instance-test';dataId=$identity.dataId}
    $script:ownedHealth=$identity
    $port=Find-MemoServicePort $paths 3013 { param($p) $script:ownedHealth } { throw 'existing verified service must be reused' }
    Assert ($port -eq 3014) 'own service port was not reused'
    $wrong=@{}+$identity; $wrong.instanceId='another-instance'
    Assert (-not (Test-MemoSameIdentity $identity $wrong)) 'identity mismatch accepted'
    $checks.Add('port conflict fallback, persistence, owned service reuse and identity rejection')

    New-Scenario 2; Step 0
    Assert ($script:T.Shown.Count -eq 1 -and $script:T.Calls.Count -eq 1 -and $script:T.Calls[0] -eq 'claim') 'show return must not ack'
    Set-MemoBalloonShown -State $script:T.State -Now $clock.AddSeconds(1) -AttemptId $script:T.State.Current.attemptId; Step 2
    Assert ($script:T.Queue.Count -eq 1 -and $script:T.State.Current.stage -eq 'accepted') 'BalloonTipShown must trigger ack'
    Step 70
    Assert ($script:T.Shown.Count -eq 1) 'a timer must never overwrite a balloon awaiting close/click'
    Set-MemoBalloonClosed -State $script:T.State -AttemptId $script:T.State.Current.attemptId; Step 71
    Assert ($script:T.Shown.Count -eq 2) 'closing the first accepted balloon must allow the next reminder'
    $checks.Add('durable claim, no early ACK, shown-event ACK, close-event serial delivery without fixed overwrite timer')

    New-Scenario; Step 0; Step 13
    Assert ($script:T.Queue.Count -eq 1 -and $null -eq $script:T.State.Current -and $script:T.Calls -contains 'release' -and $script:T.Calls -notcontains 'ack') 'missing shown event must release without consuming'
    $checks.Add('missing OS shown event retains queue and releases lease')

    New-Scenario 2; Step 0
    $oldAttempt=$script:T.State.Current.attemptId
    Step 13
    Assert ($script:T.Cancelled -contains $oldAttempt) 'timed-out attempt must cancel its native icon before retry'
    Set-MemoBalloonShown -State $script:T.State -Now $clock.AddSeconds(14) -AttemptId $oldAttempt
    Assert ($script:T.Calls -notcontains 'ack') 'late shown event after timeout must not acknowledge'
    Step 74
    $newAttempt=$script:T.State.Current.attemptId
    Assert ($newAttempt -cne $oldAttempt) 'retry must use a fresh display attempt ID'
    Set-MemoBalloonShown -State $script:T.State -Now $clock.AddSeconds(75) -AttemptId $oldAttempt
    Set-MemoBalloonClosed -State $script:T.State -AttemptId $oldAttempt
    Step 76
    Assert ($script:T.State.Current.stage -eq 'waitingShown' -and -not $script:T.State.Current.closed -and $script:T.Calls -notcontains 'ack') 'stale shown/closed events claimed the new attempt'
    Set-MemoBalloonShown -State $script:T.State -Now $clock.AddSeconds(77) -AttemptId $newAttempt
    Step 78
    Set-MemoBalloonClosed -State $script:T.State -AttemptId $oldAttempt
    Step 79
    Assert ($script:T.State.Current.stage -eq 'accepted' -and -not $script:T.State.Current.closed -and $script:T.Shown.Count -eq 2) 'stale close released a newer accepted display'
    Set-MemoBalloonClosed -State $script:T.State -AttemptId $newAttempt
    Step 80
    Assert ($script:T.Shown.Count -eq 3) 'only the current attempt close should permit the next display'
    $oldIcon=New-Object Object;$newIcon=New-Object Object
    Assert (-not (Test-MemoNotifyIconSource $newIcon $oldIcon)) 'a disposed icon sender must not match the replacement'
    Assert (Test-MemoNotifyIconSource $newIcon $newIcon) 'current icon sender must be accepted'
    if (-not ('MemoNotifyEventProbe' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
public class MemoNotifyEventProbe {
    public event EventHandler Shown;
    public void Fire() { if (Shown != null) Shown(this, EventArgs.Empty); }
}
'@
    }
    $oldProbe=New-Object MemoNotifyEventProbe;$newProbe=New-Object MemoNotifyEventProbe
    $script:probeCurrent=$newProbe;$script:probeAccepted=0
    $handler={param($eventSource,$eventArgs) if(Test-MemoNotifyIconSource $script:probeCurrent $eventSource){$script:probeAccepted++}}
    $oldProbe.add_Shown($handler);$newProbe.add_Shown($handler)
    $oldProbe.Fire();Assert ($script:probeAccepted -eq 0) 'queued .NET event from an old sender bypassed isolation'
    $newProbe.Fire();Assert ($script:probeAccepted -eq 1) 'current .NET event sender was not routed correctly'
    $checks.Add('late shown after 12s timeout, cross-attempt stale shown/closed, and disposed NotifyIcon sender isolation')

    New-Scenario; $script:T.ShowThrows=$true; Step 0; Step 6
    Assert ($script:T.Queue.Count -eq 1 -and $script:T.Calls -contains 'release' -and $script:T.Calls -notcontains 'ack') 'OS exception lost a reminder'
    $checks.Add('OS display exception releases and retains reminder')

    New-Scenario; Step 0
    $script:T.State=New-MemoNotificationState $script:T.Dir 'data-test' {}; Step 1 $false
    Assert ($script:T.Queue.Count -eq 1 -and $script:T.Calls -contains 'release') 'crash before shown must not consume'
    $checks.Add('crash recovery before OS acceptance')

    New-Scenario; Step 0; Set-MemoBalloonShown -State $script:T.State -Now $clock.AddSeconds(1) -AttemptId $script:T.State.Current.attemptId
    $script:T.State=New-MemoNotificationState $script:T.Dir 'data-test' {}; Step 2 $false
    Assert ($script:T.Queue.Count -eq 0 -and $null -eq $script:T.State.Current) 'observed shown event must survive crash and retry ack'
    $checks.Add('persisted OS acceptance survives crash and resumes ACK')

    New-Scenario; Step 0; Set-MemoBalloonShown -State $script:T.State -Now $clock.AddSeconds(1) -AttemptId $script:T.State.Current.attemptId; Set-MemoBalloonClosed -State $script:T.State -AttemptId $script:T.State.Current.attemptId
    $script:T.AckLost=$true; Step 2 $false; Step 8 $false
    Assert ($script:T.Queue.Count -eq 0 -and $null -eq $script:T.State.Current -and @($script:T.Calls | Where-Object {$_ -eq 'ack'}).Count -eq 2) 'lost ack response must be retried idempotently'
    $checks.Add('idempotent retry after lost ACK response')

    New-Scenario; Step 0; Set-MemoBalloonShown -State $script:T.State -Now $clock.AddSeconds(1) -AttemptId $script:T.State.Current.attemptId
    $script:T.AckExpired=$true; Step 2 $false
    Assert ($script:T.Queue.Count -eq 1 -and $null -eq $script:T.State.Current) 'expired lease must never clear backend queue'
    $checks.Add('expired lease remains on backend for a later claim')

    New-Scenario; Step 0 $false
    Assert ($script:T.Calls.Count -eq 0 -and $script:T.Shown.Count -eq 0) 'quiet mode must not claim or force a display'
    $checks.Add('quiet/busy state leaves reminders on backend')

    New-Scenario
    $script:T.State.Path=Join-Path $script:T.Dir 'unwritable-file'; [void][IO.Directory]::CreateDirectory($script:T.State.Path)
    Step 0
    Assert ($script:T.Shown.Count -eq 0 -and $script:T.Calls -notcontains 'ack') 'failed persistence must prevent display and ack'
    $checks.Add('failed durable write never displays or acknowledges')

    if ($EvidencePath) { Write-MemoJson $EvidencePath @{passed=$true;checks=@($checks);os=(Get-MemoField $PSVersionTable 'OS');version=[string]$PSVersionTable.PSVersion;nativeWindowsNotificationsVerified=$false} }
    foreach ($check in $checks) { Write-Host ('PASS: '+$check) }
    Write-Host 'Native Windows notification appearance and permission UX require Windows validation.'
} finally { Remove-Item -LiteralPath $temporary -Recurse -Force }
