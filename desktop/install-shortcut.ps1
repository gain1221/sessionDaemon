# sessionDae/desktop/install-shortcut.ps1
# Create sessionDae shortcuts on Desktop and Start Menu (with icon).
# Target preference: desktop\dist\sessionDae.exe (SEA single-file launcher); otherwise desktop\sessionDae.vbs.
param(
  [string]$DesktopDir = [Environment]::GetFolderPath("Desktop"),
  [string]$StartMenuDir = [Environment]::GetFolderPath("Programs"),
  [string]$ShortcutName = "sessionDae"
)
$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$icon = Join-Path $PSScriptRoot "assets\icon.ico"
$exe = Join-Path $PSScriptRoot "dist\sessionDae.exe"
$vbs = Join-Path $PSScriptRoot "sessionDae.vbs"
$target = if (Test-Path $exe) { $exe } else { $vbs }
$shell = New-Object -ComObject WScript.Shell
function New-Shortcut([string]$dir) {
  if ([string]::IsNullOrWhiteSpace($dir)) { return }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $path = Join-Path $dir ($ShortcutName + ".lnk")
  $sc = $shell.CreateShortcut($path)
  $sc.TargetPath = $target
  $sc.WorkingDirectory = $projectRoot
  $sc.Description = "sessionDae - local AI coding sessions desktop app"
  if (Test-Path $icon) { $sc.IconLocation = ($icon + ",0") }
  $sc.WindowStyle = 1
  $sc.Save()
  Write-Output ("[shortcut] " + $path + " -> " + $target)
}
New-Shortcut $DesktopDir
New-Shortcut $StartMenuDir
