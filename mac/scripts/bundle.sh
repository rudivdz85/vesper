#!/bin/bash
# Builds the app into mac/build/Vesper.app.
#   bundle.sh            development bundle, signed ad hoc: needs VESPER_REPO and bun on the machine that runs it.
#   bundle.sh --release  self-contained bundle (compiled core, interface, migrations inside), then installed to /Applications.
#                        Signed with the one "Apple Development:" identity in the login keychain. Its Team ID keeps the
#                        designated requirement and the Keychain partition the same across builds, so macOS keeps the
#                        Keychain and calendar permissions. Stops if there is not exactly one such identity.
set -euo pipefail
cd "$(dirname "$0")/.."
RELEASE=0
case "${1:-}" in
  "") ;;
  --release) RELEASE=1 ;;
  *) echo "usage: bundle.sh [--release]" >&2; exit 2 ;;
esac
if [ "$RELEASE" = 1 ]; then
  VESPER_REPO="$(cd .. && pwd)"
else
  : "${VESPER_REPO:?set VESPER_REPO to the repository root}"
fi
# The app icon is compiled by Xcode's actool; without it the app would ship with no icon.
xcrun --find actool >/dev/null 2>&1 || { echo "bundle.sh: xcrun actool not found; install Xcode 26 or later" >&2; exit 1; }
BUN="$(command -v bun)" || { echo "bundle.sh: bun is not on PATH" >&2; exit 1; }

INSTALLED=/Applications/Vesper.app
STAGE=/Applications/.Vesper.app.new
# Replacing a running app would leave its core holding the port, so the owner quits it first. Never killed here.
refuse_if_running() {
  if pgrep -x Vesper >/dev/null; then echo "bundle.sh: Vesper is running; quit Vesper first, then run this again." >&2; exit 1; fi
}
# Only an earlier build of this same app may be replaced.
refuse_if_not_ours() {
  [ -e "$INSTALLED" ] || return 0
  local want have
  want="$(plutil -extract CFBundleIdentifier raw Info.plist)"
  have="$(plutil -extract CFBundleIdentifier raw "$INSTALLED/Contents/Info.plist" 2>/dev/null || true)"
  [ "$have" = "$want" ] || { echo "bundle.sh: $INSTALLED exists and is not $want; not replacing it" >&2; exit 1; }
}
# --- release signing identity (also run by the signing check) ---
release_identity() {
  local n id
  read -r n id < <(security find-identity -v -p codesigning | awk '/^ *[0-9]+\) [0-9A-F]+ "Apple Development:/ { n++; id = $2 } END { print n+0, id }')
  case "$n" in
    1) echo "$id" ;;
    0) echo "bundle.sh: no Apple Development signing identity; create one in Xcode under Settings, Accounts. Not signing ad hoc." >&2; exit 1 ;;
    *) echo "bundle.sh: $n Apple Development signing identities; keep exactly one. Not signing ad hoc." >&2; exit 1 ;;
  esac
}
# --- end release signing identity ---
SIGN_ID=- # ad hoc unless --release
if [ "$RELEASE" = 1 ]; then SIGN_ID="$(release_identity)"; refuse_if_running; refuse_if_not_ours; fi

swift build -c release
BIN="$(swift build -c release --show-bin-path)"

APP=build/Vesper.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN/Vesper" "$APP/Contents/MacOS/Vesper"
cp Info.plist "$APP/Contents/Info.plist"
# Login item that owns Control-Option-Space while Vesper is quit (see Sources/VesperHotKey).
HELPER="$APP/Contents/Library/LoginItems/VesperHotKey.app"
mkdir -p "$HELPER/Contents/MacOS"
cp "$BIN/VesperHotKey" "$HELPER/Contents/MacOS/VesperHotKey"
cp HotKeyInfo.plist "$HELPER/Contents/Info.plist"

# The voice-check models (not in git) travel inside the app, in both modes.
[ -d Models/voice ] || scripts/fetch-models.sh
cp -R Models "$APP/Contents/Resources/Models"

if [ "$RELEASE" = 1 ]; then
  # The app finds vesper-core, ui and drizzle in Resources and needs no launch.json (see AppDelegate.setUp).
  RES="$PWD/$APP/Contents/Resources"
  (cd "$VESPER_REPO/ui" && "$BUN" run build)
  # No .env or bunfig.toml from whatever folder the app starts in: the core takes its config only from the app.
  (cd "$VESPER_REPO/core" && "$BUN" build --compile --target=bun-darwin-arm64 --no-compile-autoload-dotenv --no-compile-autoload-bunfig src/main.ts --outfile "$RES/vesper-core")
  cp -R "$VESPER_REPO/ui/dist" "$RES/ui"
  cp -R "$VESPER_REPO/core/drizzle" "$RES/drizzle"
else
  # An app started by `open` has no shell environment: leave the repo and bun paths in the bundle.
  RECORD="$APP/Contents/Resources/launch.json"
  plutil -create xml1 "$RECORD"
  plutil -insert repo -string "$VESPER_REPO" "$RECORD"
  plutil -insert bun -string "$BUN" "$RECORD"
  plutil -convert json "$RECORD"
fi

# The app icon: Assets.car for macOS 26's own rendering, Vesper.icns for older systems. Info.plist names both.
actool_plist="$(mktemp)" # actool insists on writing its Info.plist keys; Info.plist already has them
actool_log="$(xcrun actool --output-format human-readable-text --notices --warnings --output-partial-info-plist "$actool_plist" \
  --app-icon Vesper --enable-on-demand-resources NO --development-region en --target-device mac \
  --minimum-deployment-target 14.0 --platform macosx --compile "$APP/Contents/Resources" "$VESPER_REPO/brand/app-icon/Vesper.icon" 2>&1)" \
  || { rm -f "$actool_plist"; printf '%s\n' "$actool_log" >&2; echo "bundle.sh: actool could not compile the app icon" >&2; exit 1; }
rm -f "$actool_plist"
# An actool that doesn't know .icon files (before Xcode 26) can exit 0 having written nothing.
[ -f "$APP/Contents/Resources/Assets.car" ] && [ -f "$APP/Contents/Resources/Vesper.icns" ] \
  || { echo "bundle.sh: actool did not compile the app icon; it needs Xcode 26 or later" >&2; exit 1; }

codesign --force --deep -s "$SIGN_ID" "$APP"
echo "built $APP"

if [ "$RELEASE" = 1 ]; then
  # Copy and verify beside the target first, so a failed copy never costs the working app.
  trap 'rm -rf "$STAGE"' EXIT
  rm -rf "$STAGE"
  ditto "$APP" "$STAGE"
  codesign --verify --deep --strict "$STAGE"
  refuse_if_running; refuse_if_not_ours
  rm -rf "$INSTALLED"
  mv "$STAGE" "$INSTALLED"
  echo "installed $INSTALLED"
fi
