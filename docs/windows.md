# Install or remove the Windows patch

[Project overview](../README.md) · [한국어](windows.ko.md)

Use this guide for an **unmodified, per-user Windows installation** of [Pear Desktop](https://github.com/pear-devs/pear-desktop). The patch changes the Electron archive `resources\app.asar`. It keeps a local backup. No administrator privileges are needed for a writable per-user installation.

- The [compatibility list](../support/pear-gapless-recipe.json) covers specific builds of 3.12.0 and 3.12.1. A matching version number alone is insufficient. Do not downgrade or disable integrity checks to install this patch.
- You need Windows PowerShell and Python 3.10+ available as `python`. The repository includes the built renderer. Node.js is only needed for development.
- Review the [repair script](../support/repair-ytm-extension.py) before running it. Gapless playback and sidebar ordering install together. The bundle also includes a rear-channel adapter that stays inactive by default without a Music mode configuration. No special speakers are required.
- If you already use this patch, keep your original support directory, backups and plan. Use those paths for rollback. Do not install a second copy over an existing patch.

## 1. Check compatibility

Download and extract the source archive or clone this repository. Quit Pear completely, including its tray process. Open PowerShell at the repository root. Use the same session for steps 1 and 2.

The following commands copy the support files to a permanent directory and prepare a candidate. They leave the installed archive untouched.

```powershell
$support = Join-Path $env:LOCALAPPDATA 'PearGapless\support'
if (Test-Path -LiteralPath $support) { throw "Existing setup found at $support" }
New-Item -ItemType Directory -Force -Path (Split-Path $support) | Out-Null
Copy-Item -LiteralPath .\support -Destination $support -Recurse

$app = Join-Path $env:LOCALAPPDATA 'Programs\youtube-music'
$archive = Join-Path $app 'resources\app.asar'
$exe = Join-Path $app 'YouTube Music.exe'
$tool = Join-Path $support 'repair-ytm-extension.py'
$plan = Join-Path $support 'staging\repair-plan.json'
$result = python $tool prepare --archive $archive --executable $exe --support $support
if ($LASTEXITCODE -ne 0) { throw 'Preparation failed. Stop here.' }
$check = $result | ConvertFrom-Json
$check | ConvertTo-Json -Depth 4
```

Continue only if `needed` is `true` and `gapless.state` is `applied`. At this stage, “applied” describes the **staged copy**. If you see `skipped`, `unconfigured`, or an error, stop. The separate routing adapter can still be staged on unsupported gapless builds.

## 2. Apply and verify

With Pear still closed, run the next block. The tool rechecks the hashes and saves the original archive in `app-backups` before replacing it.

```powershell
if (-not $check.needed -or $check.gapless.state -ne 'applied') {
    throw 'No compatible gapless patch is ready. Stop here.'
}
python $tool commit --support $support --plan $plan
```

Look for `"repaired": true` and an applied gapless state. Start Pear normally and disable Crossfade. Play a continuous album in order and let two songs end naturally. Avoid seeking or pressing Next during the check. This build enables gapless playback directly, without a new plugin menu.

Keep the support directory in place. It contains the backup, local state, file paths and recovery plan. Do not publish it or attach it to issue reports.

## 3. Roll back

Quit Pear completely. Use this only with the matching latest plan from the same installation. If an app update has replaced the archive, stop and use the official installer instead of forcing a restore.

```powershell
$support = Join-Path $env:LOCALAPPDATA 'PearGapless\support'
$tool = Join-Path $support 'repair-ytm-extension.py'
$plan = Join-Path $support 'staging\repair-plan.json'
python $tool rollback --support $support --plan $plan
```

A successful restore reports `"rolledBack": true`. If you opted into managed shortcuts below, restore the original shortcuts before launching again or the launcher can reapply the patch.

## Optional shortcut integration

Only use this if you want automatic repair checks on launch. It requires the original **YouTube Music** shortcuts on the desktop and in the user Start menu, Windows Script Host and a policy that allows the scripts. Review [the shortcut script](../tools/Connect-PearShortcuts.ps1) first.

```powershell
$support = Join-Path $env:LOCALAPPDATA 'PearGapless\support'
.\tools\Connect-PearShortcuts.ps1 -SupportDirectory $support
```

This redirects both shortcuts through the repair launcher. It can stop and restart a running Pear instance. If a new app build is unrecognized, it skips the gapless and sidebar payload. The routing adapter has its own compatibility checks. A direct launch of the executable skips the launcher.

To undo the shortcut change, restore `YouTube Music.lnk` from `pear-original-shortcuts\Desktop` to the desktop and from `pear-original-shortcuts\Search` to the user's Start menu Programs folder. Both backup folders are inside the support directory. If you used a custom directory, substitute that location in the rollback command.
