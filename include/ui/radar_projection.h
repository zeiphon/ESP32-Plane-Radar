#pragma once

/**
 * Ground → screen projection shared by every radar layer (aircraft, runways,
 * roads, cardinal labels).
 *
 * Flat projection around the radar centre: 1° latitude ≈ 111 km, longitude
 * scaled by cos(centre latitude). The map can be rotated by any whole number of
 * degrees so the top of the display points the way the device is facing; text
 * stays upright, only positions and bearings turn.
 */

#include <cstdint>

namespace ui::radar {

constexpr float kKmPerDeg = 111.0f;
constexpr float kDegToRad = 0.01745329252f;

/** Compass bearing (0 = N, 90 = E) that points to the top of the display. */
uint16_t mapRotationDeg();
/** Apply a map rotation (0..359). Cheap; callers persist it separately. */
void setMapRotationDeg(uint16_t deg);

/** Offset of lat/lon from the radar centre in km (east, north) and distance. */
void offsetKmFromCenter(float lat, float lon, float* east_km, float* north_km,
                        float* dist_km);

/** Rotate a ground offset (east, north) into screen axes (right, up). */
void rotateGroundToScreen(float east, float north, float* right, float* up);

/** Pixels per km at the active range preset. */
float pxPerKm();

/** Ground offset in km → screen pixel (float, y down). */
void kmToScreenF(float east_km, float north_km, float* sx, float* sy);

/** Lat/lon → nearest screen pixel at the active range and rotation. */
void latLonToScreen(float lat, float lon, int* out_x, int* out_y);

/** Unit vector on screen (x right, y down) for a compass bearing. */
void bearingToScreenUnit(float bearing_deg, float* ux, float* uy);

/** A compass bearing expressed as a screen angle (0 = up, clockwise). */
float bearingToScreenDeg(float bearing_deg);

int distSqFromCenter(int x, int y);

/**
 * Pull (x1, y1) back along the segment from (x0, y0) until it lies inside the
 * outer grid ring. (x0, y0) is assumed to be inside.
 */
void clipPointToOuterRing(int x0, int y0, int* x1, int* y1);

}  // namespace ui::radar
