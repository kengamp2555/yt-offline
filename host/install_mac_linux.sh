#!/usr/bin/env bash
# YT Offline - installer for macOS / Linux.
# Installs yt-dlp (in its own venv), checks ffmpeg + deno, and registers the
# native messaging host with Chrome / Edge / Brave / Chromium.
set -euo pipefail

EXT_ID="jcjaldaipdhbkdjpahpnfjidndkpppel"
HOST_NAME="com.ytoffline.host"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
INSTALL_DIR="$HOME/.yt-offline"
OS="$(uname -s)"

say() { printf '\n\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*"; }

# Homebrew may be installed but not on PATH yet (fresh install on Apple Silicon).
for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
  if ! command -v brew >/dev/null 2>&1 && [ -x "$b" ]; then
    eval "$("$b" shellenv)"
  fi
done
have_brew() { command -v brew >/dev/null 2>&1; }

# --- Python >= 3.10 ---------------------------------------------------------
find_python() {
  for c in python3.13 python3.12 python3.11 python3.10 python3 \
           /opt/homebrew/bin/python3 /usr/local/bin/python3; do
    if command -v "$c" >/dev/null 2>&1 &&
       "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)' 2>/dev/null; then
      command -v "$c"; return 0
    fi
  done
  return 1
}

PY="$(find_python || true)"
if [ -z "$PY" ]; then
  if have_brew; then
    say "Installing Python with Homebrew"
    brew install python
    PY="$(find_python)"
  else
    warn "Python 3.10+ not found."
    [ "$OS" = "Darwin" ] && warn "Install Homebrew (https://brew.sh) then run this script again."
    [ "$OS" = "Linux" ] && warn "Install it, e.g.: sudo apt install python3 python3-venv"
    exit 1
  fi
fi
say "Using Python: $PY ($("$PY" --version))"

# --- ffmpeg / deno ----------------------------------------------------------
for tool in ffmpeg deno; do
  if ! command -v "$tool" >/dev/null 2>&1 && [ ! -x "$HOME/.deno/bin/$tool" ]; then
    if have_brew; then
      say "Installing $tool with Homebrew"
      brew install "$tool"
    elif [ "$tool" = "ffmpeg" ]; then
      warn "ffmpeg not found. Install it: sudo apt install ffmpeg   (or your distro's package manager)"
    else
      warn "deno not found. Install it: curl -fsSL https://deno.land/install.sh | sh"
    fi
  fi
done

# --- venv + yt-dlp ----------------------------------------------------------
say "Creating venv in $INSTALL_DIR"
mkdir -p "$INSTALL_DIR"
"$PY" -m venv "$INSTALL_DIR/venv"
"$INSTALL_DIR/venv/bin/python" -m pip install --quiet --upgrade pip
say "Installing yt-dlp"
"$INSTALL_DIR/venv/bin/python" -m pip install --quiet --upgrade "yt-dlp[default]"

cp "$SRC_DIR/yt_offline_host.py" "$INSTALL_DIR/"
cat > "$INSTALL_DIR/yt_offline_host.sh" <<SH
#!/bin/sh
exec "$INSTALL_DIR/venv/bin/python" -u "$INSTALL_DIR/yt_offline_host.py" "\$@"
SH
chmod +x "$INSTALL_DIR/yt_offline_host.sh"

# Remember where ffmpeg/deno live so the host finds them from the browser.
DIRS=()
for tool in ffmpeg deno; do
  p="$(command -v "$tool" 2>/dev/null || true)"
  [ -z "$p" ] && [ -x "$HOME/.deno/bin/$tool" ] && p="$HOME/.deno/bin/$tool"
  [ -n "$p" ] && DIRS+=("$(dirname "$p")")
done
"$INSTALL_DIR/venv/bin/python" - "$INSTALL_DIR/config.json" "${DIRS[@]+"${DIRS[@]}"}" <<'PY'
import json, sys
json.dump({"path_dirs": sorted(set(sys.argv[2:]))}, open(sys.argv[1], "w"), indent=2)
PY

# --- register native host ---------------------------------------------------
if [ "$OS" = "Darwin" ]; then
  BASE="$HOME/Library/Application Support"
  TARGETS=("$BASE/Google/Chrome" "$BASE/Microsoft Edge" "$BASE/BraveSoftware/Brave-Browser" "$BASE/Chromium")
else
  BASE="$HOME/.config"
  TARGETS=("$BASE/google-chrome" "$BASE/microsoft-edge" "$BASE/BraveSoftware/Brave-Browser" "$BASE/chromium")
fi

MANIFEST=$(cat <<JSON
{
  "name": "$HOST_NAME",
  "description": "YT Offline - yt-dlp helper",
  "path": "$INSTALL_DIR/yt_offline_host.sh",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
JSON
)

registered=0
for i in "${!TARGETS[@]}"; do
  t="${TARGETS[$i]}"
  # Always register for Chrome; others only if the browser is installed.
  if [ "$i" -eq 0 ] || [ -d "$t" ]; then
    mkdir -p "$t/NativeMessagingHosts"
    printf '%s\n' "$MANIFEST" > "$t/NativeMessagingHosts/$HOST_NAME.json"
    echo "   registered: $t"
    registered=1
  fi
done

say "Done! Restart your browser, then open the YT Offline popup – the badge should say พร้อม (ready)."
