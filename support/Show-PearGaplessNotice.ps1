param([string]$Version)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$build = if ($Version -match '^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$') { " ($Version)" } else { '' }
$message = "현재 버전${build}에서 곡 전환 패치를 자동으로 적용하지 못했어요." +
    [Environment]::NewLine + [Environment]::NewLine + 'Pear는 기본 재생 방식으로 열렸어요.'
$null = [Windows.Forms.MessageBox]::Show(
    $message, 'Pear Desktop 곡 전환 패치', [Windows.Forms.MessageBoxButtons]::OK,
    [Windows.Forms.MessageBoxIcon]::Warning, [Windows.Forms.MessageBoxDefaultButton]::Button1,
    [Windows.Forms.MessageBoxOptions]::DefaultDesktopOnly
)
