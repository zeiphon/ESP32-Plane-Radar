#pragma once

/**
 * Road map file on the LittleFS data partition ("spiffs" in the partition
 * table). Written once per download by the web UI; read by ui/road_layer.
 *
 * The partition is mounted at boot but only formatted on the first upload, so
 * devices that never use roads don't pay for a format.
 */

#include <cstddef>
#include <cstdint>

#include "data/road_format.h"

namespace services::roads {

constexpr char kRoadFilePath[] = "/roads.bin";

struct Info {
  bool present = false;
  size_t bytes = 0;
  double center_lat = 0.0;
  double center_lon = 0.0;
  uint16_t unit_m = 10;
  uint32_t created_unix = 0;
  uint8_t detail = 0;
  uint8_t level_count = 0;
  data::roads::LevelEntry levels[data::roads::kMaxLevels] = {};
};

/** Mount LittleFS (without formatting) and read the file header if present. */
void init();

bool fsMounted();
size_t fsTotalBytes();
size_t fsUsedBytes();

const Info& info();
/** Bumps whenever the road file is replaced or removed. */
uint32_t revision();

/** Delete the road file. */
bool remove();

/**
 * Streaming upload: begin (removes the old file to make room), write chunks,
 * then end (validates and installs it). On failure, `error` says why.
 */
bool uploadBegin(size_t expected_bytes, const char** error);
bool uploadWrite(const uint8_t* data, size_t len);
bool uploadEnd(const char** error);
void uploadAbort();

}  // namespace services::roads
