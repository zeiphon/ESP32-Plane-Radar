#include "ui/radar_projection.h"

#include <cmath>

#include "services/radar_location.h"
#include "ui/radar_range.h"
#include "ui/radar_theme.h"

namespace ui::radar {

namespace {

uint16_t s_rotation_deg = 0;
float s_rot_sin = 0.0f;
float s_rot_cos = 1.0f;

}  // namespace

uint16_t mapRotationDeg() { return s_rotation_deg; }

void setMapRotationDeg(uint16_t deg) {
  s_rotation_deg = static_cast<uint16_t>(deg % 360);
  const float rad = static_cast<float>(s_rotation_deg) * kDegToRad;
  s_rot_sin = sinf(rad);
  s_rot_cos = cosf(rad);
}

void offsetKmFromCenter(float lat, float lon, float* east_km, float* north_km,
                        float* dist_km) {
  // Longitude degrees shrink toward the poles; scale by cos(latitude) so
  // east-west distance isn't overstated away from the equator.
  const float center_lat_rad =
      static_cast<float>(services::location::lat()) * kDegToRad;
  *east_km = static_cast<float>(lon - services::location::lon()) * kKmPerDeg *
             cosf(center_lat_rad);
  *north_km = static_cast<float>(lat - services::location::lat()) * kKmPerDeg;
  *dist_km = sqrtf((*east_km) * (*east_km) + (*north_km) * (*north_km));
}

void rotateGroundToScreen(float east, float north, float* right, float* up) {
  // Turning the map so bearing R sits at the top is a rotation by -R.
  *right = east * s_rot_cos - north * s_rot_sin;
  *up = east * s_rot_sin + north * s_rot_cos;
}

float pxPerKm() {
  return static_cast<float>(kGridOuterRadius) / rangeCurrent().outer_km;
}

void kmToScreenF(float east_km, float north_km, float* sx, float* sy) {
  float right = 0.0f;
  float up = 0.0f;
  rotateGroundToScreen(east_km, north_km, &right, &up);
  const float scale = pxPerKm();
  *sx = static_cast<float>(kCenterX) + right * scale;
  *sy = static_cast<float>(kCenterY) - up * scale;
}

void latLonToScreen(float lat, float lon, int* out_x, int* out_y) {
  float east = 0.0f;
  float north = 0.0f;
  float dist = 0.0f;
  offsetKmFromCenter(lat, lon, &east, &north, &dist);
  float sx = 0.0f;
  float sy = 0.0f;
  kmToScreenF(east, north, &sx, &sy);
  *out_x = static_cast<int>(lroundf(sx));
  *out_y = static_cast<int>(lroundf(sy));
}

float bearingToScreenDeg(float bearing_deg) {
  return bearing_deg - static_cast<float>(s_rotation_deg);
}

void bearingToScreenUnit(float bearing_deg, float* ux, float* uy) {
  const float rad = bearingToScreenDeg(bearing_deg) * kDegToRad;
  *ux = sinf(rad);
  *uy = -cosf(rad);
}

int distSqFromCenter(int x, int y) {
  const int dx = x - kCenterX;
  const int dy = y - kCenterY;
  return dx * dx + dy * dy;
}

void clipPointToOuterRing(int x0, int y0, int* x1, int* y1) {
  const int max_r = kGridOuterRadius;
  const int max_r_sq = max_r * max_r;
  if (distSqFromCenter(*x1, *y1) <= max_r_sq) {
    return;
  }

  const int dx = *x1 - x0;
  const int dy = *y1 - y0;
  float t = 1.0f;
  for (int step = 0; step < 20; ++step) {
    const int px = x0 + static_cast<int>(lroundf(dx * t));
    const int py = y0 + static_cast<int>(lroundf(dy * t));
    if (distSqFromCenter(px, py) <= max_r_sq) {
      *x1 = px;
      *y1 = py;
      return;
    }
    t -= 0.05f;
    if (t <= 0.0f) {
      *x1 = x0;
      *y1 = y0;
      return;
    }
  }
}

}  // namespace ui::radar
