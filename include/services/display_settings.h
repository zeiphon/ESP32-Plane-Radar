#pragma once

#include <cstdint>

/**
 * Persisted display preferences that are edited from the web UI: map rotation
 * and how the road background is drawn. Range, units and runways live in
 * ui/radar_range.h (they predate this module and keep their NVS keys).
 */
namespace services::display {

/** How wide road lines are drawn. */
enum class RoadWidth : uint8_t {
  kThin = 0,        // every road 1 px
  kBoldMajor = 1,   // motorways/trunks 2 px, the rest 1 px
  kBoldAll = 2,     // every road 2 px
};

struct RoadStyle {
  bool enabled = true;
  /** Base colour as 0xRRGGBB. */
  uint32_t color = 0x6E82AA;
  /** 10..100 % of the base colour. */
  uint8_t brightness = 60;
  RoadWidth width = RoadWidth::kBoldMajor;
  /** Draw minor roads dimmer than major ones. */
  bool emphasize_major = true;
};

/** Load from NVS and apply rotation to the projection. Call once at boot. */
void init();

uint16_t rotationDeg();
/** persist=false applies immediately without an NVS write (drag preview). */
void setRotationDeg(uint16_t deg, bool persist);

const RoadStyle& roadStyle();
void setRoadStyle(const RoadStyle& style, bool persist);

/** Bumps whenever something that changes the road layer is edited. */
uint32_t revision();

/** Forget rotation and road style (BOOT long-press reset). */
void reset();

}  // namespace services::display
