#!/bin/bash
# Installs dist/Curve-<version>.pkg on this Mac, starts Curve, and updates it. For a test machine only:
# it changes the user's Applications folder, Keychain and Live User Library.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p 'require("./package.json").version')
next=$(node -p '"'"$version"'".replace(/\d+$/, (n) => Number(n) + 1)')
app="$HOME/Applications/Curve.app"
data="$HOME/Library/Application Support/Curve"
library="$HOME/Music/Ableton/User Library"
script="$library/Remote Scripts/Curve"
device="$library/Presets/Audio Effects/Max Audio Effect/Curve"
at=http://127.0.0.1:3360
window() { echo "$data/program/versions/$1/window/Curve Window.app"; }
key=github_pat_0123456789ABCDEFGHIJ
json='content-type: application/json'
say() { echo; echo "== $*"; }
is_version() { curl -m 20 -fs "$at/version" | grep -q "\"version\":\"$1\",\"installed\":true"; }
wait_for() { for _ in $(seq 60); do is_version "$1" && return; sleep 0.5; done; cat "$data/curve.log"; echo "Curve $1 does not answer"; exit 1; }

# The processes of Curve's window, one on each line.
windows() { pgrep -f "Curve Window.app/Contents/MacOS/CurveWindow" || true; }

say "Install without a password"
mkdir -p "$library"
installer -pkg "dist/Curve-$version.pkg" -target CurrentUserHomeDirectory
test -x "$app/Contents/MacOS/Curve"
test -f "$device/Curve.amxd"
test -f "$device/curve-server.js"
test -f "$script/__init__.py"
test -f "$script/silence.wav"
test ! -e /Applications/Curve.app
grep -q "$version" "$data/program/current.json"

say "The app is made for both kinds of Mac"
lipo -archs "$app/Contents/MacOS/Curve" | tee dist/archs
grep -q arm64 dist/archs && grep -q x86_64 dist/archs

say "The window program is in the app, for both kinds of Mac"
lipo -archs "$(window "$version")/Contents/MacOS/CurveWindow" | tee dist/archs
grep -q arm64 dist/archs && grep -q x86_64 dist/archs
codesign --verify --strict "$(window "$version")"
test ! -e "$HOME/Applications/Curve Window.app"

say "Both copies of Node are for the right kind of Mac"
file "$app/Contents/Resources/node/arm64/node" | grep -q arm64
file "$app/Contents/Resources/node/x64/node" | grep -q x86_64

say "Open the app like a user does"
# The fake GitHub has a release that is one version newer.
mkdir -p dist/next
cp package.json dist/package.json.saved
trap 'launchctl unsetenv CURVE_WINDOW_TEST; mv dist/package.json.saved package.json' EXIT
sed -i '' "s/\"version\": \"$version\"/\"version\": \"$next\"/" package.json
node -e 'import("./scripts/package.mjs").then(({ makePackage }) => makePackage("dist/next"))'
node scripts/fake-github.mjs 8123 "dist/next/Curve-$next.zip" &
fake=$!
launchctl setenv CURVE_GITHUB http://127.0.0.1:8123
open "$app"
wait_for "$version"
curl -m 20 -fs "$at/" | grep -q '<title>Curve'
pgrep -fl "$app/Contents/Resources/node"

say "Curve's own window opens, and opening the app again does not start a second one"
for _ in $(seq 60); do test -n "$(windows)" && break; sleep 0.5; done
first=$(windows)
test -n "$first"
open "$app"
sleep 5
test "$(windows)" = "$first"
ps -o command= -p "$first" | grep -qF "$(window "$version")"
# Its page also saves sessions, so it is closed before the checks of saving.
kill "$first"
for _ in $(seq 20); do test -z "$(windows)" && break; sleep 0.5; done
test -z "$(windows)"

say "Save a session and an access key"
curl -m 20 -fs -X PUT -H "$json" -d '{"test":1}' "$at/store"
curl -m 20 -fs -X PUT -H "$json" -d "{\"key\":\"$key\"}" "$at/update/key" | tee dist/status.json
grep -q "\"latest\":\"$next\"" dist/status.json
security find-generic-password -s 'Curve updates' -a github -w | grep -qx "$key"
test ! -e "$data/github-key"

