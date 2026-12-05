#pragma once

/**
 * Road raster: draws a level of the road file into a 2-bit-per-pixel mask
 * (0 = empty, 1 = minor, 2 = medium, 3 = major road), clipped to the radar's
 * outer ring. The mask is 14.4 KB for 240×240, small enough to keep cached;
 * re-rasterising only happens when range, rotation, location or data change.
 *
 * Portable C++ (no Arduino), so it can be unit-tested on a PC.
 */

#include <cstddef>
#include <cstdint>

namespace ui::roads {

constexpr int kMaskSide = 240;
constexpr size_t kMaskBytes = static_cast<size_t>(kMaskSide) * kMaskSide / 4;

enum class Width : uint8_t { kThin = 0, kBoldMajor = 1, kBoldAll = 2 };

struct RasterParams {
  /** Screen centre and clip radius (px). */
  float center_x = 120.0f;
  float center_y = 120.0f;
  float clip_radius = 107.0f;
  /** File centre relative to the radar centre (km). */
  float offset_east_km = 0.0f;
  float offset_north_km = 0.0f;
  /** File coordinate unit in km (unit_m / 1000). */
  float unit_km = 0.01f;
  /** Map rotation (see ui/radar_projection.h). */
  float rot_sin = 0.0f;
  float rot_cos = 1.0f;
  float px_per_km = 1.0f;
  Width width = Width::kBoldMajor;
};

/** Pulls bytes from wherever the level lives (file, memory). */
class ByteSource {
 public:
  virtual ~ByteSource() = default;
  /** Read up to n bytes; returns the count read (0 at end / error). */
  virtual size_t read(uint8_t* dst, size_t n) = 0;
};

/** Mask value (1..3) for an OSM road class (0 = motorway … 5 = residential). */
uint8_t maskValueForClass(uint8_t road_class);

inline uint8_t maskGet(const uint8_t* mask, int x, int y) {
  const size_t idx = static_cast<size_t>(y) * kMaskSide + static_cast<size_t>(x);
  return (mask[idx >> 2] >> ((idx & 3) * 2)) & 0x3;
}

/** Draw one segment (screen px) into the mask, keeping the higher value. */
void rasterSegment(uint8_t* mask, const RasterParams& p, float x0, float y0,
                   float x1, float y1, uint8_t value, bool thick);

struct RasterStats {
  uint32_t polylines = 0;
  uint32_t points = 0;
  bool truncated = false;  // ran out of bytes mid-polyline (corrupt file)
};

/**
 * Stream `length` bytes of polyline data (one level) from `src` into `mask`.
 * The mask is not cleared first.
 */
RasterStats rasterLevel(uint8_t* mask, const RasterParams& p, ByteSource& src,
                        uint32_t length, uint16_t polyline_count);

}  // namespace ui::roads
