# Compatible with the Windows PowerShell 5.1 shipped with Windows 10/11.
# This file only prepares the journal runtime; it never probes or installs AI CLIs.
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

function Get-MemoPaths {
    param([Parameter(Mandatory = $true)][string]$InstallDir)
    $root = if ($env:MEMO_LAUNCHER_USER_DATA) { [IO.Path]::GetFullPath($env:MEMO_LAUNCHER_USER_DATA) }
        else { Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) '记忆手帐' }
    $paths = @{
        Install = [IO.Path]::GetFullPath($InstallDir)
        Root = $root
        Data = (Join-Path $root 'data')
        Config = (Join-Path $root 'config')
        Control = (Join-Path $root 'control')
        Runtime = (Join-Path $root 'runtime')
    }
    foreach ($key in @('Root', 'Data', 'Config', 'Control', 'Runtime')) {
        [void][IO.Directory]::CreateDirectory($paths[$key])
    }
    return $paths
}

function Get-MemoManifest {
    param([string]$InstallDir, [string]$ManifestPath)
    if (-not $ManifestPath) { $ManifestPath = Join-Path $InstallDir 'install-manifest.json' }
    $manifest = [IO.File]::ReadAllText($ManifestPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
    if ($manifest.schemaVersion -ne 1 -or $manifest.app.name -cne '记忆手帐' -or $manifest.app.version -notmatch '^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$') {
        throw '安装清单无效，请重新下载安装包。'
    }
    if ($manifest.runtime.version -notmatch '^\d+\.\d+\.\d+$') { throw '运行环境版本无效。' }
    return $manifest
}

function Write-MemoJson {
    param([string]$Path, [object]$Value)
    $temporary = $Path + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
    $backup = $temporary + '.previous'
    $replaced = $false
    try {
        [IO.File]::WriteAllText($temporary, ($Value | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temporary, $Path, $backup); $replaced = $true }
        else { [IO.File]::Move($temporary, $Path) }
    } finally {
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
        if ($replaced -and [IO.File]::Exists($backup)) { [IO.File]::Delete($backup) }
    }
}

function ConvertTo-MemoArgument {
    param([AllowEmptyString()][string]$Value)
    # Quote using the Win32 CommandLineToArgvW rules, including trailing slashes.
    $result = New-Object Text.StringBuilder
    [void]$result.Append('"')
    $slashes = 0
    foreach ($character in $Value.ToCharArray()) {
        if ($character -eq '\') { $slashes++; continue }
        if ($character -eq '"') {
            [void]$result.Append(('\' * (2 * $slashes + 1)))
            [void]$result.Append('"')
        } else {
            [void]$result.Append(('\' * $slashes))
            [void]$result.Append($character)
        }
        $slashes = 0
    }
    [void]$result.Append(('\' * (2 * $slashes)))
    [void]$result.Append('"')
    return $result.ToString()
}

function Invoke-MemoProcess {
    param([string]$Executable, [string[]]$Arguments, [string]$WorkingDirectory,
        [int]$TimeoutSeconds = 15, [hashtable]$Environment = @{}, [switch]$PumpEvents)
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $Executable
    $start.Arguments = (@($Arguments | ForEach-Object { ConvertTo-MemoArgument $_ }) -join ' ')
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.StandardErrorEncoding = [Text.Encoding]::UTF8
    if ($WorkingDirectory) { $start.WorkingDirectory = $WorkingDirectory }
    # A globally configured Node preload must not prevent the journal's own runtime.
    [void]$start.EnvironmentVariables.Remove('NODE_OPTIONS')
    foreach ($key in $Environment.Keys) { $start.EnvironmentVariables[$key] = [string]$Environment[$key] }
    $process = New-Object Diagnostics.Process
    $process.StartInfo = $start
    try {
        [void]$process.Start()
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
        while (-not $process.WaitForExit(100)) {
            if ($PumpEvents) { [Windows.Forms.Application]::DoEvents() }
            if ([DateTime]::UtcNow -ge $deadline) {
                try { $process.Kill() } catch { }
                throw '操作超时，请重试。'
            }
        }
        return @{ Code = $process.ExitCode; Out = $stdout.GetAwaiter().GetResult(); Err = $stderr.GetAwaiter().GetResult() }
    } finally { $process.Dispose() }
}

function Test-MemoNode {
    param([string]$Candidate, [object]$Manifest, [switch]$PumpEvents)
    if (-not $Candidate -or -not [IO.File]::Exists($Candidate)) { return $false }
    try {
        $probe = 'try { const s=require("node:sqlite"); const db=new s.DatabaseSync(":memory:"); db.exec("SELECT 1"); db.close(); if(typeof s.backup!=="function")process.exit(2); console.log(JSON.stringify({version:process.versions.node,arch:process.arch})); } catch(e) {process.exit(2)}'
        $outcome = Invoke-MemoProcess -Executable $Candidate -Arguments @('-e', $probe) -TimeoutSeconds 10 -PumpEvents:$PumpEvents
        if ($outcome.Code -ne 0) { return $false }
        $info = $outcome.Out.Trim() | ConvertFrom-Json
        $version = [Version]$info.version
        $minimum = [Version]$Manifest.runtime.minimumVersion
        return ($version -ge $minimum -and $Manifest.runtime.supportedMajors -contains $version.Major)
    } catch { return $false }
}

function Get-MemoNodeCandidates {
    param([hashtable]$Paths)
    $candidates = New-Object 'Collections.Generic.List[string]'
    $cache = Join-Path $Paths.Config 'launcher-runtime.json'
    try {
        if ([IO.File]::Exists($cache)) {
            $cached = [IO.File]::ReadAllText($cache, [Text.Encoding]::UTF8) | ConvertFrom-Json
            if ($cached.path) { $candidates.Add([string]$cached.path) }
        }
    } catch { }
    foreach ($entry in @(Get-Command node.exe -CommandType Application -All -ErrorAction SilentlyContinue)) {
        if ($entry.Path) { $candidates.Add($entry.Path) }
    }
    $directories = New-Object 'Collections.Generic.List[string]'
    foreach ($scope in @('Process', 'User', 'Machine')) {
        $value = [Environment]::GetEnvironmentVariable('Path', $scope)
        if ($value) { foreach ($directory in $value.Split(';')) { if ($directory) { $directories.Add($directory.Trim('"')) } } }
    }
    foreach ($base in @($env:ProgramW6432, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if ($base) { $directories.Add((Join-Path $base 'nodejs')) }
    }
    $directories.Add((Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\nodejs'))
    foreach ($directory in @($env:NVM_SYMLINK, $env:FNM_MULTISHELL_PATH, $env:VOLTA_HOME)) {
        if ($directory) {
            $directories.Add($directory)
            $directories.Add((Join-Path $directory 'bin'))
        }
    }
    foreach ($directory in $directories) { $candidates.Add((Join-Path $directory 'node.exe')) }
    return @($candidates | Select-Object -Unique)
}

function Get-MemoPlatform {
    $architecture = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    switch ($architecture.ToUpperInvariant()) {
        'ARM64' { return 'win32-arm64' }
        'AMD64' { return 'win32-x64' }
        default { throw '记忆手帐需要 64 位 Windows（x64 或 ARM64）。' }
    }
}

function Assert-MemoPayload {
    param([object]$Manifest, [string]$PayloadDir)
    $root = [IO.Path]::GetFullPath($PayloadDir).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    if (-not $Manifest.payload.files -or $Manifest.payload.files.Count -lt 1) { throw '安装包缺少程序文件清单。' }
    foreach ($file in $Manifest.payload.files) {
        if ($file.path -notmatch '^[^\\:]+$' -or $file.path.StartsWith('/') -or $file.path.Split('/') -contains '..' -or $file.sha256 -notmatch '^[a-fA-F0-9]{64}$') {
            throw '安装包包含无效的文件路径。'
        }
        $full = [IO.Path]::GetFullPath((Join-Path $PayloadDir $file.path))
        if (-not $full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or -not [IO.File]::Exists($full)) { throw ('安装包文件缺失：' + $file.path) }
        if ((Get-Item -LiteralPath $full).Length -ne $file.bytes -or (Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash -ne $file.sha256) {
            throw ('安装包文件校验失败：' + $file.path)
        }
    }
}

function Save-MemoNode {
    param([hashtable]$Paths, [string]$Node, [string]$Source)
    Write-MemoJson -Path (Join-Path $Paths.Config 'launcher-runtime.json') -Value @{path = $Node; source = $Source; checkedAt = [DateTime]::UtcNow.ToString('o')}
    return $Node
}

function Resolve-MemoNode {
    param([hashtable]$Paths, [object]$Manifest, [scriptblock]$Progress, [switch]$PumpEvents)
    $mutex = New-Object Threading.Mutex($false, ('Local\MemoJournal.Runtime.' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value))
    $locked = $false
    try {
        try { $locked = $mutex.WaitOne(900000) } catch [Threading.AbandonedMutexException] { $locked = $true }
        if (-not $locked) { throw '另一个安装或启动操作正在准备运行环境，请稍后重试。' }
        if ($Progress) { & $Progress '正在检查已有运行环境…' }
        foreach ($candidate in @(Get-MemoNodeCandidates $Paths)) {
            # Private runtimes are validated against this release below, not trusted from the cache.
            if ($candidate.StartsWith($Paths.Runtime.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { continue }
            if (Test-MemoNode -Candidate $candidate -Manifest $Manifest -PumpEvents:$PumpEvents) {
                return (Save-MemoNode -Paths $Paths -Node ([IO.Path]::GetFullPath($candidate)) -Source 'existing')
            }
        }
        $platform = Get-MemoPlatform
        $property = $Manifest.runtime.platforms.PSObject.Properties[$platform]
        if (-not $property) { throw '安装包缺少适合这台电脑的运行环境信息。' }
        $specification = $property.Value
        if (-not $specification -or $specification.sha256 -notmatch '^[a-fA-F0-9]{64}$') { throw '安装包缺少适合这台电脑的运行环境信息。' }
        $version = [string]$Manifest.runtime.version
        $architecture = $platform.Substring(6)
        $expectedUrl = 'https://nodejs.org/dist/v' + $version + '/win-' + $architecture + '/node.exe'
        if ([string]$specification.url -cne $expectedUrl -or $specification.executable -ne 'node.exe') { throw '运行环境下载地址无效。' }
        $directory = Join-Path $Paths.Runtime ('node-v' + $version + '-' + $platform)
        [void][IO.Directory]::CreateDirectory($directory)
        $node = Join-Path $directory 'node.exe'
        if ([IO.File]::Exists($node) -and (Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -eq $specification.sha256 -and (Test-MemoNode -Candidate $node -Manifest $Manifest -PumpEvents:$PumpEvents)) {
            return (Save-MemoNode -Paths $Paths -Node $node -Source 'private')
        }
        if ($Progress) { & $Progress '未找到兼容环境，正在下载手帐专用运行环境…' }
        $urls = New-Object 'Collections.Generic.List[string]'
        $urls.Add($expectedUrl)
        $allowedFallbacks = @(
            ('https://cdn.npmmirror.com/binaries/node/v' + $version + '/win-' + $architecture + '/node.exe'),
            ('https://registry.npmmirror.com/-/binary/node/v' + $version + '/win-' + $architecture + '/node.exe')
        )
        # Older manifests need no fallbackUrls field. Never accept another version or architecture.
        $fallbackProperty = $specification.PSObject.Properties['fallbackUrls']
        if ($fallbackProperty) {
            foreach ($fallback in @($fallbackProperty.Value)) {
                if ($allowedFallbacks -cnotcontains [string]$fallback) { throw '运行环境备用下载地址无效。' }
                if (-not $urls.Contains([string]$fallback)) { $urls.Add([string]$fallback) }
            }
        }
        $failures = New-Object 'Collections.Generic.List[string]'
        $downloadDeadline = [DateTime]::UtcNow.AddMinutes(15)
        $verifiedDownload = $null
        try {
            for ($sourceIndex = 0; $sourceIndex -lt $urls.Count; $sourceIndex++) {
                if ([DateTime]::UtcNow -ge $downloadDeadline) { break }
                $source = $urls[$sourceIndex]
                $sourceHost = ([Uri]$source).Host
                $temporary = Join-Path $directory ([Guid]::NewGuid().ToString('N') + '.download')
                $request = $null; $response = $null; $inputStream = $null; $outputStream = $null
                try {
                    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
                    $startedAt = [DateTime]::UtcNow
                    $sourceDeadline = if ($sourceIndex -eq 0) { $startedAt.AddSeconds(180) } else { $downloadDeadline }
                    if ($sourceDeadline -gt $downloadDeadline) { $sourceDeadline = $downloadDeadline }
                    $request = [Net.HttpWebRequest]::Create($source)
                    $request.Timeout = 30000; $request.ReadWriteTimeout = 30000
                    $request.AllowAutoRedirect = $true
                    $request.MaximumAutomaticRedirections = 5
                    $response = $request.GetResponse()
                    if ($response.StatusCode -ne [Net.HttpStatusCode]::OK -or $response.ResponseUri.Scheme -cne 'https') {
                        throw '下载源没有返回有效的 HTTPS 文件。'
                    }
                    if ($response.ContentLength -gt 150MB) { throw '下载源返回的文件过大。' }
                    $inputStream = $response.GetResponseStream()
                    $outputStream = [IO.File]::Create($temporary)
                    $buffer = New-Object byte[] 65536
                    $received = 0L
                    $windowStarted = $startedAt; $windowBytes = 0L
                    $lastProgress = [DateTime]::MinValue
                    $readTask = $null
                    while ($true) {
                        $now = [DateTime]::UtcNow
                        if ($now -ge $sourceDeadline) { throw '下载源超过等待时限。' }
                        $elapsed = ($now - $windowStarted).TotalSeconds
                        if ($elapsed -ge 30) {
                            if (($received - $windowBytes) / $elapsed -lt 1024) { throw '下载源连续 30 秒速度低于 1 KB/s。' }
                            $windowStarted = $now; $windowBytes = $received
                        }
                        if ($null -eq $readTask) { $readTask = $inputStream.ReadAsync($buffer, 0, $buffer.Length) }
                        if ($readTask.IsCompleted) {
                            $count = $readTask.GetAwaiter().GetResult()
                            $readTask = $null
                            if ($count -eq 0) { break }
                            $outputStream.Write($buffer, 0, $count); $received += $count
                            if ($received -gt 150MB) { throw '下载源返回的文件过大。' }
                        } else { [Threading.Thread]::Sleep(100) }
                        if ($Progress -and ($now - $lastProgress).TotalSeconds -ge 1) {
                            $sourceLabel = if ($sourceIndex -eq 0) { '官方下载源' } else { '备用下载源' }
                            & $Progress ('正在下载手帐专用运行环境（{0}）：已下载 {1:N1} MB' -f $sourceLabel, ($received / 1MB))
                            $lastProgress = $now
                        }
                        if ($PumpEvents) { [Windows.Forms.Application]::DoEvents() }
                    }
                    $outputStream.Dispose(); $outputStream = $null
                    if ((Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash -ne $specification.sha256) {
                        throw '文件与固定的官方 SHA-256 不符，已拒绝使用。'
                    }
                    $verifiedDownload = $temporary
                    break
                } catch {
                    if ($request) { $request.Abort() }
                    $reason = $_.Exception.Message
                    $failure = $sourceHost + '：' + $reason
                    $failures.Add($failure)
                    try {
                        [IO.File]::AppendAllText((Join-Path $Paths.Control 'runtime-download.log'),
                            ([DateTime]::UtcNow.ToString('o') + ' ' + $failure + [Environment]::NewLine), (New-Object Text.UTF8Encoding($false)))
                    } catch { }
                    if ($Progress) {
                        $next = if ($sourceIndex + 1 -lt $urls.Count) { '正在切换备用下载源…' } else { '请检查网络后重新安装。' }
                        & $Progress ($reason + ' ' + $next)
                    }
                } finally {
                    if ($outputStream) { $outputStream.Dispose() }
                    if ($inputStream) { $inputStream.Dispose() }
                    if ($response) { $response.Close() }
                    if ($temporary -ne $verifiedDownload -and [IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
                }
            }
            if (-not $verifiedDownload) {
                throw ('运行环境下载未完成：' + ($failures -join '；') + '。可检查网络后重试，或先安装兼容的 Node.js。')
            }
            if ([IO.File]::Exists($node)) { [IO.File]::Delete($node) }
            [IO.File]::Move($verifiedDownload, $node)
            if (-not (Test-MemoNode -Candidate $node -Manifest $Manifest -PumpEvents:$PumpEvents)) { throw '下载的运行环境无法启动，请检查系统兼容性。' }
            return (Save-MemoNode -Paths $Paths -Node $node -Source 'private')
        } finally {
            if ($verifiedDownload -and [IO.File]::Exists($verifiedDownload)) { [IO.File]::Delete($verifiedDownload) }
        }
    } finally {
        if ($locked) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}
