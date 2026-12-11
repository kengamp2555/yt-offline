# YT Offline - one-command install with auto-update (Windows). Safe to run again.
#   powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/kengamp2555/yt-offline/main/get.ps1 | iex"
# 1) downloads the latest extension + helper into %USERPROFILE%\YTOffline
# 2) runs host\install_windows.ps1 (yt-dlp, ffmpeg, deno, native helper)
# After that the extension updates itself from GitHub (every 30 min, or the refresh button).
& {
  $ErrorActionPreference = "Stop"
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $Dir  = Join-Path $env:USERPROFILE "YTOffline"
  $Repo = "kengamp2555/yt-offline"
  $sha = ""
  try { $sha = (Invoke-WebRequest -UseBasicParsing -Headers @{ Accept = "application/vnd.github.sha" } "https://api.github.com/repos/$Repo/commits/main").Content.Trim() } catch {}
  if ($sha -notmatch '^[0-9a-f]{40}$') { $sha = "main" }
  $tmp = Join-Path $env:TEMP ("yto-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $tmp | Out-Null
  Write-Host "==> Downloading YT Offline ($sha)" -ForegroundColor Green
  Invoke-WebRequest -UseBasicParsing "https://codeload.github.com/$Repo/zip/$sha" -OutFile "$tmp\yt.zip"
  Expand-Archive "$tmp\yt.zip" -DestinationPath $tmp -Force
  $src = Get-ChildItem $tmp -Directory | Select-Object -First 1
  New-Item -ItemType Directory -Force -Path "$Dir\extension" | Out-Null
  Copy-Item "$($src.FullName)\host" $Dir -Recurse -Force
  foreach ($f in @("README.md", "index.html", "get.sh", "get.ps1")) {
    if (Test-Path "$($src.FullName)\$f") { Copy-Item "$($src.FullName)\$f" $Dir -Force }
  }
  # extension: manifest.json last (a running extension reloads when it sees it)
  Move-Item "$($src.FullName)\extension\manifest.json" "$tmp\manifest.json"
  Copy-Item "$($src.FullName)\extension\*" "$Dir\extension" -Recurse -Force
  Copy-Item "$tmp\manifest.json" "$Dir\extension\manifest.json" -Force
  Remove-Item $tmp -Recurse -Force

  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$Dir\host\install_windows.ps1"

  Write-Host ""
  Write-Host "OK - YT Offline is in $Dir\extension" -ForegroundColor Green
  Write-Host "Next (once): chrome://extensions -> Developer mode ON -> remove the old YT Offline (if any)"
  Write-Host "-> Load unpacked -> choose the YTOffline\extension folder -> close ALL Chrome windows and open again"
  Start-Process explorer.exe $Dir
}
