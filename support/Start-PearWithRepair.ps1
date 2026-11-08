param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Desktop', 'Search')]
    [string]$EntryPoint,
    [switch]$Updated
)

$ErrorActionPreference = 'Stop'
$exe = Join-Path $env:LOCALAPPDATA 'Programs\youtube-music\YouTube Music.exe'
$statusPath = Join-Path $PSScriptRoot ('pear-launch-' + $EntryPoint.ToLowerInvariant() + '.json')
$status = [ordered]@{
    entryPoint = $EntryPoint
    checkedUtc = [DateTime]::UtcNow.ToString('o')
    version = $null
    gapless = 'unchecked'
    repaired = $false
    restarted = $false
    launched = $false
    reason = $null
    notice = 'none'
}
$noticePath = Join-Path $PSScriptRoot 'Show-PearGaplessNotice.ps1'
$noticeMarker = $null
$compatibilityFailure = $false

function New-PearGaplessNoticeMarker {
    param([string]$Version, [string]$Executable, [string]$GaplessState)

    if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$' -or $Version.Length -gt 64) {
        $Version = 'unknown-version'
    }
    $fingerprint = $null
    $manifestPath = Join-Path $PSScriptRoot 'ytm-extension.json'
    if ($GaplessState -eq 'skipped' -and (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        try {
            $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
            if ($manifest.appVersion -eq $Version -and $manifest.gapless.state -eq 'skipped' -and
                $manifest.originalSha256 -match '^[0-9a-f]{64}$') {
                $fingerprint = $manifest.originalSha256.ToLowerInvariant()
            }
        } catch {}
    }
    if (-not $fingerprint -and $GaplessState -eq 'unchecked') {
        $archive = Join-Path (Split-Path -Parent $Executable) 'resources\app.asar'
        try { $fingerprint = (Get-FileHash -LiteralPath $archive).Hash.ToLowerInvariant() } catch {}
    }
    $folder = Join-Path $PSScriptRoot 'pear-gapless-notices'
    $null = [IO.Directory]::CreateDirectory($folder)
    $name = if ($fingerprint) { "$Version-$fingerprint" } else { $Version }
    $marker = Join-Path $folder "$name.seen"
    if (Test-Path -LiteralPath $marker -PathType Leaf) { return }
    $file = [IO.File]::Open($marker, [IO.FileMode]::CreateNew)
    $file.Dispose()
    return $marker
}

$guard = [Threading.Mutex]::new($false, 'Local\MR4ModeSetup')
$locked = $false
try {
    try { $locked = $guard.WaitOne(15000) }
    catch [Threading.AbandonedMutexException] { $locked = $true }

    if ($locked) {
        try {
            . (Join-Path $PSScriptRoot 'Ensure-YtmExtension.ps1')
            $result = Repair-MR4YtmExtension -Support $PSScriptRoot
            $exe = $result.Executable
            $status.version = $result.AppVersion
            $status.gapless = $result.Gapless.state
            $status.reason = $result.Gapless.reason
            $status.repaired = [bool]$result.Repaired
            $status.restarted = [bool]$result.Restarted
        } catch {
            $status.reason = $_.Exception.Message
            $compatibilityFailure = $status.reason -match 'Unsupported ASAR header|Unsupported packed app layout|changed its audio hook|app preload structure changed|enables ASAR integrity validation'
            if ($compatibilityFailure) {
                try {
                    $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe).FileVersion
                    if ($version -match '^\d+\.\d+\.\d+') { $status.version = $Matches[0] }
                } catch {}
            }
        }
    } else {
        $status.reason = 'Another audio repair check held the launch lock.'
    }

    if (-not $status.restarted) {
        $options = @{FilePath=$exe; WorkingDirectory=(Split-Path -Parent $exe)}
        if ($Updated) { $options.ArgumentList = '--updated' }
        Start-Process @options
    }
    $status.launched = $true
    if ($locked -and ($status.gapless -eq 'skipped' -or $compatibilityFailure) -and
        (Test-Path -LiteralPath $noticePath -PathType Leaf)) {
        try {
            $noticeMarker = New-PearGaplessNoticeMarker -Version $status.version -Executable $exe -GaplessState $status.gapless
            $status.notice = if ($noticeMarker) { 'queued' } else { 'already-shown' }
        } catch {
            $status.notice = 'unavailable'
        }
    }
} catch {
    $status.reason = $_.Exception.Message
} finally {
    if ($locked) { $guard.ReleaseMutex() }
    $guard.Dispose()
    try {
        [IO.File]::WriteAllText($statusPath, ($status | ConvertTo-Json -Compress), [Text.Encoding]::UTF8)
    } catch {}
}
if ($noticeMarker) {
    try {
        & $noticePath -Version $status.version
    } catch {
        # Let the next launch retry if the Windows dialog could not be shown.
        try { [IO.File]::Delete($noticeMarker) } catch {}
    }
}
