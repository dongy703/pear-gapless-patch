param([Parameter(Mandatory=$true)][string]$SupportDirectory)

$ErrorActionPreference = 'Stop'
$support = (Resolve-Path -LiteralPath $SupportDirectory).Path
$exe = Join-Path $env:LOCALAPPDATA 'Programs\youtube-music\YouTube Music.exe'
$hostExe = Join-Path $env:WINDIR 'System32\wscript.exe'
$launcher = Join-Path $support 'Start-PearWithRepair.vbs'
$appId = 'com.github.th-ch.youtube-music'
$backup = Join-Path $support 'pear-original-shortcuts'
$staging = Join-Path $support 'pear-staged-shortcuts'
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

if ((Test-Path -LiteralPath $backup) -or (Test-Path -LiteralPath $staging)) {
    throw 'A shortcut backup or staging directory already exists.'
}
foreach ($file in $scriptFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $support $file) -PathType Leaf)) { throw "Missing launcher file: $file" }
}

foreach ($entry in $folders.Keys) {
    $original = Join-Path $folders[$entry] 'YouTube Music.lnk'
    $link = $wsh.CreateShortcut($original)
    if (-not (Test-Path -LiteralPath $original -PathType Leaf) -or $link.TargetPath -ne $exe -or
        $link.Arguments -or (Get-LinkAppId $original) -ne $appId) { throw "Unexpected $entry shortcut." }
    $plan += [pscustomobject]@{
        Entry = $entry; Original = $original; Icon = $link.IconLocation
        Hash = (Get-FileHash -LiteralPath $original).Hash
        Backup = Join-Path (Join-Path $backup $entry) 'YouTube Music.lnk'
        Staged = Join-Path (Join-Path $staging $entry) 'YouTube Music.lnk'
        Args = '"' + $launcher + '" ' + $entry
    }
}

foreach ($p in $plan) {
    New-Item -ItemType Directory -Path (Split-Path -Parent $p.Backup),(Split-Path -Parent $p.Staged) -Force | Out-Null
    Copy-Item -LiteralPath $p.Original -Destination $p.Backup
    Copy-Item -LiteralPath $p.Original -Destination $p.Staged
    $link = $wsh.CreateShortcut($p.Staged)
    $link.TargetPath = $hostExe
    $link.Arguments = $p.Args
    $link.Save()
    $check = $wsh.CreateShortcut($p.Staged)
    if ($check.TargetPath -ne $hostExe -or $check.Arguments -cne $p.Args -or $check.IconLocation -ne $p.Icon -or
        (Get-LinkAppId $p.Staged) -ne $appId) { throw "Staged $($p.Entry) shortcut failed verification." }
}

Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class PearShortcutNotify {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern void SHChangeNotify(uint eventId, uint flags, string item, string extra);
}
'@

foreach ($p in $plan) {
    if ((Get-FileHash -LiteralPath $p.Original).Hash -ne $p.Hash) { throw "Shortcut changed during staging: $($p.Entry)" }
}
try {
    foreach ($p in $plan) {
        Copy-Item -LiteralPath $p.Staged -Destination $p.Original
        if ((Get-FileHash -LiteralPath $p.Original).Hash -ne (Get-FileHash -LiteralPath $p.Staged).Hash) {
            throw "Published $($p.Entry) shortcut failed verification."
        }
        [PearShortcutNotify]::SHChangeNotify(0x2000, 0x0005, $p.Original, $null)
    }
} catch {
    foreach ($p in $plan) {
        Copy-Item -LiteralPath $p.Backup -Destination $p.Original
        [PearShortcutNotify]::SHChangeNotify(0x2000, 0x0005, $p.Original, $null)
    }
    throw
}
$plan | Select-Object Entry,Original,Icon | ConvertTo-Json -Compress
