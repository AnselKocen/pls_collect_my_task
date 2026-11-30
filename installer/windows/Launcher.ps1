param([Parameter(Mandatory = $true)][string]$InstallDir, [ValidateSet('Start', 'Stop')][string]$Action = 'Start',
    [string]$ManifestPath, [string]$PayloadDir)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
. (Join-Path $PSScriptRoot 'Runtime.ps1')
. (Join-Path $PSScriptRoot 'LauncherCore.ps1')
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class MemoNotificationPolicy {
    [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
}
'@

$paths = Get-MemoPaths -InstallDir $InstallDir
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$mutex = New-Object Threading.Mutex($false, ('Local\MemoJournal.Launcher.' + $sid))
$ownsMutex = $false
$openEvent = $null; $stopEvent = $null
$script:L = @{Paths=$paths;Node=$null;Identity=$null;Stopping=$false;Timer=$null;Tray=$null;Splash=$null;
    Context=$null;Notification=$null;NotificationMenu=$null;Ticking=$false;Opening=$false;TestRequested=$false;Icon=$null;Menu=$null;TrayAttempt='';
    Port=(Get-MemoSavedPort $paths);Url='';LastHealth=[DateTime]::MinValue}
$script:L.Payload = if ($PayloadDir) { [IO.Path]::GetFullPath($PayloadDir) } else { Join-Path $paths.Install 'app' }
$preferredPort = if ($env:MEMO_LAUNCHER_PORT) { [int]$env:MEMO_LAUNCHER_PORT } else { 3013 }
if ($preferredPort -lt 1 -or $preferredPort -gt 65535) { throw '启动端口无效。' }

function Write-LauncherLog([string]$Message) {
    try {
        $file = Join-Path $script:L.Paths.Control 'launcher.log'
        if ([IO.File]::Exists($file) -and (Get-Item -LiteralPath $file).Length -gt 1MB) {
            Move-Item -LiteralPath $file -Destination ($file + '.previous') -Force
        }
        [IO.File]::AppendAllText($file, ([DateTime]::UtcNow.ToString('o') + ' ' + $Message + [Environment]::NewLine), (New-Object Text.UTF8Encoding($false)))
    } catch { }
}

function Show-LauncherError([string]$Message, [string]$Title = '记忆手帐') {
    Write-LauncherLog $Message
    if ($env:MEMO_LAUNCHER_NO_UI -eq '1') { [Console]::Error.WriteLine($Message) }
    else { [void][Windows.Forms.MessageBox]::Show($Message, $Title, 'OK', 'Error') }
}

function Set-NotificationStatus([string]$Message) {
    Write-LauncherLog $Message
    if ($script:L.NotificationMenu) { $script:L.NotificationMenu.Text = '提醒状态：' + $Message }
    try { Write-MemoJson -Path (Join-Path $script:L.Paths.Control 'notification-status.json') -Value @{message=$Message;updatedAt=[DateTime]::UtcNow.ToString('o')} } catch { }
}

function Get-LauncherEnvironment {
    return @{
        MEMO_DATA_DIR = $script:L.Paths.Data; MEMO_CONFIG_DIR = $script:L.Paths.Config; MEMO_CONTROL_DIR = $script:L.Paths.Control
        MEMO_BROWSER_LAUNCHER = '1'; MEMO_NO_OPEN = '1'; PORT = [string]$script:L.Port
        PATH = ([IO.Path]::GetDirectoryName($script:L.Node) + ';' + $env:PATH)
    }
}

function Invoke-Controller([string]$Command) {
    $outcome = Invoke-MemoProcess -Executable $script:L.Node -Arguments @((Join-Path $script:L.Payload 'service-control.js'), $Command) `
        -WorkingDirectory $script:L.Payload -Environment (Get-LauncherEnvironment) -TimeoutSeconds 75 -PumpEvents
    if ($outcome.Code -ne 0) {
        $detail = $outcome.Err.Trim()
        if (-not $detail) { $detail = $outcome.Out.Trim() }
        throw ('本地服务操作失败：' + $detail)
    }
}

function Read-Health([int]$Port) {
    try { return (Invoke-RestMethod -Uri ('http://127.0.0.1:' + $Port + '/api/health') -TimeoutSec 1 -UseBasicParsing) }
    catch { return $null }
}

function Test-PortAvailable([int]$Port) {
    $listener = $null
    try {
        $listener = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $Port)
        $listener.Start(); return $true
    } catch { return $false }
    finally { if ($listener) { $listener.Stop() } }
}

function Start-Journal {
    for ($attempt = 0; $attempt -lt 3; $attempt++) {
        $script:L.Port = Find-MemoServicePort -Paths $script:L.Paths -PreferredPort $preferredPort -Probe { param($p) Read-Health $p } -Available { param($p) Test-PortAvailable $p }
        $script:L.Url = 'http://localhost:' + $script:L.Port
        try { Invoke-Controller 'start'; break }
        catch { if ($attempt -ge 2 -or $_.Exception.Message -notmatch '端口|EADDRINUSE|占用') { throw } }
    }
    $script:L.Identity = Read-Health $script:L.Port
    if (-not (Test-MemoOwnedHealth -Paths $script:L.Paths -Port $script:L.Port -Health $script:L.Identity)) { throw '本地服务身份未能核验，请重新打开手帐。' }
}

function Test-LauncherIdentity {
    return (Test-MemoSameIdentity $script:L.Identity (Read-Health $script:L.Port))
}

function Open-Journal {
    if ($script:L.Opening) { return }
    $script:L.Opening = $true
    try {
        if (-not (Test-LauncherIdentity)) { Start-Journal }
        $launchUrl = New-MemoLaunchUrl $script:L.Url
        Write-MemoJson -Path (Join-Path $script:L.Paths.Control 'last-launch-url.json') -Value @{url=$launchUrl;openedAt=[DateTime]::UtcNow.ToString('o')}
        if ($env:MEMO_LAUNCHER_NO_BROWSER -ne '1') { Start-Process $launchUrl }
    } catch { Show-LauncherError $_.Exception.Message '无法打开记忆手帐' }
    finally { $script:L.Opening = $false }
}

function Request-Notification([string]$Route, [hashtable]$Body) {
    return (Invoke-MemoNotificationRequest -Url $script:L.Url -Identity $script:L.Identity -Route $Route -Body $Body)
}

function New-JournalTray([string]$AttemptId = '') {
    # NotifyIcon events carry no notification ID. A fresh native window/icon per
    # attempt isolates delayed shell messages; sender + attempt guards also reject
    # delegates already queued by the disposed icon.
    $old = $script:L.Tray
    $script:L.Tray = $null; $script:L.TrayAttempt = ''
    if ($old) {
        $oldIcon = $old.Icon
        $old.Visible = $false; $old.Dispose()
        if ($oldIcon) { $oldIcon.Dispose() }
    }
    $tray = New-Object Windows.Forms.NotifyIcon
    $tray.Icon = [Drawing.Icon]$script:L.Icon.Clone()
    $tray.Text = '记忆手帐 · 后台运行中'
    $tray.ContextMenuStrip = $script:L.Menu
    $script:L.Tray = $tray; $script:L.TrayAttempt = $AttemptId
    $tray.Add_DoubleClick({ param($eventSource,$eventArgs)
        if (Test-MemoNotifyIconSource $script:L.Tray $eventSource) { Open-Journal }
    })
    $tray.Add_BalloonTipShown({ param($eventSource,$eventArgs)
        if (-not (Test-MemoNotifyIconSource $script:L.Tray $eventSource)) { return }
        try { Set-MemoBalloonShown -State $script:L.Notification -AttemptId $script:L.TrayAttempt }
        catch { Write-LauncherLog ('提醒接收状态未能保存：' + $_.Exception.Message) }
    })
    $tray.Add_BalloonTipClosed({ param($eventSource,$eventArgs)
        if (-not (Test-MemoNotifyIconSource $script:L.Tray $eventSource)) { return }
        try { Set-MemoBalloonClosed -State $script:L.Notification -AttemptId $script:L.TrayAttempt }
        catch { Write-LauncherLog ('提醒关闭状态未能保存：' + $_.Exception.Message) }
    })
    $tray.Add_BalloonTipClicked({ param($eventSource,$eventArgs)
        if (-not (Test-MemoNotifyIconSource $script:L.Tray $eventSource)) { return }
        if (-not (Test-MemoNotificationEvent $script:L.Notification $script:L.TrayAttempt)) { return }
        try { Set-MemoBalloonClosed -State $script:L.Notification -AttemptId $script:L.TrayAttempt }
        catch { Write-LauncherLog ('提醒点击状态未能保存：' + $_.Exception.Message) }
        Open-Journal
    })
    $tray.Visible = $true
}

function Cancel-MemoBalloon([string]$AttemptId) {
    if ($AttemptId -and $script:L.TrayAttempt -ceq $AttemptId) { New-JournalTray }
}

function Show-MemoBalloon([string]$Message, [string]$AttemptId) {
    New-JournalTray $AttemptId
    $script:L.Tray.ShowBalloonTip(30000, '记忆手帐', $Message, [Windows.Forms.ToolTipIcon]::Info)
}

function Test-NotificationAllowed {
    $state = 0
    try {
        $result = [MemoNotificationPolicy]::SHQueryUserNotificationState([ref]$state)
        # Respect the shell's quiet/busy/fullscreen/presentation state. This API cannot
        # establish all per-app notification permissions; Windows remains the authority.
        if ($result -eq 0 -and $state -in @(1,2,3,4,6)) { return $false }
    } catch { }
    return $true
}

function Stop-Journal {
    $script:L.Port = Get-MemoSavedPort -Paths $script:L.Paths -DefaultPort $script:L.Port
    $health = Read-Health $script:L.Port
    if (Test-MemoOwnedHealth -Paths $script:L.Paths -Port $script:L.Port -Health $health) { Invoke-Controller 'stop' }
    # An unrelated process that reused an old port is deliberately left alone.
}

function Invoke-LauncherTick {
    if ($script:L.Ticking) { return }
    $script:L.Ticking = $true
    try {
        if ($script:L.Stopping -or $stopEvent.WaitOne(0)) {
            $script:L.Timer.Stop()
            try {
                if ($script:L.Notification -and $script:L.Notification.Current) {
                    Set-MemoBalloonClosed -State $script:L.Notification -AttemptId $script:L.Notification.Current.attemptId
                    Invoke-MemoNotificationStep -State $script:L.Notification -Request { param($route,$body) Request-Notification $route $body } -Show { } -Allowed $false -CancelShow { param($attempt) Cancel-MemoBalloon $attempt }
                }
                Stop-Journal
                $script:L.Context.ExitThread()
            } catch {
                Show-LauncherError $_.Exception.Message '服务尚未退出'
                $script:L.Stopping = $false; $script:L.Timer.Start()
            }
            return
        }
        if ($openEvent.WaitOne(0)) { Open-Journal }
        if (-not (Test-LauncherIdentity)) {
            $script:L.Tray.Text = '记忆手帐 · 服务已停止，点击图标重开'
            return
        }
        $script:L.Tray.Text = '记忆手帐 · 后台运行中'
        if ($script:L.TestRequested) {
            $script:L.TestRequested = $false
            try {
                [void](Request-Notification 'test' @{})
                $script:L.Notification.NextPoll = [DateTime]::MinValue
                Set-MemoNotificationStatus $script:L.Notification '测试提醒已加入队列，将按正常系统提醒流程交付。'
            } catch { Set-MemoNotificationStatus $script:L.Notification ('测试提醒未能加入队列：' + $_.Exception.Message) }
        }
        $allowed = Test-NotificationAllowed
        if (-not $allowed -and -not $script:L.Notification.Current) {
            Set-MemoNotificationStatus $script:L.Notification 'Windows 当前正在限制通知；提醒保留在队列，稍后再检查。'
        }
        Invoke-MemoNotificationStep -State $script:L.Notification -Request { param($route,$body) Request-Notification $route $body } `
            -Show { param($message,$attempt) Show-MemoBalloon $message $attempt } -Allowed $allowed -CancelShow { param($attempt) Cancel-MemoBalloon $attempt }
    } catch { Write-LauncherLog ('后台检查未完成：' + $_.Exception.Message) }
    finally { $script:L.Ticking = $false }
}

