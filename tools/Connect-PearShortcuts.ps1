param([Parameter(Mandatory=$true)][string]$SupportDirectory)

$ErrorActionPreference = 'Stop'
$support = (Resolve-Path -LiteralPath $SupportDirectory).Path
$exe = Join-Path $env:LOCALAPPDATA 'Programs\youtube-music\YouTube Music.exe'
$hostExe = Join-Path $env:WINDIR 'System32\wscript.exe'
$launcher = Join-Path $support 'Start-PearWithRepair.vbs'
$appId = 'com.github.th-ch.youtube-music'
$backup = Join-Path $support 'pear-original-shortcuts'
$staging = Join-Path (Join-Path $support 'pear-staged-shortcuts') ([Guid]::NewGuid().ToString('N'))
$folders = [ordered]@{
    Desktop = [Environment]::GetFolderPath('DesktopDirectory')
    Search = [Environment]::GetFolderPath('Programs')
}
$scriptFiles = @('Start-PearWithRepair.ps1','Start-PearWithRepair.vbs')
$wsh = New-Object -ComObject WScript.Shell
$shell = New-Object -ComObject Shell.Application
$plan = @()

function Get-LinkAppId([string]$path) {
    $folder = $shell.NameSpace((Split-Path -Parent $path))
    $folder.ParseName((Split-Path -Leaf $path)).ExtendedProperty('System.AppUserModel.ID')
}

# Keep Windows from resolving the Search link back to the original app.
# SLDF_FORCE_NO_LINKTRACK | SLDF_DISABLE_LINK_PATH_TRACKING |
# SLDF_DISABLE_KNOWNFOLDER_RELATIVE_TRACKING.
$searchTrackingFlags = [uint32]0x00340000

foreach ($file in $scriptFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $support $file) -PathType Leaf)) { throw "Missing launcher file: $file" }
}

foreach ($entry in $folders.Keys) {
    $original = Join-Path $folders[$entry] 'YouTube Music.lnk'
    if (-not (Test-Path -LiteralPath $original -PathType Leaf)) { throw "Missing $entry shortcut." }
    $link = $wsh.CreateShortcut($original)
    $argsForEntry = '"' + $launcher + '" ' + $entry
    $isNative = $link.TargetPath -eq $exe -and -not $link.Arguments
    $isManaged = $link.TargetPath -in @($exe, $hostExe) -and $link.Arguments -ceq $argsForEntry
    if ((-not $isNative -and -not $isManaged) -or (Get-LinkAppId $original) -ne $appId) {
        throw "Unexpected $entry shortcut."
    }
    $bytes = [IO.File]::ReadAllBytes($original)
    if ($bytes.Length -lt 24 -or [BitConverter]::ToUInt32($bytes, 0) -ne 0x4C) {
        throw "Unexpected $entry shortcut header."
    }
    $flags = [BitConverter]::ToUInt32($bytes, 20)
    $connected = $isManaged -and $link.TargetPath -eq $hostExe
    if ($connected -and ($entry -eq 'Desktop' -or ($flags -band $searchTrackingFlags) -eq $searchTrackingFlags)) {
        continue
    }
    $plan += [pscustomobject]@{
        Entry = $entry; Original = $original; Icon = $link.IconLocation
        Hash = (Get-FileHash -LiteralPath $original).Hash
        Backup = Join-Path (Join-Path $backup $entry) 'YouTube Music.lnk'
        Staged = Join-Path (Join-Path $staging $entry) 'YouTube Music.lnk'
        Snapshot = Join-Path (Join-Path $staging $entry) 'previous.lnk'
        Args = $argsForEntry
    }
}

$desktopTemplate = Join-Path $folders['Desktop'] 'YouTube Music.lnk'
foreach ($p in $plan) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $p.Backup),(Split-Path -Parent $p.Staged) -Force | Out-Null
    if (-not (Test-Path -LiteralPath $p.Backup)) {
        Copy-Item -LiteralPath $p.Original -Destination $p.Backup
    }
    Copy-Item -LiteralPath $p.Original -Destination $p.Snapshot
    $template = if ($p.Entry -eq 'Search') { $desktopTemplate } else { $p.Original }
    Copy-Item -LiteralPath $template -Destination $p.Staged
    $link = $wsh.CreateShortcut($p.Staged)
    $link.TargetPath = $hostExe
    $link.WorkingDirectory = Split-Path -Parent $hostExe
    $link.IconLocation = $p.Icon
    $link.Arguments = $p.Args
    $link.Save()
    if ($p.Entry -eq 'Desktop') {
        $desktopTemplate = $p.Staged
    } else {
        $bytes = [IO.File]::ReadAllBytes($p.Staged)
        if ($bytes.Length -lt 24 -or [BitConverter]::ToUInt32($bytes, 0) -ne 0x4C) {
            throw 'Unexpected staged Search shortcut header.'
        }
        $flags = [BitConverter]::ToUInt32($bytes, 20)
        [BitConverter]::GetBytes([uint32]($flags -bor $searchTrackingFlags)).CopyTo($bytes, 20)
        [IO.File]::WriteAllBytes($p.Staged, $bytes)
    }
    $check = $wsh.CreateShortcut($p.Staged)
    if ($check.TargetPath -ne $hostExe -or $check.Arguments -cne $p.Args -or $check.IconLocation -ne $p.Icon -or
        (Get-LinkAppId $p.Staged) -ne $appId) { throw "Staged $($p.Entry) shortcut failed verification." }
}

Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
using System;
public static class PearShortcutNotify {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern void SHChangeNotify(uint eventId, uint flags, string item, IntPtr extra);
}
'@

foreach ($p in $plan) {
    if ((Get-FileHash -LiteralPath $p.Original).Hash -ne $p.Hash) { throw "Shortcut changed during staging: $($p.Entry)" }
}
$published = @()
try {
    foreach ($p in $plan) {
        $published += $p
        Copy-Item -LiteralPath $p.Staged -Destination $p.Original
        if ((Get-FileHash -LiteralPath $p.Original).Hash -ne (Get-FileHash -LiteralPath $p.Staged).Hash) {
            throw "Published $($p.Entry) shortcut failed verification."
        }
        [PearShortcutNotify]::SHChangeNotify(0x2000, 0x1005, $p.Original, [IntPtr]::Zero)
    }
    if ($published.Count) {
        [PearShortcutNotify]::SHChangeNotify(0x08000000, 0x1000, $null, [IntPtr]::Zero)
    }
    $apps = $shell.NameSpace('shell:AppsFolder')
    $item = $apps.ParseName($appId)
    if (-not $item -or $item.ExtendedProperty('System.Link.TargetParsingPath') -ne $hostExe -or
        $item.ExtendedProperty('System.Link.Arguments') -cne ('"' + $launcher + '" Search')) {
        throw 'Windows Search did not resolve YouTube Music to the repair launcher.'
    }
} catch {
    foreach ($p in $published) {
        Copy-Item -LiteralPath $p.Snapshot -Destination $p.Original
        [PearShortcutNotify]::SHChangeNotify(0x2000, 0x1005, $p.Original, [IntPtr]::Zero)
    }
    if ($published.Count) { [PearShortcutNotify]::SHChangeNotify(0x08000000, 0x1000, $null, [IntPtr]::Zero) }
    throw
}
[pscustomobject]@{Updated=@($published | ForEach-Object { $_.Entry }); SearchVerified=$true} | ConvertTo-Json -Compress
