#include "services/display_settings.h"

#include <Arduino.h>
#include <Preferences.h>

#include "ui/radar_projection.h"

namespace services::display {

namespace {

// Shared with ui/radar_range.cpp; keys below are unique to this module.
constexpr char kPrefsNamespace[] = "planeradar";
constexpr char kKeyRotation[] = "rotDeg";
constexpr char kKeyRoadsOn[] = "rdOn";
constexpr char kKeyRoadColor[] = "rdCol";
constexpr char kKeyRoadBright[] = "rdBri";
constexpr char kKeyRoadWidth[] = "rdWid";
constexpr char kKeyRoadEmph[] = "rdEmph";

uint16_t s_rotation_deg = 0;
RoadStyle s_style;
uint32_t s_revision = 1;

uint8_t clampBrightness(int v) {
  if (v < 10) return 10;
  if (v > 100) return 100;
  return static_cast<uint8_t>(v);
}

RoadWidth sanitizeWidth(uint8_t v) {
  return v <= static_cast<uint8_t>(RoadWidth::kBoldAll) ? static_cast<RoadWidth>(v)
                                                        : RoadWidth::kBoldMajor;
}

void persistRotation() {
  Preferences prefs;
  if (!prefs.begin(kPrefsNamespace, false)) {
    return;
  }
  prefs.putUShort(kKeyRotation, s_rotation_deg);
  prefs.end();
}

void persistStyle() {
  Preferences prefs;
  if (!prefs.begin(kPrefsNamespace, false)) {
    return;
  }
  prefs.putBool(kKeyRoadsOn, s_style.enabled);
  prefs.putUInt(kKeyRoadColor, s_style.color);
  prefs.putUChar(kKeyRoadBright, s_style.brightness);
  prefs.putUChar(kKeyRoadWidth, static_cast<uint8_t>(s_style.width));
  prefs.putBool(kKeyRoadEmph, s_style.emphasize_major);
  prefs.end();
}

}  // namespace

void init() {
  Preferences prefs;
  if (prefs.begin(kPrefsNamespace, true)) {
    s_rotation_deg = prefs.getUShort(kKeyRotation, 0) % 360;
    const RoadStyle defaults;
    s_style.enabled = prefs.getBool(kKeyRoadsOn, defaults.enabled);
    s_style.color = prefs.getUInt(kKeyRoadColor, defaults.color) & 0xFFFFFFu;
    s_style.brightness =
        clampBrightness(prefs.getUChar(kKeyRoadBright, defaults.brightness));
    s_style.width = sanitizeWidth(
        prefs.getUChar(kKeyRoadWidth, static_cast<uint8_t>(defaults.width)));
    s_style.emphasize_major = prefs.getBool(kKeyRoadEmph, defaults.emphasize_major);
    prefs.end();
  }
  ui::radar::setMapRotationDeg(s_rotation_deg);
}

uint16_t rotationDeg() { return s_rotation_deg; }

void setRotationDeg(uint16_t deg, bool persist) {
  deg %= 360;
  if (deg != s_rotation_deg) {
    s_rotation_deg = deg;
    ui::radar::setMapRotationDeg(deg);
    ++s_revision;
  }
  if (persist) {
    persistRotation();
  }
}

const RoadStyle& roadStyle() { return s_style; }

void setRoadStyle(const RoadStyle& style, bool persist) {
  s_style = style;
  s_style.color &= 0xFFFFFFu;
  s_style.brightness = clampBrightness(style.brightness);
  s_style.width = sanitizeWidth(static_cast<uint8_t>(style.width));
  ++s_revision;
  if (persist) {
    persistStyle();
  }
}

uint32_t revision() { return s_revision; }

void reset() {
  s_rotation_deg = 0;
  s_style = RoadStyle();
  ui::radar::setMapRotationDeg(0);
  ++s_revision;
  Preferences prefs;
  if (prefs.begin(kPrefsNamespace, false)) {
    for (const char* key : {kKeyRotation, kKeyRoadsOn, kKeyRoadColor,
                            kKeyRoadBright, kKeyRoadWidth, kKeyRoadEmph}) {
      prefs.remove(key);
    }
    prefs.end();
  }
}

}  // namespace services::display
