#pragma once

/**
 * On-flash road map file ("/roads.bin" on LittleFS).
 *
 * The web UI builds this in the browser from OpenStreetMap (Overpass API):
 * it projects, simplifies and quantizes the roads, then uploads the result.
 * The device only ever streams it. The encoder lives in web/app.js
 * (encodeRoadFile); keep the two in step.
 *
 * Layout (all little-endian):
 *
 *   FileHeader                       32 bytes
 *   LevelEntry[level_count]          16 bytes each
 *   polyline data for each level, at LevelEntry.offset:
 *     uint16  head = (road_class << 13) | point_count   (point_count >= 2)
 *     int16   x, y  × point_count    (east / north of the file centre,
 *                                     in units of FileHeader.unit_m metres)
 *
 * One level per radar range preset: each holds the roads worth drawing at that
 * zoom (major roads only when zoomed out), simplified to that zoom's pixel
 * size. The device picks the smallest level that covers the visible radius.
 *
 * Projection matches the device: x = Δlon · 111 km · cos(centre lat),
 * y = Δlat · 111 km.
 */

#include <cstddef>
#include <cstdint>

namespace data::roads {

constexpr char kMagic[4] = {'P', 'R', 'R', 'D'};
constexpr uint8_t kVersion = 1;
constexpr uint8_t kMaxLevels = 8;

/** OSM highway classes, most important first. */
enum RoadClass : uint8_t {
  kMotorway = 0,
  kTrunk = 1,
  kPrimary = 2,
  kSecondary = 3,
  kTertiary = 4,
  kResidential = 5,  // also unclassified / living_street
};

constexpr uint16_t kPointCountMask = 0x1FFF;
constexpr int kClassShift = 13;

#pragma pack(push, 1)
struct FileHeader {
  char magic[4];
  uint8_t version;
  uint8_t level_count;
  uint16_t unit_m;
  int32_t center_lat_e7;
  int32_t center_lon_e7;
  uint32_t created_unix;
  uint8_t detail;  // 0 low, 1 medium, 2 high (informational)
  uint8_t reserved[11];
};

struct LevelEntry {
  uint32_t radius_m;
  uint32_t offset;
  uint32_t length;
  uint16_t polyline_count;
  uint8_t max_class;
  uint8_t reserved;
};
#pragma pack(pop)

static_assert(sizeof(FileHeader) == 32, "road file header layout");
static_assert(sizeof(LevelEntry) == 16, "road level entry layout");

}  // namespace data::roads