try {
    $openEvent = New-Object Threading.EventWaitHandle($false, [Threading.EventResetMode]::AutoReset, ('Local\MemoJournal.Open.' + $sid))
    $stopEvent = New-Object Threading.EventWaitHandle($false, [Threading.EventResetMode]::AutoReset, ('Local\MemoJournal.Stop.' + $sid))
    try { $ownsMutex = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) {
        if ($Action -eq 'Stop') { [void]$stopEvent.Set() } else { [void]$openEvent.Set() }
        if ($Action -eq 'Stop') {
            try { $ownsMutex = $mutex.WaitOne(90000) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
            if (-not $ownsMutex) { throw '记忆手帐仍在退出，请稍后重试安装。' }
        }
        exit 0
    }
    $manifest = Get-MemoManifest -InstallDir $paths.Install -ManifestPath $ManifestPath
    if ($Action -eq 'Start') {
        $script:L.Splash = New-Object Windows.Forms.Form
        $script:L.Splash.Text = '记忆手帐'; $script:L.Splash.ClientSize = New-Object Drawing.Size(390, 110)
        $script:L.Splash.StartPosition = 'CenterScreen'; $script:L.Splash.FormBorderStyle = 'FixedDialog'
        $script:L.Splash.MaximizeBox = $false; $script:L.Splash.MinimizeBox = $false; $script:L.Splash.ControlBox = $false
        $label = New-Object Windows.Forms.Label
        $label.Text = '正在启动手帐…'; $label.Location = New-Object Drawing.Point(18, 18); $label.Size = New-Object Drawing.Size(355, 28)
        $progress = New-Object Windows.Forms.ProgressBar
        $progress.Style = 'Marquee'; $progress.Location = New-Object Drawing.Point(18, 60); $progress.Size = New-Object Drawing.Size(352, 18)
        $script:L.Splash.Controls.AddRange(@($label, $progress)); $script:L.Splash.Show(); [Windows.Forms.Application]::DoEvents()
        $script:L.Node = Resolve-MemoNode -Paths $paths -Manifest $manifest -PumpEvents -Progress { param($message) $label.Text = $message; [Windows.Forms.Application]::DoEvents() }
    } else {
        $script:L.Node = Resolve-MemoNode -Paths $paths -Manifest $manifest
        Stop-Journal
        exit 0
    }
    $label.Text = '正在打开本地手帐…'; [Windows.Forms.Application]::DoEvents()
    Start-Journal
    $script:L.Splash.Close(); $script:L.Splash.Dispose(); $script:L.Splash = $null

    $iconFile = Join-Path $PSScriptRoot 'journal.ico'
    if ([IO.File]::Exists($iconFile)) { $script:L.Icon = New-Object Drawing.Icon($iconFile) }
    else { $script:L.Icon = [Drawing.SystemIcons]::Application.Clone() }
    $menu = New-Object Windows.Forms.ContextMenuStrip
    $openItem = $menu.Items.Add('打开记忆手帐'); $openItem.Add_Click({ Open-Journal })
    $folderItem = $menu.Items.Add('打开数据文件夹')
    $folderItem.Add_Click({ Start-Process explorer.exe -ArgumentList (ConvertTo-MemoArgument $script:L.Paths.Data) })
    [void]$menu.Items.Add((New-Object Windows.Forms.ToolStripSeparator))
    $testItem = $menu.Items.Add('发送测试通知'); $testItem.Add_Click({ $script:L.TestRequested = $true })
    $script:L.NotificationMenu = $menu.Items.Add('提醒状态：尚未确认 Windows 通知权限')
    $script:L.NotificationMenu.Add_Click({
        $message = $script:L.Notification.Status + "`n`n系统接受展示不代表用户已经看到。请在 Windows 设置 → 系统 → 通知检查应用通知和免打扰设置。"
        [void][Windows.Forms.MessageBox]::Show($message, '系统提醒状态', 'OK', 'Information')
    })
    $settingsItem = $menu.Items.Add('打开 Windows 通知设置'); $settingsItem.Add_Click({ Start-Process 'ms-settings:notifications' })
    [void]$menu.Items.Add((New-Object Windows.Forms.ToolStripSeparator))
    $quitItem = $menu.Items.Add('退出服务'); $quitItem.Add_Click({ $script:L.Stopping = $true })
    $script:L.Menu = $menu
    $script:L.Notification = New-MemoNotificationState -ControlDir $paths.Control -DataId $script:L.Identity.dataId -Report { param($message) Set-NotificationStatus $message }
    New-JournalTray
    $script:L.Context = New-Object Windows.Forms.ApplicationContext
    $script:L.Timer = New-Object Windows.Forms.Timer
    $script:L.Timer.Interval = 1000
    $script:L.Timer.Add_Tick({ Invoke-LauncherTick })
    $script:L.Timer.Start()
    Open-Journal
    [Windows.Forms.Application]::Run($script:L.Context)
    exit 0
} catch {
    Show-LauncherError ($_.Exception.Message + "`n`n你的记录保留在：" + $paths.Data) '记忆手帐启动失败'
    exit 1
} finally {
    if ($script:L.Timer) { $script:L.Timer.Stop(); $script:L.Timer.Dispose() }
    if ($script:L.Tray) { $ownedIcon=$script:L.Tray.Icon; $script:L.Tray.Visible = $false; $script:L.Tray.Dispose(); if ($ownedIcon) { $ownedIcon.Dispose() } }
    if ($script:L.Icon) { $script:L.Icon.Dispose() }
    if ($script:L.Menu) { $script:L.Menu.Dispose() }
    if ($script:L.Splash) { $script:L.Splash.Close(); $script:L.Splash.Dispose() }
    if ($script:L.Context) { $script:L.Context.Dispose() }
    if ($openEvent) { $openEvent.Dispose() }
    if ($stopEvent) { $stopEvent.Dispose() }
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
