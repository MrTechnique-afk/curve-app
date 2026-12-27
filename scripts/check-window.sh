#!/bin/bash
# Builds "Curve Window.app" on this Mac and tries it with the real server and the simulated Live. For a test machine only:
# it clears the window's saved place, stops every web page process, and starts programs. Pictures and logs go to dist/window-check.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p 'require("./package.json").version')
out="$PWD/dist/window-check"
at=http://127.0.0.1:3360
app="$out/Curve Window.app"
program="$app/Contents/MacOS/CurveWindow"
log="$out/window.log"
server= sim=
rm -rf "$out"
mkdir -p "$out"
touch "$log"

say() { echo; echo "== $*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
finish() {
  code=$?
  set +e
  launchctl unsetenv CURVE_WINDOW_TEST
  pkill -f "$program"
  pkill -f "$out/Fake Live.app"
  if [ -n "$server" ]; then kill "$server"; fi
  if [ -n "$sim" ]; then kill "$sim"; fi
  if [ $code -ne 0 ]; then
    limited 15 screencapture -x "$out/failure.png"
    for file in "$out"/*.log; do echo "--- $file"; tail -80 "$file"; done
    ls -t "$HOME/Library/Logs/DiagnosticReports" | head -5
  fi
  exit $code
}
trap finish EXIT
# macOS has no "timeout". A question about permissions that nobody answers must not hold up the check.
limited() { local seconds=$1; shift; perl -e 'alarm shift; exec @ARGV or exit 127' "$seconds" "$@"; }
until_true() { for _ in $(seq 100); do if "$@" 2>/dev/null; then return 0; fi; sleep 0.1; done; return 1; }
count() { grep -c -- "$1" "$log" || true; }
logged() { test "$(count "$1")" -ge "$2"; }
wait_log() { until_true logged "$1" "${2:-1}" || fail "the log does not have \"$1\" ${2:-1} times"; }
copies() { pgrep -f "$program" | wc -l | tr -d ' '; }
is_closed() { test "$(copies)" = 0; }
open_window() { /usr/bin/open -a "$app" "curve-window://open?port=${1:-3360}"; }
# Gives the window one command (see the end of install/mac/window.m) and prints its answer.
window() {
  rm -f "$out/answer"
  printf '%s' "$*" > "$out/do.new"
  mv "$out/do.new" "$out/do"
  until_true test -f "$out/answer" || { echo "no answer to: $*" >&2; return 1; }
  cat "$out/answer"
}
expect() {
  local wanted=$1 got=; shift
  for _ in $(seq 20); do
    got=$(window "$@") || fail "the window does not answer"
    case "$got" in *"$wanted"*) echo "ok: $got"; return;; esac
    sleep 0.25
  done
  fail "\"$*\" gave \"$got\", not \"$wanted\""
}

say "Build"
CURVE_ICNS= scripts/build-window.sh "$out"
lipo "$program" -verify_arch arm64 x86_64
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")" = app.curve.window

say "Without a server, the window says so"
if curl -s -o /dev/null "$at/"; then fail "something already answers at $at"; fi
defaults delete app.curve.window >/dev/null 2>&1 || true
launchctl setenv CURVE_WINDOW_TEST "$out"
open_window
wait_log "link for port 3360"
wait_log "waiting for $at/" 2
expect "message 1" state

say "It loads by itself when the server starts"
node sim/server.mjs --port=3370 > "$out/sim.log" 2>&1 &
sim=$!
CURVE_DATA_DIR="$out/data" CURVE_KEY_STORE=file CURVE_LIVE_URL=http://127.0.0.1:3370 \
  node server.mjs --background --port 3360 > "$out/server.log" 2>&1 &
server=$!
wait_log "loaded $at/"
expect "message 0" state
expect "CurveWindow/$version" js "return navigator.userAgent"

say "A second click focuses the same window and does not load the page again"
window js "window.marker = 'same page'; return 1" >/dev/null
open_window
wait_log "link for port 3360" 2
test "$(copies)" = 1 || fail "$(copies) copies are open"
expect "same page" js "return window.marker"
test "$(count 'loaded http')" = 1 || fail "the page was loaded again"

say "Other ports are refused"
for port in 3350 3370 03360 80; do open_window "$port"; done
wait_log "link for port 0" 4
expect "$at/" js "return location.href"
expect "key 1, active 1" state

say "The page gets a key before the menu"
curl -fs -X POST -H 'content-type: application/json' -d '{"parameter":"t1/d1/p2"}' http://127.0.0.1:3370/sim/click >/dev/null
window js "window.keys = []; addEventListener('keydown', (e) => keys.push((e.metaKey ? 'cmd+' : '') + e.key + (e.defaultPrevented ? ' used' : ' unused'))); return 1" >/dev/null
window js "document.getElementById('map-mode').click(); return 1" >/dev/null
# This control was selected before Add knobs was on, so Curve offers it with a button.
expect "offered" js "return document.getElementById('add-selected').hidden ? 'waiting' : 'offered'"
window js "document.getElementById('add-selected').click(); document.getElementById('map-mode').click(); return 1" >/dev/null
expect "can undo" js "return document.getElementById('undo').disabled ? 'cannot undo' : 'can undo'"
window js "document.activeElement?.blur(); return 1" >/dev/null
window key z 6 command >/dev/null
expect "cmd+z used" js "return keys.join(', ')"
expect "undone" js "return document.getElementById('redo').disabled ? 'not undone' : 'undone'"
window key Z 6 command shift >/dev/null
expect "can undo" js "return document.getElementById('undo').disabled ? 'cannot undo' : 'can undo'"
window key space 49 >/dev/null
expect "  used" js "return keys.join(', ')"

say "In a text field the menu edits the text"
window js "const field = document.getElementById('session-name'); field.value = 'Menu test'; field.focus(); field.setSelectionRange(0, 0); return 1" >/dev/null
window key a 0 command >/dev/null
expect "0 to 9" js "const field = document.getElementById('session-name'); return field.selectionStart + ' to ' + field.selectionEnd"
window key c 8 command >/dev/null
until_true sh -c 'pbpaste | grep -qx "Menu test"' || fail "Cmd+C copied \"$(pbpaste)\""
window js "document.activeElement.blur(); return 1" >/dev/null

say "Keys from the system, if this Mac lets a script press them"
window js "keys.length = 0; return 1" >/dev/null
if limited 10 osascript -e 'tell application "System Events" to keystroke "z" using command down' 2> "$out/keystroke.log"; then
  expect "cmd+z used" js "return keys.join(', ')"
  # The lane is needed again below.
  window key Z 6 command shift >/dev/null
  expect "can undo" js "return document.getElementById('undo').disabled ? 'cannot undo' : 'can undo'"
else echo "Not tried: $(cat "$out/keystroke.log")"; fi

say "A pinch becomes the wheel event that zooms the timeline"
window js "window.wheels = []; addEventListener('wheel', (e) => wheels.push((e.ctrlKey ? 'ctrl ' : '') + (e.deltaY < 0 ? 'in' : 'out') + (e.defaultPrevented ? ' used' : ' unused'))); return 1" >/dev/null
window pinch 0.2 >/dev/null
expect "ctrl in used" js "return wheels.join(', ')"

say "Links to other sites go to the browser"
window js "const a = document.createElement('a'); a.href = 'https://example.com/blank'; a.target = '_blank'; document.body.append(a); a.click(); a.remove(); return 1" >/dev/null
wait_log "browser gets https://example.com/blank"
window js "const a = document.createElement('a'); a.href = 'https://example.com/plain'; document.body.append(a); a.click(); a.remove(); return 1" >/dev/null
wait_log "browser gets https://example.com/plain"
window js "window.open('https://example.com/opened'); return 1" >/dev/null
wait_log "browser gets https://example.com/opened"
expect "$at/ same page" js "return location.href + ' ' + window.marker"
test "$(count 'browser gets')" = 3 || fail "a link was opened twice"

say "Download file"
window js "const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['{\"test\":1}'], { type: 'application/json' })); a.download = 'Test.curve.json'; a.click(); return 1" >/dev/null
until_true test -f "$out/Test.curve.json" || fail "the file was not saved"
test "$(cat "$out/Test.curve.json")" = '{"test":1}'

say "Pictures"
expect saved snapshot page.png
limited 15 screencapture -x "$out/screen.png" || echo "This Mac does not allow a picture of the screen"

say "The page comes back after its process stops"
pkill -9 -f com.apple.WebKit.WebContent
wait_log "the page's process stopped"
wait_log "loaded $at/" 2

say "Above Live, and below other programs"
fake="$out/Fake Live.app"
mkdir -p "$fake/Contents/MacOS"
cat > "$out/fake.m" <<'CODE'
#import <Cocoa/Cocoa.h>
int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(80, 80, 900, 600)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        [window setTitle:@"Not really Live"];
        [window makeKeyAndOrderFront:nil];
        [NSApp run];
    }
    return 0;
}
CODE
clang -framework Cocoa -o "$fake/Contents/MacOS/Fake" "$out/fake.m"
cat > "$fake/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.ableton.live.fake</string>
  <key>CFBundleExecutable</key><string>Fake</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
PLIST
codesign --force --sign - "$fake"
/usr/bin/open -a "$fake"
wait_log "com.ableton.live.fake is active, window level 3"
expect "visible 1, key 0, active 0" state
limited 15 screencapture -x "$out/above-live.png" || true
/usr/bin/open -a TextEdit
wait_log "com.apple.TextEdit is active, window level 0"
expect "level 0" state
limited 15 screencapture -x "$out/below-textedit.png" || true
pkill -x TextEdit || true

say "Cmd+W hides the window and gives the focus back to Live"
open_window
expect "visible 1, key 1, active 1" state
before=$(count "com.ableton.live.fake is active")
window key w 13 command >/dev/null
expect "visible 0" state
wait_log "com.ableton.live.fake is active" $((before + 1))

say "The device's buttons work while the window is closed"
sleep 5
for action in reroll undo reroll; do
  curl -fs -m 20 -w ' (%{time_total} s)\n' -X POST -H 'content-type: application/json' -d "{\"do\":\"$action\"}" "$at/device" | tee "$out/action.txt"
  grep -q '"ok":true' "$out/action.txt" || fail "$action did not work with a closed window"
done

say "Add Knobs, Together, Opposites, Auto Write and Write work while the window is closed"
press() {
  curl -fs -m 30 -w ' (%{time_total} s)\n' -X POST -H 'content-type: application/json' -d "{\"do\":\"$1\"}" "$at/device" | tee "$out/action.txt"
  grep -q '"ok":true' "$out/action.txt" || fail "$1 did not work with a closed window"
}
press knobs
grep -q '"adding":true' "$out/action.txt" || fail "Add Knobs did not start"
sleep 2
for knob in t1/d1/p3 t1/volume; do
  curl -fs -X POST -H 'content-type: application/json' -d "{\"parameter\":\"$knob\"}" http://127.0.0.1:3370/sim/click >/dev/null
  sleep 3
  curl -fs "$at/device/knobs"; echo
done
press knobs
curl -fs "$at/device/knobs" | tee "$out/action.txt"; echo
grep -q '"on":false' "$out/action.txt" || fail "Add Knobs did not stop"
press together
press opposites
press auto
press reroll
press auto
press write
expect "visible 0" state

open_window
expect "visible 1, key 1, active 1" state
test "$(copies)" = 1
# The page has the lanes that the buttons made, and does not think that someone else changed them.
window js "return document.getElementById('notice').textContent" | tee "$out/notice.txt"
if grep -q "Another Curve page" "$out/notice.txt"; then fail "the page and the device's buttons are in each other's way"; fi

say "It keeps its size and place, and quits with Live"
window frame 90 120 760 520 >/dev/null
placed=$(window state | sed 's/.*frame //')
pkill -f "$fake"
until_true is_closed || fail "the window program did not quit with Live"
open_window
wait_log "loaded $at/" 3
expect "frame $placed" state

say "It comes back from a screen that is gone"
window key q 12 command >/dev/null
until_true is_closed || fail "Cmd+Q did not quit"
defaults write app.curve.window "NSWindow Frame Curve" "9000 9000 760 520 8000 8000 1920 1080 "
open_window
wait_log "loaded $at/" 4
state=$(window state)
echo "$state"
case "$state" in *"{{9"[0-9][0-9][0-9]*) fail "the window is off the screen";; esac

say "Without Live, closing the window quits"
window key w 13 command >/dev/null
until_true is_closed || fail "the window program is still running"
say "All checks passed"
