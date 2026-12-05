#include "ui/road_raster.h"

#include <cmath>
#include <cstdlib>

#include "data/road_format.h"

namespace ui::roads {

namespace {

inline void plot(uint8_t* mask, int x, int y, uint8_t value, int cx, int cy,
                 int r_sq) {
  if (x < 0 || y < 0 || x >= kMaskSide || y >= kMaskSide) {
    return;
  }
  const int dx = x - cx;
  const int dy = y - cy;
  if (dx * dx + dy * dy > r_sq) {
    return;
  }
  const size_t idx = static_cast<size_t>(y) * kMaskSide + static_cast<size_t>(x);
  const int shift = static_cast<int>(idx & 3) * 2;
  uint8_t& cell = mask[idx >> 2];
  const uint8_t current = (cell >> shift) & 0x3;
  if (value > current) {
    cell = static_cast<uint8_t>((cell & ~(0x3 << shift)) | (value << shift));
  }
}

/**
 * Clip the segment to the circle (cx, cy, r). Returns false when it misses.
 * Works in float so long off-screen roads never get walked pixel by pixel.
 */
bool clipToCircle(float cx, float cy, float r, float* x0, float* y0, float* x1,
                  float* y1) {
  const float fx = *x0 - cx;
  const float fy = *y0 - cy;
  const float dx = *x1 - *x0;
  const float dy = *y1 - *y0;
  const float r_sq = r * r;
  const float c = fx * fx + fy * fy - r_sq;
  const float ex = *x1 - cx;
  const float ey = *y1 - cy;
  const bool in0 = c <= 0.0f;
  const bool in1 = ex * ex + ey * ey <= r_sq;
  if (in0 && in1) {
    return true;
  }
  const float a = dx * dx + dy * dy;
  if (a < 1e-6f) {
    return false;
  }
  const float b = 2.0f * (fx * dx + fy * dy);
  const float disc = b * b - 4.0f * a * c;
  if (disc < 0.0f) {
    return false;
  }
  const float sq = sqrtf(disc);
  float t_enter = (-b - sq) / (2.0f * a);
  float t_exit = (-b + sq) / (2.0f * a);
  if (t_enter < 0.0f) t_enter = 0.0f;
  if (t_exit > 1.0f) t_exit = 1.0f;
  if (t_enter > t_exit) {
    return false;
  }
  const float sx = *x0;
  const float sy = *y0;
  *x0 = sx + dx * t_enter;
  *y0 = sy + dy * t_enter;
  *x1 = sx + dx * t_exit;
  *y1 = sy + dy * t_exit;
  return true;
}

/** Buffered little-endian reader over a ByteSource, bounded by `remaining`. */
class LevelReader {
 public:
  LevelReader(ByteSource& src, uint32_t length) : src_(src), remaining_(length) {}

  bool readU16(uint16_t* out) {
    uint8_t b[2];
    if (!readBytes(b, 2)) return false;
    *out = static_cast<uint16_t>(b[0] | (b[1] << 8));
    return true;
  }

  bool readI16(int16_t* out) {
    uint16_t v = 0;
    if (!readU16(&v)) return false;
    *out = static_cast<int16_t>(v);
    return true;
  }

 private:
  bool readBytes(uint8_t* dst, size_t n) {
    for (size_t i = 0; i < n; ++i) {
      if (pos_ >= len_ && !refill()) {
        return false;
      }
      dst[i] = buf_[pos_++];
    }
    return true;
  }

  bool refill() {
    if (remaining_ == 0) {
      return false;
    }
    const size_t want = remaining_ < sizeof(buf_) ? remaining_ : sizeof(buf_);
    const size_t got = src_.read(buf_, want);
    if (got == 0) {
      remaining_ = 0;
      return false;
    }
    remaining_ -= static_cast<uint32_t>(got);
    pos_ = 0;
    len_ = got;
    return true;
  }

