#include "ui/road_layer.h"

#include <Arduino.h>
#include <FS.h>
#include <LittleFS.h>

#include <cmath>
#include <cstdlib>
#include <cstring>

#include "services/display_settings.h"
#include "services/radar_location.h"
#include "services/road_store.h"
#include "ui/radar_projection.h"
#include "ui/radar_range.h"
#include "ui/radar_theme.h"
#include "ui/road_raster.h"

namespace ui::roads {

namespace {

struct CacheKey {
  uint32_t data_revision = 0;
  unsigned long location_revision = 0;
  uint8_t range_index = 0xFF;
  uint16_t rotation_deg = 0xFFFF;
  uint8_t width = 0xFF;

  bool operator==(const CacheKey& o) const {
    return data_revision == o.data_revision &&
           location_revision == o.location_revision &&
           range_index == o.range_index && rotation_deg == o.rotation_deg &&
           width == o.width;
  }
};

uint8_t* s_mask = nullptr;
CacheKey s_key;
bool s_mask_empty = true;
bool s_alloc_warned = false;

class FileSource : public ByteSource {
 public:
  explicit FileSource(File& f) : f_(f) {}
  size_t read(uint8_t* dst, size_t n) override { return f_.read(dst, n); }

 private:
  File& f_;
};

/** Smallest level that covers the outer ring, else the largest one. */
const data::roads::LevelEntry* pickLevel(const services::roads::Info& info,
                                         float needed_radius_m) {
  const data::roads::LevelEntry* best = nullptr;
  const data::roads::LevelEntry* largest = nullptr;
  for (uint8_t i = 0; i < info.level_count; ++i) {
    const auto& level = info.levels[i];
    if (largest == nullptr || level.radius_m > largest->radius_m) {
      largest = &level;
    }
    if (static_cast<float>(level.radius_m) >= needed_radius_m * 0.98f &&
        (best == nullptr || level.radius_m < best->radius_m)) {
      best = &level;
    }
  }
  return best != nullptr ? best : largest;
}

CacheKey currentKey() {
  CacheKey key;
  key.data_revision = services::roads::revision();
  key.location_revision = services::location::revision();
  key.range_index = radar::rangeIndex();
  key.rotation_deg = radar::mapRotationDeg();
  key.width = static_cast<uint8_t>(services::display::roadStyle().width);
  return key;
}

void rebuild(const services::roads::Info& info) {
  memset(s_mask, 0, kMaskBytes);
  s_mask_empty = true;

  const float outer_km = radar::rangeCurrent().outer_km;
  const data::roads::LevelEntry* level = pickLevel(info, outer_km * 1000.0f);
  if (level == nullptr || level->polyline_count == 0) {
    return;
  }

  File f = LittleFS.open(services::roads::kRoadFilePath, "r");
  if (!f || !f.seek(level->offset)) {
    Serial.println("roads: could not open road file");
    return;
  }

  // Where the file's centre sits relative to the radar centre (they differ if
  // the location moved since the download).
  const float km_per_deg_lon =
      radar::kKmPerDeg *
      cosf(static_cast<float>(services::location::lat()) * radar::kDegToRad);

  RasterParams p;
  p.center_x = static_cast<float>(radar::kCenterX);
  p.center_y = static_cast<float>(radar::kCenterY);
  p.clip_radius = static_cast<float>(radar::kGridOuterRadius);
  p.offset_east_km =
      static_cast<float>(info.center_lon - services::location::lon()) * km_per_deg_lon;
  p.offset_north_km =
      static_cast<float>(info.center_lat - services::location::lat()) * radar::kKmPerDeg;
  p.unit_km = static_cast<float>(info.unit_m) / 1000.0f;
  const float rot_rad = static_cast<float>(radar::mapRotationDeg()) * radar::kDegToRad;
  p.rot_sin = sinf(rot_rad);
  p.rot_cos = cosf(rot_rad);
  p.px_per_km = radar::pxPerKm();
  p.width = static_cast<Width>(services::display::roadStyle().width);

  const unsigned long t0 = millis();
  FileSource source(f);
  const RasterStats stats =
      rasterLevel(s_mask, p, source, level->length, level->polyline_count);
  f.close();
  s_mask_empty = stats.points == 0;
  Serial.printf("roads: rastered %u lines / %u pts (level %u m) in %lu ms%s\n",
                static_cast<unsigned>(stats.polylines),
                static_cast<unsigned>(stats.points),
                static_cast<unsigned>(level->radius_m), millis() - t0,
                stats.truncated ? " [truncated]" : "");
}

/** RGB332 for a road tier; never collapses into the background colour. */
uint8_t tierColor332(const services::display::RoadStyle& style, uint8_t tier,
                     uint8_t background) {
  static const float kTierScale[4] = {0.0f, 0.55f, 0.8f, 1.0f};
  float scale = static_cast<float>(style.brightness) / 100.0f;
  if (style.emphasize_major) {
    scale *= kTierScale[tier];
  }
  auto channel = [scale](uint32_t v) {
    const float c = static_cast<float>(v & 0xFF) * scale;
    return c > 255.0f ? 255.0f : c;
  };
  const float r = channel(style.color >> 16);
  const float g = channel(style.color >> 8);
  const float b = channel(style.color);
  // Round to the nearest RGB332 level: plain truncation (color332) skews dim
  // colours, e.g. slate blue turns olive. Mirrored in web/js/radar_render.js.
  const int r3 = static_cast<int>(lroundf(r * 7.0f / 255.0f));
  const int g3 = static_cast<int>(lroundf(g * 7.0f / 255.0f));
  const int b2 = static_cast<int>(lroundf(b * 3.0f / 255.0f));
  uint8_t c = static_cast<uint8_t>((r3 << 5) | (g3 << 2) | b2);
  if (c == background) {
    // Too dim for 8-bit colour: lift the strongest channel one step.
    if (r >= g && r >= b) {
      c = static_cast<uint8_t>(background + 0x20);
    } else if (g >= b) {
      c = static_cast<uint8_t>(background + 0x04);
    } else {
      c = static_cast<uint8_t>(background + 0x01);
    }
  }
  return c;
}

}  // namespace

void release() {
  free(s_mask);
  s_mask = nullptr;
  s_key = CacheKey();
}

void compositeInto(LGFX_Sprite& frame) {
  const auto& style = services::display::roadStyle();
  const auto& info = services::roads::info();
  if (!style.enabled || !info.present) {
    if (s_mask != nullptr) {
      release();
    }
    return;
  }

  if (frame.getColorDepth() != lgfx::color_depth_t::rgb332_1Byte ||
      frame.width() != kMaskSide || frame.height() != kMaskSide ||
      frame.bufferLength() != static_cast<size_t>(kMaskSide) * kMaskSide) {
    return;
  }

  if (s_mask == nullptr) {
    s_mask = static_cast<uint8_t*>(malloc(kMaskBytes));
    if (s_mask == nullptr) {
      if (!s_alloc_warned) {
        Serial.println("roads: not enough RAM for the road layer");
        s_alloc_warned = true;
      }
      return;
    }
    s_key = CacheKey();
  }

  const CacheKey key = currentKey();
  if (!(key == s_key)) {
    rebuild(info);
    s_key = key;
  }
  if (s_mask_empty) {
    return;
  }

  uint8_t* pixels = static_cast<uint8_t*>(frame.getBuffer());
  const uint8_t background = pixels[0];  // corner: always background
  const uint8_t colors[4] = {background, tierColor332(style, 1, background),
                             tierColor332(style, 2, background),
                             tierColor332(style, 3, background)};

  for (size_t i = 0; i < kMaskBytes; ++i) {
    const uint8_t cell = s_mask[i];
    if (cell == 0) {
      continue;
    }
    uint8_t* out = pixels + i * 4;
    for (int k = 0; k < 4; ++k) {
      const uint8_t v = (cell >> (k * 2)) & 0x3;
      if (v != 0) {
        out[k] = colors[v];
      }
    }
  }
}

}  // namespace ui::roads
