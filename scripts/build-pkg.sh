#!/bin/bash
# Makes dist/Curve-<version>.pkg. It needs a Mac, because pkgbuild and productbuild are part of macOS.
# Run: scripts/build-pkg.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# To use another Node, change all three. The checksums are in https://nodejs.org/dist/v<version>/SHASUMS256.txt.
NODE_VERSION=22.24.0
NODE_SHA_arm64=3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b
NODE_SHA_x64=c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741

version=$(node -p 'require("./package.json").version')
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
contents="$work/root/Curve.app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources" dist

icons="$work/icon.iconset"
mkdir "$icons"
for size in 16 32 128 256 512; do
  sips -z $size $size install/mac/icon.png --out "$icons/icon_${size}x$size.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) install/mac/icon.png --out "$icons/icon_${size}x$size@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$contents/Resources/Curve.icns"

# In the zip, so that an update brings the window too. Nothing in it may change after it is signed.
CURVE_ICNS="$contents/Resources/Curve.icns" scripts/build-window.sh dist/window
node scripts/package.mjs
unzip -q "dist/Curve-$version.zip" -d "$work/zip"
mv "$work/zip/Curve" "$contents/Resources/curve"
codesign --verify --strict "$contents/Resources/curve/window/Curve Window.app"
clang -Os -Wall -Werror -arch arm64 -arch x86_64 -mmacosx-version-min=11.0 -o "$contents/MacOS/Curve" install/mac/launcher.c

for kind in arm64 x64; do
  sum="NODE_SHA_$kind"
  name="node-v$NODE_VERSION-darwin-$kind"
  curl -fsSL --retry 3 -o "$work/node.tar.gz" "https://nodejs.org/dist/v$NODE_VERSION/$name.tar.gz"
  echo "${!sum}  $work/node.tar.gz" | shasum -a 256 -c -
  tar -xzf "$work/node.tar.gz" -C "$work" "$name/bin/node" "$name/LICENSE"
  mkdir -p "$contents/Resources/node/$kind"
  mv "$work/$name/bin/node" "$work/$name/LICENSE" "$contents/Resources/node/$kind/"
  codesign --verify "$contents/Resources/node/$kind/node"
done

cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Curve</string>
  <key>CFBundleIdentifier</key><string>app.curve.automation</string>
  <key>CFBundleExecutable</key><string>Curve</string>
  <key>CFBundleIconFile</key><string>Curve</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
PLIST
plutil -lint "$contents/Info.plist"

# Without this, the installer puts the app wherever an older copy with the same identifier is.
pkgbuild --analyze --root "$work/root" "$work/parts.plist"
plutil -replace 0.BundleIsRelocatable -bool NO "$work/parts.plist"
pkgbuild --root "$work/root" --component-plist "$work/parts.plist" --scripts install/mac/scripts \
  --identifier app.curve.automation --version "$version" --install-location /Applications "$work/Curve.pkg"

mkdir "$work/pages"
sed "s/@VERSION@/$version/" install/mac/welcome.html > "$work/pages/welcome.html"
cp install/mac/conclusion.html "$work/pages/"
# Only the user's home is offered, so the installer does not ask for a password.
cat > "$work/distribution.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>Curve</title>
  <welcome file="welcome.html" mime-type="text/html"/>
  <conclusion file="conclusion.html" mime-type="text/html"/>
  <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
  <domains enable_anywhere="false" enable_currentUserHome="true" enable_localSystem="false"/>
  <volume-check><allowed-os-versions><os-version min="11.0"/></allowed-os-versions></volume-check>
  <choices-outline><line choice="curve"/></choices-outline>
  <choice id="curve" title="Curve"><pkg-ref id="app.curve.automation"/></choice>
  <pkg-ref id="app.curve.automation" version="$version">Curve.pkg</pkg-ref>
</installer-gui-script>
XML
productbuild --distribution "$work/distribution.xml" --package-path "$work" --resources "$work/pages" "dist/Curve-$version.pkg"
ls -l "dist/Curve-$version.pkg"
