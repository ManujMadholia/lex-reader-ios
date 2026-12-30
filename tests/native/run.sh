#!/bin/bash
# Compiles LexDrive.swift for the Mac and runs it against the stand-in Drive server. run.sh <temp folder>
# Leaves the result in <temp folder>/drive-test.exit.
T="$1"; rm -f "$T/drive-test.exit"
node tests/fake-drive.mjs & SERVER=$!
swiftc -o "$T/drive-test" ios/App/App/LexDrive.swift tests/native/main.swift && "$T/drive-test"
RC=$?
kill $SERVER
echo $RC > "$T/drive-test.exit"
