#!/usr/bin/env bash
# YT Offline - one-command install with auto-update (macOS / Linux). Safe to run again.
#   curl -fsSL https://raw.githubusercontent.com/kengamp2555/yt-offline/main/get.sh | bash
# 1) downloads the latest extension + helper into ~/YTOffline
# 2) runs host/install_mac_linux.sh (yt-dlp, ffmpeg, deno, native helper)
# After that the extension updates itself from GitHub (every 30 min, or the 🔄 button).
main() {
  set -euo pipefail
  local DIR="$HOME/YTOffline" REPO="kengamp2555/yt-offline" sha tmp
  sha=$(curl -fsS -m 15 -H "Accept: application/vnd.github.sha" "https://api.github.com/repos/$REPO/commits/main" 2>/dev/null || true)
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || sha="main"
  tmp=$(mktemp -d)
  echo "==> Downloading YT Offline ($sha)"
  curl -fsSL "https://codeload.github.com/$REPO/zip/$sha" -o "$tmp/yt.zip"
  unzip -q "$tmp/yt.zip" -d "$tmp"
  local src; src=$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -1)
  mkdir -p "$DIR"
  # extension last, manifest.json last of all (a running extension reloads when it sees it)
  cp -R "$src/host" "$DIR/"
  for f in README.md index.html get.sh get.ps1; do [ -f "$src/$f" ] && cp "$src/$f" "$DIR/"; done
  mkdir -p "$DIR/extension"
  mv "$src/extension/manifest.json" "$tmp/manifest.json"
  cp -R "$src/extension/." "$DIR/extension/"
  cp "$tmp/manifest.json" "$DIR/extension/manifest.json"
  rm -rf "$tmp"

  # helper installer (may ask questions, so give it the keyboard when there is one)
  if [ -r /dev/tty ]; then bash "$DIR/host/install_mac_linux.sh" < /dev/tty; else bash "$DIR/host/install_mac_linux.sh"; fi

  echo ""
  echo "✅ YT Offline อยู่ที่ $DIR/extension"
  echo "ขั้นต่อไป (ครั้งเดียว): chrome://extensions → เปิด Developer mode → ลบ YT Offline ตัวเก่า (ถ้ามี)"
  echo "→ Load unpacked → เลือกโฟลเดอร์ YTOffline/extension → ปิด Chrome ด้วย ⌘Q แล้วเปิดใหม่"
  [ "$(uname -s)" = "Darwin" ] && open "$DIR"
  return 0
}
main "$@"
