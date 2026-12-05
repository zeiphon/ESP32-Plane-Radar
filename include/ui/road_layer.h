#pragma once

#include "hardware/display.h"

namespace ui::roads {

/**
 * Paint the cached road raster into the RGB332 frame sprite. Call right after
 * clearing the frame so rings, runways and aircraft draw on top. Re-rasterises
 * from flash only when range, rotation, location, width or the file change.
 */
void compositeInto(LGFX_Sprite& frame);

/** Release the cached raster (e.g. to free RAM). */
void release();

}  // namespace ui::roads
