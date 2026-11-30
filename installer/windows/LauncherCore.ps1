# Platform-independent launcher logic; dot-source Runtime.ps1 first.
Set-StrictMode -Version 2.0

function Get-MemoField($Object, [string]$Name) {
    if ($null -eq $Object) { return $null }
    if ($Object -is [Collections.IDictionary]) { return $Object[$Name] }
    $property = $Object.PSObject.Properties[$Name]
    if ($property) { return $property.Value }
    return $null
}

function New-MemoLaunchUrl([string]$BaseUrl) {
    return $BaseUrl.TrimEnd('/') + '/?launch=' + [Guid]::NewGuid().ToString('N')
}

function Test-MemoSameIdentity($Expected, $Actual) {
    if (-not $Expected -or -not $Actual) { return $false }
    if (-not (Get-MemoField $Expected 'instanceId') -or -not (Get-MemoField $Expected 'dataId') -or (Get-MemoField $Expected 'pid') -lt 1) { return $false }
    return ((Get-MemoField $Actual 'application') -eq 'memo-journal' -and (Get-MemoField $Actual 'protocol') -eq 1 -and
        (Get-MemoField $Actual 'ready') -eq $true -and (Get-MemoField $Actual 'pid') -eq (Get-MemoField $Expected 'pid') -and
        (Get-MemoField $Actual 'dataId') -ceq (Get-MemoField $Expected 'dataId') -and
        (Get-MemoField $Actual 'instanceId') -ceq (Get-MemoField $Expected 'instanceId'))
}

function Get-MemoSavedPort([hashtable]$Paths, [int]$DefaultPort = 3013) {
    foreach ($file in @('.server-state.json', 'launcher-port.json')) {
        try {
            $record = [IO.File]::ReadAllText((Join-Path $Paths.Control $file), [Text.Encoding]::UTF8) | ConvertFrom-Json
            $port = [int](Get-MemoField $record 'port')
            if ($port -ge 1 -and $port -le 65535) { return $port }
        } catch { }
    }
    return $DefaultPort
}

function Get-MemoDataIdentity([hashtable]$Paths) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($Paths.Data))))).Replace('-', '').ToLowerInvariant() }
    finally { $hash.Dispose() }
}

