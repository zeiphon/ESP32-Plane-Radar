#!/usr/bin/env bash
# Host tests (no ESP32 needed): web road encoder ↔ firmware road rasterizer.
#   test/host/run_tests.sh [out_dir]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$(mktemp -d)}"
mkdir -p "$OUT"

node "$ROOT/test/host/road_pipeline_test.js" "$OUT/roads.bin"

g++ -std=c++11 -O2 -Wall -Wextra -Werror \
  -I"$ROOT/include" \
  "$ROOT/test/host/road_raster_host.cpp" "$ROOT/src/ui/road_raster.cpp" \
  -o "$OUT/road_raster_host"

read -r -a POINTS < "$OUT/roads.bin.points" || true  # file has no trailing newline
"$OUT/road_raster_host" "$OUT/roads.bin" "$OUT/rot0" 0 "${POINTS[@]}"
"$OUT/road_raster_host" "$OUT/roads.bin" "$OUT/rot37" 37 "${POINTS[@]}"
echo "Host tests passed (images in $OUT)"
