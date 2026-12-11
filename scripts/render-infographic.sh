#!/bin/sh
# Renders .github/assets/infographic.html to infographic.png: 2000x1400 CSS pixels at 1.6x, so 3200x2240.
# Needs Chromium (CHROME=<path> if it is not on PATH as chromium) and the network: the fonts come from Google Fonts.
# CHROME_FLAGS adds flags. Where Chromium's sandbox cannot start (Ubuntu's user-namespace limit), --no-sandbox
# works, but the fonts the page fetches from Google then render unsandboxed: prefer a host where the sandbox starts.
# Run it in the same change that moves a number or a story point the image shows (CONTRIBUTING.md, Releasing).
set -eu
assets=$(cd "$(dirname "$0")/../.github/assets" && pwd)
# shellcheck disable=SC2086 # CHROME_FLAGS is a list of flags
"${CHROME:-chromium}" ${CHROME_FLAGS:-} --headless=new --disable-gpu --hide-scrollbars --virtual-time-budget=8000 \
  --force-device-scale-factor=1.6 --window-size=2000,1400 \
  --screenshot="$assets/infographic.png" "file://$assets/infographic.html"
