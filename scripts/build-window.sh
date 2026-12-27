#!/bin/bash
# Makes "Curve Window.app", the window that the device opens. It needs a Mac.
# Run: scripts/build-window.sh <output folder>. CURVE_ICNS can name an .icns file for its icon.
set -euo pipefail
if [ $# -ne 1 ]; then echo "Use: scripts/build-window.sh <output folder>" >&2; exit 1; fi
mkdir -p "$1"
output=$(cd "$1" && pwd)
icon=${CURVE_ICNS:-}
if [ -n "$icon" ]; then icon="$(cd "$(dirname "$icon")" && pwd)/$(basename "$icon")"; fi
cd "$(dirname "$0")/.."

version=$(node -p 'require("./package.json").version')
app="$output/Curve Window.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
clang -Os -Wall -Werror -fobjc-arc -arch arm64 -arch x86_64 -mmacosx-version-min=11.0 -framework Cocoa -framework WebKit \
  -o "$app/Contents/MacOS/CurveWindow" install/mac/window.m

icon_entry=
if [ -n "$icon" ]; then
  cp "$icon" "$app/Contents/Resources/Curve.icns"
  icon_entry='<key>CFBundleIconFile</key><string>Curve</string>'
fi
# The page needs the web engine of macOS 12.3. On an older one the device gives the address to open in a browser.
# macOS refuses plain http unless NSAppTransportSecurity allows it. The program itself loads nothing but 127.0.0.1.
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Curve</string>
  <key>CFBundleIdentifier</key><string>app.curve.window</string>
  <key>CFBundleExecutable</key><string>CurveWindow</string>
  $icon_entry
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>12.3</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSAppTransportSecurity</key><dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSAllowsArbitraryLoadsInWebContent</key><true/>
  </dict>
  <key>CFBundleURLTypes</key><array><dict>
    <key>CFBundleURLName</key><string>app.curve.window</string>
    <key>CFBundleURLSchemes</key><array><string>curve-window</string></array>
  </dict></array>
</dict></plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
