#!/bin/bash
# The engine's tests, and of what they say only what went wrong and what was measured.
set -uo pipefail
cd "$(dirname "$0")/../Engine"
swift test > /tmp/engine.log 2>&1
code=$?
grep -E "error:|warning:|failed|measured|Executed|Compiling.*error" /tmp/engine.log | grep -vE '^ +|^ *[0-9]* \|' | sed -E 's/, values: .*//' | sort -u | head -120
[ $code = 0 ] || tail -30 /tmp/engine.log
exit $code
