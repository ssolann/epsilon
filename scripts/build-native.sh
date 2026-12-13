#!/usr/bin/env bash
# scripts/build-native.sh: build epsilon-capture for arm64 and x86_64, lipo, copy into src/ui/assets.
set -euo pipefail
cd "$(dirname "$0")/../native/capture"

for arch in arm64 x86_64; do
    swift build -c release --arch "$arch" --scratch-path ".build/$arch" 2>&1 | tail -20
done
ARM=$(find .build/arm64 -type f -perm +111 -name epsilon-capture | head -1)
X86=$(find .build/x86_64 -type f -perm +111 -name epsilon-capture | head -1)
test -n "$ARM" && test -n "$X86"

OUT=../../src/ui/assets/epsilon-capture
lipo -create "$ARM" "$X86" -output "$OUT"
chmod +x "$OUT"
lipo -info "$OUT"
ls -la "$OUT"
