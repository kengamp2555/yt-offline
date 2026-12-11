# yt-offline repo (kengamp2555/yt-offline)
YT Offline: Chrome extension (`extension/`) + Python Native Messaging host (`host/yt_offline_host.py`, host name com.ytoffline.host) that runs yt-dlp. Talk to the owner in Thai. Never commit secrets or *.pem.

## Release (every change)
Bump `extension/manifest.json` "version" and `HOST_VERSION` in host/yt_offline_host.py to the SAME value (CI check.yml fails otherwise) → commit → push to main.

## Auto-update
- Install: `get.sh` (Mac/Linux) / `get.ps1` (Windows, keep ASCII-only) download the repo at the latest sha (api.github.com, dodges raw CDN cache) into ~/YTOffline, then run the host installer. User loads ~/YTOffline/extension unpacked.
- Host command `self_update`: if remote extension/manifest.json version differs, downloads the codeload zip, updates host files (incl. the running script) and ~/YTOffline/extension (manifest.json last), logs to ~/YTOffline/update.log. Replies not_installed when ~/YTOffline is missing (old install from a zip).
- background.js: alarm "self-update" every 30 min (skipped while jobs run) + popup ⚙️ "🔄 เช็กอัปเดตแอป"; after a change, reloadIfFilesChanged() compares manifest on disk vs running version and calls chrome.runtime.reload().
- Install page: repo-root `index.html` (GitHub Pages https://kengamp2555.github.io/yt-offline/), linked from the popup. Repo must be public for this to work.
- manifest has a fixed `key` → ID jcjaldaipdhbkdjpahpnfjidndkpppel; keep it.
