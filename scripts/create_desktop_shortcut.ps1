# Creates the "Surface" desktop shortcut (launches surface.vbs, custom icon).
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\create_desktop_shortcut.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'Surface.lnk'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$launcher = Join-Path $root 'surface.vbs'
$icon = Join-Path $root 'assets\surface.ico'
if (-not (Test-Path -LiteralPath $launcher)) { throw "launcher not found: $launcher" }
if (-not (Test-Path -LiteralPath $icon)) { throw "icon not found: $icon" }
$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($shortcutPath)
$sc.TargetPath = $wscript
$sc.Arguments = '"' + $launcher + '"'
$sc.WorkingDirectory = $root
$sc.IconLocation = $icon + ',0'
$sc.Description = 'Surface - image editor (Kubik)'
$sc.WindowStyle = 1
$sc.Save()
Write-Output ("created " + $shortcutPath)
Write-Output ("target: " + $wscript + " " + $sc.Arguments)
Write-Output ("icon:   " + $sc.IconLocation)
