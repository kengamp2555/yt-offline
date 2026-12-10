# YT Offline - installer for Windows.
# Installs yt-dlp (in its own venv), ffmpeg + deno (via winget if missing),
# and registers the native messaging host with Chrome / Edge / Brave.
$ErrorActionPreference = "Stop"

$ExtId    = "jcjaldaipdhbkdjpahpnfjidndkpppel"
$HostName = "com.ytoffline.host"
$Src      = $PSScriptRoot
$Install  = Join-Path $env:LOCALAPPDATA "yt-offline"

function Say($m)  { Write-Host "`n==> $m" -ForegroundColor Green }
function Warn($m) { Write-Host "!! $m" -ForegroundColor Yellow }

function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" +
              [Environment]::GetEnvironmentVariable("Path", "User")
}

function Find-Python {
  foreach ($cand in @(@("py", "-3"), @("python"), @("python3"))) {
    try {
      $exe  = $cand[0]
      $pyArgs = @($cand | Select-Object -Skip 1) + @("-c", "import sys; print(sys.executable) if sys.version_info >= (3,10) else sys.exit(1)")
      $out  = & $exe @pyArgs 2>$null | Select-Object -Last 1
      if ($LASTEXITCODE -eq 0 -and $out -and (Test-Path "$out".Trim())) { return "$out".Trim() }
    } catch { }
  }
  return $null
}

function Has-Winget { return [bool](Get-Command winget -ErrorAction SilentlyContinue) }

function Winget-Install($id) {
  Say "Installing $id with winget"
  winget install --id $id -e --silent --accept-source-agreements --accept-package-agreements | Out-Host
  Refresh-Path
}

# --- Python -----------------------------------------------------------------
$py = Find-Python
if (-not $py) {
  if (Has-Winget) { Winget-Install "Python.Python.3.12"; $py = Find-Python }
  if (-not $py) {
    Warn "Python 3.10+ not found. Install it from https://www.python.org/downloads/ (tick 'Add python.exe to PATH'), then run this again."
    exit 1
  }
}
Say "Using Python: $py"

# --- ffmpeg / deno ----------------------------------------------------------
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
  if (Has-Winget) { Winget-Install "Gyan.FFmpeg" } else { Warn "ffmpeg not found - install it from https://www.gyan.dev/ffmpeg/builds/" }
}
if (-not (Get-Command deno -ErrorAction SilentlyContinue)) {
  if (Has-Winget) { Winget-Install "DenoLand.Deno" } else { Warn "deno not found - install it from https://deno.com" }
}

# --- venv + yt-dlp ----------------------------------------------------------
Say "Creating venv in $Install"
New-Item -ItemType Directory -Force -Path $Install | Out-Null
& $py -m venv (Join-Path $Install "venv")
$vpy = Join-Path $Install "venv\Scripts\python.exe"
& $vpy -m pip install --quiet --upgrade pip
Say "Installing yt-dlp"
& $vpy -m pip install --quiet --upgrade "yt-dlp[default]"
if ($LASTEXITCODE -ne 0) { Warn "pip install failed"; exit 1 }

Copy-Item (Join-Path $Src "yt_offline_host.py") $Install -Force
$bat = Join-Path $Install "yt_offline_host.bat"
$utf8 = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText($bat, "@echo off`r`n`"%~dp0venv\Scripts\python.exe`" -u `"%~dp0yt_offline_host.py`" %*`r`n", [Text.Encoding]::ASCII)

# Remember where ffmpeg/deno live (the browser's PATH may be stale).
$dirs = @()
foreach ($t in @("ffmpeg", "deno")) {
  $c = Get-Command $t -ErrorAction SilentlyContinue
  if ($c) { $dirs += (Split-Path $c.Source -Parent) }
}
$cfg = @{ path_dirs = @($dirs | Select-Object -Unique) } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $Install "config.json"), $cfg, $utf8)

# --- register native host ---------------------------------------------------
$manifestPath = Join-Path $Install "$HostName.json"
$manifest = [ordered]@{
  name            = $HostName
  description     = "YT Offline - yt-dlp helper"
  path            = $bat
  type            = "stdio"
  allowed_origins = @("chrome-extension://$ExtId/")
} | ConvertTo-Json
[IO.File]::WriteAllText($manifestPath, $manifest, $utf8)

# Brave reads the Chrome key.
foreach ($key in @("HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
                   "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName")) {
  New-Item -Path $key -Force | Out-Null
  Set-Item -Path $key -Value $manifestPath
  Write-Host "   registered: $key"
}

Say "Done! Close ALL browser windows and open it again, then open the YT Offline popup."
