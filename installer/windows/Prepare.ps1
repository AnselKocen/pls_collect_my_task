param([Parameter(Mandatory = $true)][string]$InstallDir, [string]$ManifestPath, [string]$PayloadDir)
$ErrorActionPreference = 'Stop'
try {
    . (Join-Path $PSScriptRoot 'Runtime.ps1')
    $paths = Get-MemoPaths -InstallDir $InstallDir
    $manifest = Get-MemoManifest -InstallDir $InstallDir -ManifestPath $ManifestPath
    if (-not $PayloadDir) { $PayloadDir = Join-Path $InstallDir 'app' }
    Write-Output '正在校验程序文件…'
    Assert-MemoPayload -Manifest $manifest -PayloadDir $PayloadDir
    $node = Resolve-MemoNode -Paths $paths -Manifest $manifest -Progress { param($message) Write-Host $message }
    Write-Output '运行环境已准备好。AI 助手可在打开手帐后配置。'
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
