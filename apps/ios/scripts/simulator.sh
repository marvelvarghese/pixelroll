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
grep -E "(error|warning): " build/build.log | grep -v "appintentsmetadata\|Metadata extraction" | sed "s#$PWD/##" | sort -u | cut -c1-400 | head -150
[ $code = 0 ] || { tail -15 build/build.log; exit $code; }
[ -n "${ONLY_BUILD:-}" ] && exit 0

say "a phone and its library"
runtime="$(xcrun simctl list runtimes -j | python3 -c 'import json,sys; print([r["identifier"] for r in json.load(sys.stdin)["runtimes"] if r["isAvailable"] and r["platform"]=="iOS"][-1])')"
phone="$(xcrun simctl create PixelRoll "com.apple.CoreSimulator.SimDeviceType.iPhone-17" "$runtime")"
trap 'xcrun simctl shutdown "$phone"; xcrun simctl delete "$phone"' EXIT
xcrun simctl boot "$phone" && xcrun simctl bootstatus "$phone" -b > /dev/null
xcrun simctl status_bar "$phone" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3
swiftc -O scripts/library.swift -o build/library 2> build/library.log || { cat build/library.log; exit 1; }
build/library "$PWD/build/library-files" 74
xcrun simctl addmedia "$phone" build/library-files/*

say trying
only=(); for t in "$@"; do only+=("-only-testing:PixelRollUITests/$t"); done
TEST_RUNNER_SHOTS="$shots" xcodebuild test-without-building -project PixelRoll.xcodeproj -scheme PixelRoll -destination "id=$phone" -derivedDataPath build/derived -resultBundlePath "build/run-$$.xcresult" ${only[@]+"${only[@]}"} > build/test.log 2>&1
code=$?
grep -E "^Test Case .*(passed|failed)|error: |measured|Executed" build/test.log | sed "s#$PWD/##" | sort -u | head -80
cp build/test.log "$shots/test.log"
xcrun simctl spawn "$phone" log show --last 40m --predicate 'process == "PixelRoll" AND messageType >= 16' --style compact 2>/dev/null | tail -60 > "$shots/faults.log"
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i pixelroll | while read -r f; do cp ~/Library/Logs/DiagnosticReports/"$f" "$shots/"; done
say "done, $code"
exit $code
