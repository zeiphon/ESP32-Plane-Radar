#pragma once

#include <WebServer.h>

/**
 * Web UI + JSON API, registered on WiFiManager's web server before its own
 * routes (so ours win where paths overlap).
 *
 *   GET  /, /app          web UI (gzipped single page; "/" only on the LAN)
 *   GET  /api/state       settings, status, road file info
 *   POST /api/settings    JSON subset of settings; "persist": false = preview
 *   GET  /api/aircraft    current aircraft (for the live preview)
 *   GET  /api/runways     runways near the radar centre
 *   GET  /api/roads       the road map file (binary)
 *   POST /api/roads       upload a road map file (multipart)
 *   DELETE /api/roads     remove it
 *   POST /api/restart     reboot
 */
namespace services::web {

using SettingsChangedFn = void (*)();

/** Called after any settings change from the API (e.g. refresh portal fields). */
void setSettingsChangedCallback(SettingsChangedFn fn);

/** serve_root: also serve the UI at "/" (LAN mode; setup AP keeps WiFiManager). */
void registerRoutes(WebServer& server, bool serve_root);

}  // namespace services::web
