#!/bin/bash
# Builds the app, gives a new simulator a library, and does what a person would
# (UITests/). Pictures of every step are in $1, or build/shots.
#   scripts/simulator.sh [folder] [tests, as xcodebuild names them ...]
set -uo pipefail
cd "$(dirname "$0")/.."
shots="${1:-$PWD/build/shots}"; shift || true
mkdir -p "$shots" build
say() { echo "== $(date +%T) $*"; }

# The phone starts while the app is built: its first start takes minutes on a small machine.
if [ -z "${ONLY_BUILD:-}" ]; then
  say "a new phone"
  runtime="$(xcrun simctl list runtimes -j | python3 -c 'import json,sys; print([r["identifier"] for r in json.load(sys.stdin)["runtimes"] if r["isAvailable"] and r["platform"]=="iOS"][-1])')"
  phone="$(xcrun simctl create PixelRoll "com.apple.CoreSimulator.SimDeviceType.iPhone-17" "$runtime")"
  server=""
  trap '[ -n "$server" ] && kill $server 2> /dev/null; xcrun simctl shutdown "$phone"; xcrun simctl delete "$phone"' EXIT
  xcrun simctl boot "$phone"
fi

say building
xcodebuild build-for-testing -project PixelRoll.xcodeproj -scheme PixelRoll -destination 'generic/platform=iOS Simulator' -derivedDataPath build/derived ARCHS=arm64 CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO > build/build.log 2>&1
code=$?
grep -E "(error|warning): " build/build.log | grep -v "appintentsmetadata\|Metadata extraction\|not stripping binary" | sed "s#$PWD/##" | sort -u | cut -c1-400 | head -150
[ $code = 0 ] || { tail -15 build/build.log; exit $code; }
[ -n "${ONLY_BUILD:-}" ] && exit 0

say "its library"
xcrun simctl bootstatus "$phone" -b > /dev/null
say "it has started"
xcrun simctl status_bar "$phone" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3
swiftc -O scripts/library.swift -o build/library 2> build/library.log || { cat build/library.log; exit 1; }
build/library "$PWD/build/library-files" 74 2> /dev/null
xcrun simctl addmedia "$phone" build/library-files/*
# The phone's question is answered here; the test of the first time takes this back and answers itself.
xcrun simctl privacy "$phone" grant photos app.pixelroll.ios

# This repository's own server, for the tests that need one.
serve() {
  say "this repository's server"
  # It makes a video for its scene. Newer versions of ffmpeg want to be told the colours a film may have.
  command -v ffmpeg > /dev/null || HOMEBREW_NO_AUTO_UPDATE=1 brew install -q ffmpeg > "$shots/ffmpeg.log" 2>&1 || { tail -5 "$shots/ffmpeg.log"; return 1; }
  mkdir -p build/bin
  printf '#!/bin/bash\nn=$#; exec %q "${@:1:n-1}" -pix_fmt yuv420p "${!n}"\n' "$(command -v ffmpeg)" > build/bin/ffmpeg && chmod +x build/bin/ffmpeg
  ( cd ../.. && corepack enable && pnpm install --frozen-lockfile > "$shots/install.log" 2>&1 ) || { tail -20 "$shots/install.log"; return 1; }
  ( path="$PWD/build/bin:$PATH"; cd ../.. && PATH="$path" SCENE=demo PORT=8790 exec node tests/photos-worker/console-stack.mjs > "$shots/server.log" 2>&1 ) &
  server=$!
  for _ in $(seq 90); do curl -fs http://localhost:8790/__test/state > /dev/null && return 0; kill -0 $server 2> /dev/null || break; sleep 2; done
  server=""; head -c 3000 "$shots/server.log"; return 1
}

say trying
code=0; : > build/test.log
# One after the other, so that the phone can be turned dark in between.
for t in ${@+"$@"} ""; do
  [ -z "$t" ] && [ $# -gt 0 ] && continue
  [ "$t" = Together ] && { serve || { code=1; continue; }; }
  [ "$t" = Many ] && { build/library "$PWD/build/library-small" 540 small 2> /dev/null; xcrun simctl addmedia "$phone" build/library-small/*; }
  xcrun simctl ui "$phone" appearance "$([ "$t" = Dark ] && echo dark || echo light)"
  xcrun simctl spawn "$phone" defaults write com.apple.Accessibility ReduceMotionEnabled -bool "$([ "$t" = Still ] && echo true || echo false)"
  say "${t:-everything}"
  TEST_RUNNER_SHOTS="$shots" xcodebuild test-without-building -project PixelRoll.xcodeproj -scheme PixelRoll -destination "id=$phone" -derivedDataPath build/derived -resultBundlePath "build/run-$$-$t.xcresult" ${t:+"-only-testing:PixelRollUITests/$t"} >> build/test.log 2>&1 || code=$?
done
grep -E "^Test Case .*(passed|failed)|error: |measured" build/test.log | sed "s#$PWD/##" | sort -u | cut -c1-2500 | head -80
cp build/test.log "$shots/test.log"
xcrun simctl spawn "$phone" log show --last 60m --predicate 'process == "PixelRoll" AND messageType >= 16' --style compact 2>/dev/null | grep -v 'Automation type mismatch\|^Timestamp\|Code=3303' | tail -60 > "$shots/faults.log"
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i pixelroll | while read -r f; do cp ~/Library/Logs/DiagnosticReports/"$f" "$shots/"; python3 - "$shots/$f" <<'P'
import json, sys
head, body = open(sys.argv[1]).read().split("\n", 1); d = json.loads(body); n = d.get("faultingThread", 0)
print("it crashed:", d.get("exception"), d.get("asi"), d.get("lastExceptionBacktrace") and "an exception")
for f in (d.get("lastExceptionBacktrace") or d["threads"][n]["frames"])[:25]: print("  ", d["usedImages"][f["imageIndex"]].get("name"), f.get("symbol"), f.get("sourceFile"), f.get("sourceLine"))
P
done
say "what is on the pictures"
swiftc -O scripts/look.swift -o build/look 2> /dev/null && build/look "$shots" > build/look.txt 2> /dev/null
while read -r l; do echo "$l"; case "$l" in "▣ "*) n="${l#▣ }"; n="${n%%  *}";; *) [ -f "$shots/$n.txt" ] && sed 's/^/     /' "$shots/$n.txt" | grep -v 'scroll bar\|DimmingOverlay' | head -60; echo;; esac; done < build/look.txt
for f in audit frames zoom; do [ -f "$shots/$f.txt" ] && { say "$f"; cat "$shots/$f.txt"; echo; }; done
[ -f "$shots/server.log" ] && { say "what the server said"; grep -v '"level":"info"' "$shots/server.log" | cut -c1-600 | tail -20; grep -o '"route":"[^"]*"' "$shots/server.log" | sort | uniq -c; }
say "what the app said"
xcrun simctl spawn "$phone" log show --last 90m --predicate 'subsystem == "app.pixelroll.ios"' --style compact 2> /dev/null | cut -c1-900 | grep -v ^Timestamp | head -12
[ -s "$shots/faults.log" ] && { say faults; cut -c1-700 "$shots/faults.log" | grep -v 'animationDidStop\|HapticPattern\|SystemGestureGate\|app_launch_measurement' | tail -30; }
say "done, $code"
exit $code
