function Invoke-MR4YtmTool {
    param([string]$Support, [string[]]$ToolArguments)
    $python = $env:PEAR_PATCH_PYTHON
    if (-not $python) {
        $python = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python310\python.exe'
        if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
            $python = (Get-Command python.exe -CommandType Application -ErrorAction SilentlyContinue |
                Select-Object -First 1).Source
        }
    }
    $tool = Join-Path $Support 'repair-ytm-extension.py'
    if (-not $python -or -not (Test-Path -LiteralPath $python) -or -not (Test-Path -LiteralPath $tool)) {
        throw 'The local YouTube Music repair runtime or script is missing.'
    }
    $errorFile = Join-Path $Support 'repair-last-error.txt'
    $savedPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $output = & $python $tool @ToolArguments 2>$errorFile
        $toolExit = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $savedPreference
    }
    if ($toolExit -ne 0) {
        $details = if (Test-Path -LiteralPath $errorFile) { Get-Content -LiteralPath $errorFile -Raw } else { '' }
        throw ('YouTube Music automatic repair stopped: ' + $details.Trim())
    }
    return ($output | Out-String | ConvertFrom-Json)
}

function Get-MR4YtmProcesses {
    param([string]$Executable)
    return @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
        $_.ProcessName -in @('YouTube Music', 'Pear Desktop') -and $_.Path -eq $Executable
    })
}

function Repair-MR4YtmExtension {
    param([string]$Support)
    $manifestPath = Join-Path $Support 'ytm-extension.json'
    $appDir = Join-Path $env:LOCALAPPDATA 'Programs\youtube-music'
    $archive = Join-Path $appDir 'resources\app.asar'
    $executable = Join-Path $appDir 'YouTube Music.exe'
    if (Test-Path -LiteralPath $manifestPath) {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        $archive = $manifest.archive
        if ($manifest.executable) { $executable = $manifest.executable }
    }
    if (-not (Test-Path -LiteralPath $archive) -or -not (Test-Path -LiteralPath $executable)) {
        throw 'The app install location changed. Locate YouTube Music / Pear Desktop before repairing it.'
    }
    $plan = Invoke-MR4YtmTool -Support $Support -ToolArguments @(
        'prepare', '--archive', $archive, '--executable', $executable, '--support', $Support
    )
    if ($plan.gapless.state -eq 'skipped') {
        Write-Warning ('Pear gapless patch skipped: ' + $plan.gapless.reason)
    }
    if (-not $plan.needed) {
        return @{Repaired=$false; Restarted=$false; AppVersion=$plan.appVersion; Executable=$executable; Support=$Support; Gapless=$plan.gapless}
    }

    Write-Host ('App update detected. Reapplying the audio extension for version ' + $plan.appVersion + '...')
    $running = @(Get-MR4YtmProcesses -Executable $executable)
    $wasRunning = $running.Count -gt 0
    if ($wasRunning) { $running | Stop-Process -Force -ErrorAction SilentlyContinue }
    try {
        $null = Invoke-MR4YtmTool -Support $Support -ToolArguments @('commit', '--plan', $plan.plan, '--support', $Support)
    } catch {
        if ($wasRunning) { Start-Process -FilePath $executable }
        throw
    }
    if ($plan.gapless.state -eq 'applied') {
        Write-Host 'Pear gapless patch reapplied.'
    }
    if ($wasRunning) {
        # Prevent an acknowledgement left over from the previous app process.
        [IO.File]::WriteAllText((Join-Path $Support 'ytm-status.json'), '{"mode":"Restarting"}')
        Start-Process -FilePath $executable
    }
    return @{
        Repaired=$true; Restarted=$wasRunning; AppVersion=$plan.appVersion
        Plan=$plan.plan; Executable=$executable; Support=$Support; Gapless=$plan.gapless
    }
}

function Undo-MR4YtmRepair {
    param($Repair)
    if (-not $Repair.Repaired) { return }
    $running = @(Get-MR4YtmProcesses -Executable $Repair.Executable)
    if ($running.Count -gt 0) { $running | Stop-Process -Force -ErrorAction SilentlyContinue }
    $null = Invoke-MR4YtmTool -Support $Repair.Support -ToolArguments @(
        'rollback', '--plan', $Repair.Plan, '--support', $Repair.Support
    )
    if ($Repair.Restarted) { Start-Process -FilePath $Repair.Executable }
    Write-Host 'The updated app was restored to its own unmodified backup because the extension could not be verified.'
}