  ByteSource& src_;
  uint32_t remaining_;
  uint8_t buf_[512];
  size_t pos_ = 0;
  size_t len_ = 0;
};

}  // namespace

uint8_t maskValueForClass(uint8_t road_class) {
  if (road_class <= data::roads::kTrunk) return 3;
  if (road_class <= data::roads::kSecondary) return 2;
  return 1;
}

void rasterSegment(uint8_t* mask, const RasterParams& p, float x0, float y0,
                   float x1, float y1, uint8_t value, bool thick) {
  if (!clipToCircle(p.center_x, p.center_y, p.clip_radius, &x0, &y0, &x1, &y1)) {
    return;
  }
  const int cx = static_cast<int>(lroundf(p.center_x));
  const int cy = static_cast<int>(lroundf(p.center_y));
  const int r = static_cast<int>(p.clip_radius);
  const int r_sq = r * r;

  int ix0 = static_cast<int>(lroundf(x0));
  int iy0 = static_cast<int>(lroundf(y0));
  const int ix1 = static_cast<int>(lroundf(x1));
  const int iy1 = static_cast<int>(lroundf(y1));

  // Bresenham.
  const int dx = std::abs(ix1 - ix0);
  const int dy = -std::abs(iy1 - iy0);
  const int sx = ix0 < ix1 ? 1 : -1;
  const int sy = iy0 < iy1 ? 1 : -1;
  const bool steep = -dy > dx;
  int err = dx + dy;
  for (int guard = 0; guard < 2 * kMaskSide + 4; ++guard) {
    plot(mask, ix0, iy0, value, cx, cy, r_sq);
    if (thick) {
      // Widen across the line's minor axis.
      if (steep) {
        plot(mask, ix0 + 1, iy0, value, cx, cy, r_sq);
      } else {
        plot(mask, ix0, iy0 + 1, value, cx, cy, r_sq);
      }
    }
    if (ix0 == ix1 && iy0 == iy1) {
      break;
    }
    const int e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      ix0 += sx;
    }
    if (e2 <= dx) {
      err += dx;
      iy0 += sy;
    }
  }
}

RasterStats rasterLevel(uint8_t* mask, const RasterParams& p, ByteSource& src,
                        uint32_t length, uint16_t polyline_count) {
  RasterStats stats;
  LevelReader reader(src, length);

  auto project = [&p](int16_t qx, int16_t qy, float* sx, float* sy) {
    const float east = p.offset_east_km + static_cast<float>(qx) * p.unit_km;
    const float north = p.offset_north_km + static_cast<float>(qy) * p.unit_km;
    const float right = east * p.rot_cos - north * p.rot_sin;
    const float up = east * p.rot_sin + north * p.rot_cos;
    *sx = p.center_x + right * p.px_per_km;
    *sy = p.center_y - up * p.px_per_km;
  };

  for (uint16_t line = 0; line < polyline_count; ++line) {
    uint16_t head = 0;
    if (!reader.readU16(&head)) {
      stats.truncated = true;  // fewer polylines than the level table claims
      break;
    }
    const uint8_t road_class =
        static_cast<uint8_t>(head >> data::roads::kClassShift);
    const uint16_t count = head & data::roads::kPointCountMask;
    const uint8_t value = maskValueForClass(road_class);
    const bool thick =
        p.width == Width::kBoldAll || (p.width == Width::kBoldMajor && value == 3);

    float px = 0.0f;
    float py = 0.0f;
    for (uint16_t i = 0; i < count; ++i) {
      int16_t qx = 0;
      int16_t qy = 0;
      if (!reader.readI16(&qx) || !reader.readI16(&qy)) {
        stats.truncated = true;
        return stats;
      }
      float sx = 0.0f;
      float sy = 0.0f;
      project(qx, qy, &sx, &sy);
      if (i > 0) {
        rasterSegment(mask, p, px, py, sx, sy, value, thick);
      }
      px = sx;
      py = sy;
      ++stats.points;
    }
    ++stats.polylines;
  }
  return stats;
}

}  // namespace ui::roads
