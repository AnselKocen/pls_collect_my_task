# Run on Windows PowerShell 5.1. All application data and runtime downloads are isolated in TEMP.
param([Parameter(Mandatory = $true)][string]$PayloadDir,
    [Parameter(Mandatory = $true)][string]$ManifestPath, [string]$NodePath)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

foreach ($script in Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1') {
    $tokens = $null; $errors = $null
    [void][Management.Automation.Language.Parser]::ParseFile($script.FullName, [ref]$tokens, [ref]$errors)
    if ($errors.Count -gt 0) { throw ($errors | Out-String) }
}
. (Join-Path $PSScriptRoot 'Runtime.ps1')
. (Join-Path $PSScriptRoot 'LauncherCore.ps1')
& (Join-Path $PSScriptRoot 'logic-selftest.ps1')
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('Memo Journal 安装自测 ' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temporary)
$oldOverride = $env:MEMO_LAUNCHER_USER_DATA
$env:MEMO_LAUNCHER_USER_DATA = Join-Path $temporary '用户记录'
$started = $false; $success = $false
$controller = $null; $node = $null; $environment = $null

function Assert([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}
function Control([string]$Action) {
    $outcome = Invoke-MemoProcess -Executable $node -Arguments @($controller, $Action) -WorkingDirectory $PayloadDir -Environment $environment -TimeoutSeconds 75
    if ($outcome.Code -ne 0) { throw ('服务操作失败：' + $outcome.Err + $outcome.Out) }
}

try {
    $PayloadDir = [IO.Path]::GetFullPath($PayloadDir)
    $paths = Get-MemoPaths -InstallDir $temporary
    $manifest = Get-MemoManifest -InstallDir $temporary -ManifestPath $ManifestPath
    Assert-MemoPayload -Manifest $manifest -PayloadDir $PayloadDir
    Assert ($paths.Data.StartsWith($temporary, [StringComparison]::OrdinalIgnoreCase)) '测试数据未隔离。'
    if ($NodePath) {
        Assert (Test-MemoNode -Candidate $NodePath -Manifest $manifest) '指定的 Node 不兼容。'
        $node = [IO.Path]::GetFullPath($NodePath)
    } else {
        $node = Resolve-MemoNode -Paths $paths -Manifest $manifest -Progress { param($message) Write-Host $message }
    }
    Assert (-not (Test-MemoNode -Candidate (Join-Path $temporary 'missing-node.exe') -Manifest $manifest)) '未拒绝缺失运行环境。'
    $tooNew = $manifest | ConvertTo-Json -Depth 12 | ConvertFrom-Json
    $tooNew.runtime.minimumVersion = '999.0.0'
    Assert (-not (Test-MemoNode -Candidate $node -Manifest $tooNew)) '未拒绝不兼容运行环境。'

    $arguments = @('', '带空格的 path', 'a"b', 'C:\中文\末尾\', 'literal & | % ^ ! $ ( )')
    $quoted = Invoke-MemoProcess -Executable $node -Arguments (@('-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '--') + $arguments)
    Assert ($quoted.Code -eq 0) '参数引用测试进程失败。'
    $received = @($quoted.Out | ConvertFrom-Json)
    Assert ($received.Count -eq $arguments.Count) '参数引用丢失参数。'
    for ($i = 0; $i -lt $arguments.Count; $i++) { Assert ($received[$i] -ceq $arguments[$i]) ('参数引用损坏：' + $i) }

    $cache = Join-Path $paths.Config 'test.json'
    Write-MemoJson -Path $cache -Value @{message = '中文路径与记录'}
    Write-MemoJson -Path $cache -Value @{message = '原子更新保留中文'}
    Assert (([IO.File]::ReadAllText($cache, [Text.Encoding]::UTF8) | ConvertFrom-Json).message -ceq '原子更新保留中文') '配置文件写入失败。'
    $bad = $manifest | ConvertTo-Json -Depth 12 | ConvertFrom-Json
    $bad.payload.files[0].path = '../outside'
    $rejected = $false
    try { Assert-MemoPayload -Manifest $bad -PayloadDir $PayloadDir } catch { $rejected = $true }
    Assert $rejected '未拒绝安装包路径越界。'

    $listener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0)
    $listener.Start(); $port = $listener.LocalEndpoint.Port; $listener.Stop()
    $url = 'http://localhost:' + $port
    $controller = Join-Path $PayloadDir 'service-control.js'
    $missingCli = Join-Path $temporary 'missing-ai.exe'
    $environment = @{
        MEMO_DATA_DIR = $paths.Data; MEMO_CONFIG_DIR = $paths.Config; MEMO_CONTROL_DIR = $paths.Control
        MEMO_BROWSER_LAUNCHER = '1'; MEMO_NO_OPEN = '1'; PORT = [string]$port
        CLAUDE_CLI = $missingCli; CODEX_CLI = $missingCli; CODEBUDDY_CLI = $missingCli
    }
    Control 'start'; $started = $true
    $health = Invoke-RestMethod -Uri ($url + '/api/health') -TimeoutSec 3 -UseBasicParsing
    Assert ($health.ready -and $health.application -eq 'memo-journal') '服务未准备好。'
    Control 'start'
    $again = Invoke-RestMethod -Uri ($url + '/api/health') -TimeoutSec 3 -UseBasicParsing
    Assert ($again.pid -eq $health.pid) '重复启动创建了第二个服务。'
    $body = [Text.Encoding]::UTF8.GetBytes((@{content = 'Windows 安装自测：没有 AI 也能保存'; tags = @('隔离自测')} | ConvertTo-Json))
    $memo = Invoke-RestMethod -Uri ($url + '/api/memos') -Method Post -ContentType 'application/json; charset=utf-8' -Body $body -UseBasicParsing
    Assert ([bool]$memo.id) '无 AI 基础记录失败。'
    $testNotification = Invoke-MemoNotificationRequest $url $health 'test' @{}
    $browser = Invoke-RestMethod -Uri ($url + '/api/scheduled/pending') -UseBasicParsing
    Assert (@($browser.pending).Count -eq 0) '浏览器抢走了启动器通知。'
    $native = Invoke-RestMethod -Uri ($url + '/api/scheduled/pending') -Headers @{ 'X-Memo-Notifications' = 'launcher' } -UseBasicParsing
    Assert (@($native.pending).Count -eq 0) '旧版 GET 接口仍在消费安装版提醒。'
    $claim = Invoke-MemoNotificationRequest $url $health 'claim' @{consumer='windows';limit=1}
    Assert (@($claim.pending).Count -eq 1) '启动器未能领取提醒。'
    $notification=$claim.pending[0]
    Assert ($notification.notificationId -ceq $testNotification.notificationId) '领取了错误的测试提醒。'
    [void](Invoke-MemoNotificationRequest $url $health 'release' @{notificationId=$notification.notificationId;leaseToken=$notification.leaseToken})
    $claim = Invoke-MemoNotificationRequest $url $health 'claim' @{consumer='windows';limit=1}
    $notification=$claim.pending[0]
    $rejected=$false
    try { [void](Invoke-MemoNotificationRequest $url $health 'ack' @{notificationId=$notification.notificationId;leaseToken='invalid-token'}) }
    catch { $rejected=$_.Exception.Data['StatusCode'] -eq 409 }
    Assert $rejected '错误的提醒租约未被拒绝。'
    [void](Invoke-MemoNotificationRequest $url $health 'ack' @{notificationId=$notification.notificationId;leaseToken=$notification.leaseToken})
    [void](Invoke-MemoNotificationRequest $url $health 'ack' @{notificationId=$notification.notificationId;leaseToken=$notification.leaseToken})
    $empty = Invoke-MemoNotificationRequest $url $health 'claim' @{consumer='windows';limit=1}
    Assert (@($empty.pending).Count -eq 0) '确认后仍然重复领取提醒。'
    [void](Invoke-MemoNotificationRequest $url $health 'test' @{})
    $crashClaim=Invoke-MemoNotificationRequest $url $health 'claim' @{consumer='windows';limit=1}
    $crashNotification=$crashClaim.pending[0]
    Control 'stop'; $started = $false
    Assert ([IO.File]::Exists((Join-Path $paths.Data 'memo.sqlite'))) '退出服务丢失数据库。'
    Control 'start'; $started = $true
    $restartedHealth=Invoke-RestMethod -Uri ($url + '/api/health') -UseBasicParsing
    $identityRejected=$false
    try { [void](Invoke-MemoNotificationRequest $url $health 'ack' @{notificationId=$crashNotification.notificationId;leaseToken=$crashNotification.leaseToken}) }
    catch { $identityRejected=$_.Exception.Data['StatusCode'] -eq 409 }
    Assert $identityRejected '服务重启后旧实例身份未被拒绝。'
    [void](Invoke-MemoNotificationRequest $url $restartedHealth 'ack' @{notificationId=$crashNotification.notificationId;leaseToken=$crashNotification.leaseToken})
    $memos = @(Invoke-RestMethod -Uri ($url + '/api/memos') -UseBasicParsing)
    Assert (@($memos | Where-Object { $_.id -eq $memo.id }).Count -eq 1) '重新启动后记录丢失。'
    Control 'stop'; $started = $false
    $success = $true
    Write-Host 'PASS: PowerShell AST, runtime reuse/compatibility, Unicode argument quoting, payload validation, isolated no-AI recording, duplicate start, notifications, stop/restart persistence.'
} finally {
    if ($started -and $node -and $controller) { try { Control 'stop' } catch { Write-Warning '测试服务未正常停止，请检查临时目录。' } }
    $env:MEMO_LAUNCHER_USER_DATA = $oldOverride
    if ($success) { Remove-Item -LiteralPath $temporary -Recurse -Force }
    else { Write-Host ('自测证据保留在：' + $temporary) }
}