function Test-MemoOwnedHealth([hashtable]$Paths, [int]$Port, $Health) {
    try {
        $record = [IO.File]::ReadAllText((Join-Path $Paths.Control '.server-state.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
        return ((Get-MemoField $record 'port') -eq $Port -and (Get-MemoField $record 'dataId') -ceq (Get-MemoDataIdentity $Paths) -and
            (Get-MemoField $record 'pid') -eq (Get-MemoField $Health 'pid') -and
            (Get-MemoField $record 'instanceId') -ceq (Get-MemoField $Health 'instanceId') -and
            (Get-MemoField $record 'dataId') -ceq (Get-MemoField $Health 'dataId') -and
            (Get-MemoField $Health 'application') -eq 'memo-journal' -and (Get-MemoField $Health 'protocol') -eq 1 -and
            (Get-MemoField $Health 'ready') -eq $true)
    } catch { return $false }
}

function Find-MemoServicePort([hashtable]$Paths, [int]$PreferredPort = 3013, [scriptblock]$Probe, [scriptblock]$Available) {
    $saved = Get-MemoSavedPort -Paths $Paths -DefaultPort $PreferredPort
    if ($Probe) {
        $health = & $Probe $saved
        if (Test-MemoOwnedHealth -Paths $Paths -Port $saved -Health $health) { return $saved }
    }
    foreach ($port in @($saved) + @(3013..3113)) {
        if ($port -lt 1 -or $port -gt 65535) { continue }
        if (& $Available $port) {
            Write-MemoJson -Path (Join-Path $Paths.Control 'launcher-port.json') -Value @{port=$port;updatedAt=[DateTime]::UtcNow.ToString('o')}
            return $port
        }
    }
    throw '暂时没有可用的本地端口，请稍后重新打开手帐。'
}

function Invoke-MemoNotificationRequest([string]$Url, $Identity, [string]$Route, [hashtable]$Body = @{}) {
    $requestBody = @{} + $Body
    $requestBody.expectedInstanceId = [string](Get-MemoField $Identity 'instanceId')
    $requestBody.expectedDataId = [string](Get-MemoField $Identity 'dataId')
    $bytes = [Text.Encoding]::UTF8.GetBytes(($requestBody | ConvertTo-Json -Depth 8))
    try {
        $response = Invoke-RestMethod -Uri ($Url.TrimEnd('/') + '/api/scheduled/' + $Route) -Method Post -Body $bytes `
            -ContentType 'application/json; charset=utf-8' -Headers @{'X-Memo-Notifications'='launcher'} -TimeoutSec 4 -UseBasicParsing
        if (-not (Test-MemoSameIdentity $Identity (Get-MemoField $response 'identity'))) { throw '提醒服务身份发生变化，未确认交付。' }
        return $response
    } catch {
        $status = 0
        try { $status = [int]$_.Exception.Response.StatusCode } catch { }
        $errorObject = New-Object Exception(('提醒请求失败（' + $Route + '，HTTP ' + $status + '）：' + $_.Exception.Message))
        $errorObject.Data['StatusCode'] = $status
        throw $errorObject
    }
}

function Set-MemoNotificationStatus([hashtable]$State, [string]$Message) {
    if ($State.Status -cne $Message) {
        $State.Status = $Message
        if ($State.Report) { [void](& $State.Report $Message) }
    }
}

function Save-MemoNotification([hashtable]$State) {
    if ($State.Current) { Write-MemoJson -Path $State.Path -Value $State.Current }
    elseif ([IO.File]::Exists($State.Path)) { [IO.File]::Delete($State.Path) }
}

function Test-MemoNotificationEvent([hashtable]$State, [string]$AttemptId) {
    return ($State.Current -and $AttemptId -and (Get-MemoField $State.Current 'attemptId') -ceq $AttemptId -and
        (Get-MemoField $State.Current 'cancelled') -ne $true)
}

function Test-MemoNotifyIconSource($CurrentIcon, $EventSource) {
    return ($null -ne $CurrentIcon -and [Object]::ReferenceEquals($CurrentIcon, $EventSource))
}

function New-MemoNotificationState([string]$ControlDir, [string]$DataId, [scriptblock]$Report) {
    $state = @{Path=(Join-Path $ControlDir 'notification-delivery.json');Current=$null;DataId=$DataId;Report=$Report;
        Status='提醒已就绪；实际显示由 Windows 通知设置控制。';NextPoll=[DateTime]::MinValue;RetryAt=[DateTime]::MinValue;InStep=$false}
    if ([IO.File]::Exists($state.Path)) {
        try {
            $saved = [IO.File]::ReadAllText($state.Path, [Text.Encoding]::UTF8) | ConvertFrom-Json
            $stage = Get-MemoField $saved 'stage'
            if ((Get-MemoField $saved 'schemaVersion') -ne 1 -or $stage -notin @('waitingShown','shown','accepted','releasePending') -or
                -not (Get-MemoField (Get-MemoField $saved 'notification') 'notificationId') -or
                -not (Get-MemoField (Get-MemoField $saved 'notification') 'leaseToken')) { throw '提醒交付记录格式无效。' }
            if ((Get-MemoField $saved 'dataId') -cne $DataId) { throw '先前提醒属于其他数据目录。' }
            $state.Current = @{schemaVersion=1;notification=$saved.notification;dataId=$DataId;stage=$stage;
                requestedAt=(Get-MemoField $saved 'requestedAt');shownAt=(Get-MemoField $saved 'shownAt');closed=$true;
                attemptId=(Get-MemoField $saved 'attemptId');cancelled=(Get-MemoField $saved 'cancelled')}
            # A previous process cannot receive its old balloon events. Retry an observed ack,
            # or release an unconfirmed attempt; never assume ShowBalloonTip returned success.
            if ($stage -eq 'waitingShown') { $state.Current.stage = 'releasePending' }
            Save-MemoNotification $state
        } catch {
            $archive = $state.Path + '.unprocessed-' + [Guid]::NewGuid().ToString('N')
            try { [IO.File]::Move($state.Path, $archive) } catch { }
            Set-MemoNotificationStatus $state ('先前提醒状态未能恢复，原记录已保留：' + $_.Exception.Message)
        }
    }
    return $state
}

function Set-MemoBalloonShown([hashtable]$State, [DateTime]$Now = [DateTime]::UtcNow, [string]$AttemptId) {
    if ((Test-MemoNotificationEvent $State $AttemptId) -and $State.Current.stage -eq 'waitingShown') {
        $State.Current.stage = 'shown'; $State.Current.shownAt = $Now.ToString('o')
        Save-MemoNotification $State
        Set-MemoNotificationStatus $State 'Windows 已确认接收提醒展示；这不代表用户已经看到。'
    }
}

function Set-MemoBalloonClosed([hashtable]$State, [string]$AttemptId) {
    if (Test-MemoNotificationEvent $State $AttemptId) {
        $State.Current.closed = $true
        if ($State.Current.stage -eq 'waitingShown') { $State.Current.stage = 'releasePending' }
        Save-MemoNotification $State
    }
}

function Invoke-MemoNotificationStep([hashtable]$State, [scriptblock]$Request, [scriptblock]$Show,
    [bool]$Allowed = $true, [DateTime]$Now = [DateTime]::UtcNow, [scriptblock]$CancelShow) {
    if ($State.InStep -or $Now -lt $State.RetryAt) { return }
    $State.InStep = $true
    try {
        if ($State.Current) {
            $record = $State.Current
            if ($record.stage -eq 'waitingShown' -and ($Now.ToUniversalTime() - ([DateTimeOffset]$record.requestedAt).UtcDateTime).TotalSeconds -ge 12) {
                $record.stage = 'releasePending'
                $record.cancelled = $true
                if ($CancelShow) { [void](& $CancelShow $record.attemptId) }
                Save-MemoNotification $State
                Set-MemoNotificationStatus $State 'Windows 未确认显示提醒；可能被通知设置或免打扰限制，已保留待重试。'
            }
            if ($record.stage -in @('shown','releasePending')) {
                if ($record.stage -eq 'releasePending') {
                    $record.cancelled = $true
                    if ($CancelShow) { [void](& $CancelShow $record.attemptId) }
                }
                Save-MemoNotification $State
                $route = if ($record.stage -eq 'shown') { 'ack' } else { 'release' }
                try {
                    $reply = & $Request $route @{notificationId=$record.notification.notificationId;leaseToken=$record.notification.leaseToken}
                    if ((Get-MemoField $reply 'ok') -ne $true) { throw '提醒服务未确认请求。' }
                } catch {
                    if ($_.Exception.Data['StatusCode'] -eq 409) {
                        if ($CancelShow) { [void](& $CancelShow $record.attemptId) }
                        $State.Current = $null; Save-MemoNotification $State
                        $State.NextPoll = $Now.AddSeconds(15)
                        Set-MemoNotificationStatus $State '提醒租约已失效；未确认的提醒仍由服务保留，将重新检查。'
                        return
                    }
                    throw
                }
                if ($route -eq 'release') {
                    $State.Current = $null; Save-MemoNotification $State
                    $State.NextPoll = $Now.AddSeconds(60)
                    return
                }
                $record.stage = 'accepted'; Save-MemoNotification $State
            }
            if ($record.stage -eq 'accepted' -and $record.closed) {
                if ($CancelShow) { [void](& $CancelShow $record.attemptId) }
                $State.Current = $null; Save-MemoNotification $State
                $State.NextPoll = $Now
            } else { return }
        }
        if (-not $Allowed -or $Now -lt $State.NextPoll) { return }
        $State.NextPoll = $Now.AddSeconds(5)
        $reply = & $Request 'claim' @{consumer='windows';limit=1}
        $pending = @((Get-MemoField $reply 'pending') | Where-Object { $null -ne $_ })
        if ($pending.Count -eq 0) { return }
        if ($pending.Count -ne 1 -or -not (Get-MemoField $pending[0] 'notificationId') -or
            -not (Get-MemoField $pending[0] 'leaseToken') -or -not (Get-MemoField $pending[0] 'message')) {
            throw '提醒领取响应无效，未确认交付。'
        }
        $State.Current = @{schemaVersion=1;notification=$pending[0];dataId=$State.DataId;stage='waitingShown';
            requestedAt=$Now.ToString('o');shownAt=$null;closed=$false;attemptId=[Guid]::NewGuid().ToString('N');cancelled=$false}
        try {
            Save-MemoNotification $State
            [void](& $Show ([string]$pending[0].message) $State.Current.attemptId)
            if ($State.Current.stage -eq 'waitingShown') { Set-MemoNotificationStatus $State '已请求 Windows 显示提醒，正在等待系统确认。' }
        } catch {
            $State.Current.stage = 'releasePending'
            $State.Current.cancelled = $true
            if ($CancelShow) { try { [void](& $CancelShow $State.Current.attemptId) } catch { } }
            try { Save-MemoNotification $State } catch { }
            throw
        }
    } catch {
        $State.RetryAt = $Now.AddSeconds(5)
        Set-MemoNotificationStatus $State ('提醒暂未交付，已保留重试：' + $_.Exception.Message)
    } finally { $State.InStep = $false }
}
