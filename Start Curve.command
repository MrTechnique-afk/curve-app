#!/bin/bash
# Double-click this file on a Mac to start Curve.
cd "$(dirname "$0")" || exit 1

new_enough() {
  [ -x "$1" ] && "$1" -e 'process.exit(parseInt(process.versions.node, 10) >= 18 ? 0 : 1)' >/dev/null 2>&1
}

# A double-clicked file does not always get the PATH set up in Terminal, so look in the usual places.
find_node() {
  local candidate
  for candidate in \
    "$(command -v node 2>/dev/null)" \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    /opt/homebrew/opt/node*/bin/node \
    /usr/local/opt/node*/bin/node \
    /opt/local/bin/node \
    "$HOME/.volta/bin/node" \
    "${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin/node \
    "$HOME/Library/Application Support/fnm/node-versions"/*/installation/bin/node \
    "$HOME/.local/share/fnm/node-versions"/*/installation/bin/node \
    "$HOME/.asdf/installs/nodejs"/*/bin/node
  do
    if new_enough "$candidate"; then
      echo "$candidate"
      return 0
    fi
  done
  # Live Suite contains a copy of Node inside Max for Live.
  while IFS= read -r candidate; do
    if new_enough "$candidate"; then
      echo "$candidate"
      return 0
    fi
  done < <(find /Applications/Ableton*.app/Contents/App-Resources/Max -type f -name node -path '*Node for Max*' 2>/dev/null)
  return 1
}

if [ ! -f server.mjs ] || [ ! -f device/launch.mjs ]; then
  echo "Some Curve files are missing."
  echo "Keep this file in the Curve folder, together with everything else that came in it."
  read -n 1 -s -r -p "Press any key to close."
  exit 1
fi

if ! NODE="$(find_node)"; then
  echo "Curve needs Node.js, version 18 or later, and it was not found on this Mac."
  echo
  echo "1. Go to https://nodejs.org and download the LTS version for macOS."
  echo "2. Open the downloaded file and follow the steps."
  echo "3. Double-click \"Start Curve.command\" again."
  echo
  echo "Or use the Curve device in Ableton Live, which does not need Node.js."
  read -n 1 -s -r -p "Press any key to close."
  exit 1
fi

"$NODE" device/launch.mjs
status=$?
if [ $status -ne 0 ]; then
  echo
  echo "Curve stopped because of the problem shown above."
  read -n 1 -s -r -p "Press any key to close."
fi
exit $status
