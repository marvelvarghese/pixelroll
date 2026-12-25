#!/bin/bash
# Builds the app, gives a new simulator a library, and does what a person would
# (UITests/). Pictures of every step are in $1, or build/shots.
#   scripts/simulator.sh [folder] [tests, as xcodebuild names them ...]
set -uo pipefail
cd "$(dirname "$0")/.."
shots="${1:-$PWD/build/shots}"; shift || true
mkdir -p "$shots" build
say() { echo "== $(date +%T) $*"; }

say building
xcodebuild build-for-testing -project PixelRoll.xcodeproj -scheme PixelRoll -destination 'generic/platform=iOS Simulator' -derivedDataPath build/derived ARCHS=arm64 CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO > build/build.log 2>&1
code=$?
grep -E "(error|warning): " build/build.log | grep -v "appintentsmetadata\|Metadata extraction\|not stripping binary" | sed "s#$PWD/##" | sort -u | cut -c1-400 | head -150
[ $code = 0 ] || { tail -15 build/build.log; exit $code; }
[ -n "${ONLY_BUILD:-}" ] && exit 0

say "a phone and its library"
runtime="$(xcrun simctl list runtimes -j | python3 -c 'import json,sys; print([r["identifier"] for r in json.load(sys.stdin)["runtimes"] if r["isAvailable"] and r["platform"]=="iOS"][-1])')"
phone="$(xcrun simctl create PixelRoll "com.apple.CoreSimulator.SimDeviceType.iPhone-17" "$runtime")"
trap '[ -n "${server:-}" ] && kill $server; xcrun simctl shutdown "$phone"; xcrun simctl delete "$phone"' EXIT
xcrun simctl boot "$phone" && xcrun simctl bootstatus "$phone" -b > /dev/null
xcrun simctl status_bar "$phone" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3
swiftc -O scripts/library.swift -o build/library 2> build/library.log || { cat build/library.log; exit 1; }
build/library "$PWD/build/library-files" 74
xcrun simctl addmedia "$phone" build/library-files/*
# The phone's question is answered here; the test of the first time takes this back and answers itself.
xcrun simctl privacy "$phone" grant photos app.pixelroll.ios

server=""
case " $* " in *" Together "*)
  say "this repository's server"
  # It makes a video for its scene.
  command -v ffmpeg > /dev/null || HOMEBREW_NO_AUTO_UPDATE=1 brew install -q ffmpeg > "$shots/ffmpeg.log" 2>&1 || { tail -5 "$shots/ffmpeg.log"; exit 1; }
  ( cd ../.. && corepack enable && pnpm install --frozen-lockfile > "$shots/install.log" 2>&1 ) || { tail -20 "$shots/install.log"; exit 1; }
  ( cd ../.. && SCENE=demo PORT=8790 exec node tests/photos-worker/console-stack.mjs > "$shots/server.log" 2>&1 ) &
  server=$!
  for _ in $(seq 60); do curl -fs http://localhost:8790/__test/state > /dev/null && break; sleep 2; done
  curl -fs http://localhost:8790/__test/state > /dev/null || { tail -20 "$shots/server.log"; exit 1; }
esac

say trying
code=0; : > build/test.log
# One after the other, so that the phone can be turned dark in between.
for t in ${@+"$@"} ""; do
  [ -z "$t" ] && [ $# -gt 0 ] && continue
  xcrun simctl ui "$phone" appearance "$([ "$t" = Dark ] && echo dark || echo light)"
  TEST_RUNNER_SHOTS="$shots" xcodebuild test-without-building -project PixelRoll.xcodeproj -scheme PixelRoll -destination "id=$phone" -derivedDataPath build/derived -resultBundlePath "build/run-$$-$t.xcresult" ${t:+"-only-testing:PixelRollUITests/$t"} >> build/test.log 2>&1 || code=$?
done
grep -E "^Test Case .*(passed|failed)|error: |measured|Executed" build/test.log | sed "s#$PWD/##" | sort -u | cut -c1-2500 | head -80
cp build/test.log "$shots/test.log"
xcrun simctl spawn "$phone" log show --last 40m --predicate 'process == "PixelRoll" AND messageType >= 16' --style compact 2>/dev/null | grep -v 'Automation type mismatch\|^Timestamp' | tail -60 > "$shots/faults.log"
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i pixelroll | while read -r f; do cp ~/Library/Logs/DiagnosticReports/"$f" "$shots/"; done
say "what is on the pictures"
swiftc -O scripts/look.swift -o build/look 2> /dev/null && build/look "$shots" > build/look.txt
while read -r l; do echo "$l"; case "$l" in "▣ "*) n="${l#▣ }"; n="${n%%  *}";; *) [ -f "$shots/$n.txt" ] && sed 's/^/     /' "$shots/$n.txt" | grep -v 'scroll bar\|DimmingOverlay' | head -60; echo;; esac; done < build/look.txt
for f in audit frames; do [ -f "$shots/$f.txt" ] && { say "$f"; cat "$shots/$f.txt"; echo; }; done
[ -s "$shots/faults.log" ] && { say faults; cut -c1-300 "$shots/faults.log" | tail -30; }
say "done, $code"
exit $code
