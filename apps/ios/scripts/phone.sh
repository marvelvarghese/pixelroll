#!/bin/bash
# Puts the app on one's own iPhone, signed with a free Apple account.
#   scripts/phone.sh check                 # only builds it for a phone, and signs nothing
#   TEAM=ABCDE12345 PHONE=<udid> scripts/phone.sh
# A free account signs no app group and few app ids, so this one goes without the
# extension that uploads while the app is closed. It is a release build: no hook of
# the tests is in it. It signs in to PixelRoll's test server, which mails nobody a
# code but shows it: anybody who knows an address can sign in with it there. So the
# app is told that it is a trial (PIXELROLL_TRIAL), and then has no backup and
# frees no space; no photo leaves the phone. Another server: SERVER=https://… (and
# WEB=, its page), which gets no trial and must send its codes by email.
# After 7 days the phone does not open it any more; the same again renews it.
set -euo pipefail
cd "$(dirname "$0")/.."
id="${BUNDLE:-app.pixelroll.trial}"
project=PixelRollPhone.xcodeproj
trap 'rm -rf "$project"' EXIT
rm -rf "$project"; cp -R PixelRoll.xcodeproj "$project"
python3 - "$project" <<'P'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
f = p / "project.pbxproj"
s = f.read_text()
for line in ("\t\t\t\t50000000000000000000001B /* embed */,\n", "\t\t\t\t50000000000000000000001C /* needs PixelRoll */,\n"):
    assert s.count(line) == 1, line
    s = s.replace(line, "")
s = s.replace("CODE_SIGN_ENTITLEMENTS = Config/PixelRoll.entitlements;", 'CODE_SIGN_ENTITLEMENTS = "";')
f.write_text(s)
for x in p.glob("xcshareddata/xcschemes/*"): x.write_text(x.read_text().replace("container:PixelRoll.xcodeproj", "container:" + p.name))
P
mkdir -p build
stage=https://pixelroll-api-edge-stage.cookpool.workers.dev
server="${SERVER:-$stage}"; web="${WEB:-}"; trial=""
[ "$server" != "$stage" ] || { trial=YES; web=https://pixelroll-web-console-next-stage.cookpool.workers.dev; }
how=(CODE_SIGNING_ALLOWED=NO)
[ "${1:-}" = check ] || how=(-allowProvisioningUpdates "DEVELOPMENT_TEAM=${TEAM:?the ten letters of the team}")
xcodebuild build -project "$project" -scheme PixelRoll -configuration Release -destination 'generic/platform=iOS' -derivedDataPath build/phone \
  "${how[@]}" PRODUCT_BUNDLE_IDENTIFIER="$id" PIXELROLL_SERVER="$server" PIXELROLL_WEB="$web" PIXELROLL_TRIAL="$trial" > build/phone.log 2>&1 || { grep -E "error: " build/phone.log | sort -u | head -40; tail -5 build/phone.log; exit 1; }
app=build/phone/Build/Products/Release-iphoneos/PixelRoll.app
[ -d "$app" ] && [ ! -e "$app/Extensions" ] && echo "built: $app, $(du -sh "$app" | cut -f1)"
says() { /usr/libexec/PlistBuddy -c "Print :$1" "$app/Info.plist"; }
[ "$(says PixelRollServer)" = "$server" ] && [ "$(says PixelRollTrial)" = "$trial" ] || { echo "it does not know its server"; exit 1; }
[ "${1:-}" = check ] && exit 0
xcrun devicectl device install app --device "${PHONE:?the phone, as devicectl list devices names it}" "$app"