say "Update with the button in Curve's window"
tried="$PWD/dist/window-check-update"
rm -rf "$tried"; mkdir -p "$tried"
# Gives the window one command (see the end of install/mac/window.m) and prints its answer.
in_page() {
  rm -f "$tried/answer"
  printf 'js %s' "$1" > "$tried/do.new"; mv "$tried/do.new" "$tried/do"
  for _ in $(seq 100); do test -f "$tried/answer" && break; sleep 0.1; done
  cat "$tried/answer"
}
# Presses the button in the page that has this text, as soon as it is there.
press() {
  # By the clock, because a window that does not answer takes ten seconds for each try.
  local end=$((SECONDS + 60))
  while [ $SECONDS -lt $end ]; do
    if [ "$(in_page "const b = [...document.querySelectorAll('button')].find((b) => b.textContent === '$1' && b.checkVisibility()); b?.click(); return b ? 'pressed' : 'none'")" = pressed ]; then return; fi
    sleep 0.5
  done
  cat "$tried/window.log"; in_page "return document.body.innerText.slice(0, 1500)"; echo "There is no button $1"; exit 1
}
launchctl setenv CURVE_WINDOW_TEST "$tried"
"$app/Contents/MacOS/Curve"
press "Update to $next"
press "Update now"
wait_for "$next"
for _ in $(seq 60); do test "$(grep -c "loaded $at/" "$tried/window.log")" -ge 2 && break; sleep 0.5; done
test "$(grep -c "loaded $at/" "$tried/window.log")" -ge 2
in_page "return (await (await fetch('/version')).json()).version" | grep -qx "$next"
echo "The window shows Curve $next"
launchctl unsetenv CURVE_WINDOW_TEST
kill $(windows)
sleep 1
# The page has saved a session of its own meanwhile.
curl -m 20 -fs -X PUT -H "$json" -d '{"test":1}' "$at/store"
curl -m 20 -fs "$at/store" | grep -q '{"test":1}'
sleep 2
cat "$data/program/current.json"
grep -q "\"version\":\"$next\",\"previous\":\"$version\"" "$data/program/current.json"

say "The device finds and starts Curve after it was stopped"
curl -m 20 -fs -X POST -H "$json" -d '{}' "$at/quit"
sleep 1
"$app/Contents/MacOS/Curve" --no-open
wait_for "$next"

say "The update brought its own window, which takes the place of an older one that is still open"
codesign --verify --strict "$(window "$next")"
port_link=curve-window://open?port=3360
/usr/bin/open -a "$(window "$version")" "$port_link"
for _ in $(seq 60); do test -n "$(windows)" && break; sleep 0.5; done
old=$(windows)
test -n "$old"
sleep 5
/usr/bin/open -a "$(window "$next")" "$port_link"
for _ in $(seq 40); do test "$(windows)" != "$old" && test "$(windows | wc -l | tr -d ' ')" = 1 && break; sleep 0.5; done
new=$(windows)
ps -o command= -p "$new" | grep -F "$(window "$next")"
kill "$new"
sleep 1

say "Open the older app again: the update stays"
"$app/Contents/MacOS/Curve" --no-open
is_version "$next"

say "Run the older installer: it goes back"
installer -pkg "dist/Curve-$version.pkg" -target CurrentUserHomeDirectory
"$app/Contents/MacOS/Curve" --no-open
is_version "$version"
curl -m 20 -fs "$at/store" | grep -q '{"test":1}'

say "Remove the key"
curl -m 20 -fs -X DELETE -H "$json" -d '{}' "$at/update/key" >/dev/null
if security find-generic-password -s 'Curve updates' -a github >/dev/null 2>&1; then echo "The key is still there"; exit 1; fi

curl -m 20 -fs -X POST -H "$json" -d '{}' "$at/quit"
launchctl unsetenv CURVE_GITHUB
kill "$fake"
say "All checks passed"
