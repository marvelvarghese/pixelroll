#!/bin/bash
# The engine's tests, and of what they say only what went wrong and what was measured.
set -uo pipefail
cd "$(dirname "$0")/../Engine"
swift test > /tmp/engine.log 2>&1 &
tests=$!
# One that never ends says which it is.
( sleep "${LONGEST:-480}"; echo "error: it did not end: $(grep "started" /tmp/engine.log | tail -1)" >> /tmp/engine.log; pkill -P $tests; kill $tests ) 2> /dev/null &
wait $tests
code=$?
grep -E "error:|warning:|failed|measured|Executed|Compiling.*error" /tmp/engine.log | grep -vE '^ +|^ *[0-9]* \|' | sed -E 's/, values: .*//' | sort -u | head -120
[ $code = 0 ] || tail -30 /tmp/engine.log
exit $code
