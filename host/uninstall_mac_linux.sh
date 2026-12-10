#!/usr/bin/env bash
set -eu
HOST_NAME="com.ytoffline.host"
for d in "$HOME/Library/Application Support/Google/Chrome" "$HOME/Library/Application Support/Microsoft Edge" \
         "$HOME/Library/Application Support/BraveSoftware/Brave-Browser" "$HOME/Library/Application Support/Chromium" \
         "$HOME/.config/google-chrome" "$HOME/.config/microsoft-edge" "$HOME/.config/BraveSoftware/Brave-Browser" "$HOME/.config/chromium"; do
  rm -f "$d/NativeMessagingHosts/$HOST_NAME.json"
done
rm -rf "$HOME/.yt-offline"
echo "Removed. (Your downloaded files in Downloads/YT-Offline were kept.)"
