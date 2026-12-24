#!/bin/bash
# Build "Stupid Simple Financials.app" (Apple silicon + Intel) into mac/build/.
#   ./mac/build-app.sh             build the app
#   ./mac/build-app.sh --install   also copy it to /Applications
#   ./mac/build-app.sh --dmg       also make the disk image people download
#
# The app carries its own Node and its own copy of server/ and public/, so
# nothing else has to be installed. The first build downloads Node from
# nodejs.org into mac/build/ and checks it against the checksums below.
#
# To sign for other people's Macs, set these (docs/RELEASING.md says how):
#   SSF_SIGN_ID="Developer ID Application: …"   sign with that certificate
#   SSF_NOTARY_PROFILE="…"                      and have Apple notarize the --dmg
set -euo pipefail
cd "$(dirname "$0")"
NAME="Stupid Simple Financials"
APP="build/$NAME.app"
VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' ../package.json)"
SIGN_ID="${SSF_SIGN_ID:--}"

# Node, pinned. To move to a newer one, change all three together; the
# checksums are in https://nodejs.org/dist/v<version>/SHASUMS256.txt
NODE_VERSION="24.24.0"
NODE_SHA_arm64="a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14"
NODE_SHA_x64="584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272"
NODE_DIR="build/node-$NODE_VERSION"

fetch_node() {
  local arch=$1 sha=$2 file="node-v$NODE_VERSION-darwin-$1.tar.gz"
  if [ ! -f "$NODE_DIR/$file" ]; then
    echo "Downloading Node $NODE_VERSION ($arch) from nodejs.org…"
    curl -fsS --retry 2 -o "$NODE_DIR/$file.part" "https://nodejs.org/dist/v$NODE_VERSION/$file"
    mv "$NODE_DIR/$file.part" "$NODE_DIR/$file"
  fi
  if ! echo "$sha  $NODE_DIR/$file" | shasum -a 256 -c - >/dev/null 2>&1; then
    echo "$file does not match its checksum, so it was not used. Delete it and build again." >&2
    exit 1
  fi
  mkdir -p "$NODE_DIR/$arch"
  tar -xzf "$NODE_DIR/$file" -C "$NODE_DIR/$arch" --strip-components 1 \
    "node-v$NODE_VERSION-darwin-$arch/bin/node" "node-v$NODE_VERSION-darwin-$arch/LICENSE"
}
if [ ! -x "$NODE_DIR/node" ]; then
  mkdir -p "$NODE_DIR"
  fetch_node arm64 "$NODE_SHA_arm64"
  fetch_node x64 "$NODE_SHA_x64"
  lipo -create "$NODE_DIR/arm64/bin/node" "$NODE_DIR/x64/bin/node" -output "$NODE_DIR/node"
fi

echo "Compiling…"
swift build -c release --arch arm64 --arch x86_64 >/dev/null
BIN="$(swift build -c release --arch arm64 --arch x86_64 --show-bin-path)/StupidSimpleFinancials"

echo "Assembling $APP ($VERSION)"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Helpers" "$APP/Contents/Resources/app"
cp "$BIN" "$APP/Contents/MacOS/StupidSimpleFinancials"
# Without the debugging symbols, which name the folder it was built in.
strip -Sx "$APP/Contents/MacOS/StupidSimpleFinancials"
cp "$NODE_DIR/node" "$APP/Contents/Helpers/node"
cp "$NODE_DIR/arm64/LICENSE" "$APP/Contents/Resources/Node LICENSE.txt"
cp Info.plist "$APP/Contents/Info.plist"
# One version number, in package.json.
plutil -replace CFBundleShortVersionString -string "$VERSION" "$APP/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$VERSION" "$APP/Contents/Info.plist"
# The app itself: the same server and page as `npm start`. No dependencies to install.
cp -R ../server ../public ../package.json ../LICENSE "$APP/Contents/Resources/app/"

# The icon, from AppIcon.svg (the same artwork as public/icon.svg).
ICONSET="$(mktemp -d)/AppIcon.iconset"
mkdir -p "$ICONSET"
for size in 16 32 128 256 512; do
  sips -s format png -z $size $size AppIcon.svg --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  sips -s format png -z $((size * 2)) $((size * 2)) AppIcon.svg --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"

# Inside out: Node first, then the app around it. Node compiles JavaScript as
# it runs, which macOS only allows with these permissions; Node's own signature
# also asks for one (get-task-allow) that Apple refuses to notarize.
SIGN=(codesign --force --sign "$SIGN_ID" --options runtime)
if [ "$SIGN_ID" != "-" ]; then SIGN+=(--timestamp); fi
"${SIGN[@]}" --entitlements node.entitlements "$APP/Contents/Helpers/node" 2>/dev/null
"${SIGN[@]}" "$APP" 2>/dev/null
codesign --verify --deep --strict "$APP"

case "${1:-}" in
  --install)
    rm -rf "/Applications/$NAME.app"
    cp -R "$APP" /Applications/
    echo "Installed: /Applications/$NAME.app" ;;
  --dmg)
    DMG="build/Stupid-Simple-Financials-$VERSION.dmg"
    STAGE="$(mktemp -d)"
    cp -R "$APP" "$STAGE/"
    ln -s /Applications "$STAGE/Applications"
    rm -f "$DMG"
    hdiutil create -quiet -volname "$NAME" -srcfolder "$STAGE" -format UDZO "$DMG"
    rm -rf "$STAGE"
    if [ "$SIGN_ID" != "-" ]; then
      codesign --force --sign "$SIGN_ID" --timestamp "$DMG"
      if [ -n "${SSF_NOTARY_PROFILE:-}" ]; then
        echo "Sending it to Apple to be notarized (a few minutes)…"
        xcrun notarytool submit "$DMG" --keychain-profile "$SSF_NOTARY_PROFILE" --wait
        xcrun stapler staple "$DMG"
      fi
    else
      echo "Not signed with a Developer ID: macOS will ask people to allow it (docs/INSTALL.md)."
    fi
    (cd build && shasum -a 256 "$(basename "$DMG")" > "$(basename "$DMG").sha256")
    echo "Made: mac/$DMG" ;;
esac
echo "Done: mac/$APP"
