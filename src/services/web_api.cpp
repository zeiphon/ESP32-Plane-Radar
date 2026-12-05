#include "services/web_api.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <FS.h>
#include <LittleFS.h>
#include <WiFi.h>
#include <esp_ota_ops.h>

#include <cmath>
#include <cstdio>
#include <cstring>

#include "build_info.h"
#include "data/large_airports.h"
#include "services/adsb_client.h"
#include "services/display_settings.h"
#include "services/radar_location.h"
#include "services/road_store.h"
#include "ui/radar_projection.h"
#include "ui/radar_range.h"
#include "ui/radar_theme.h"
#include "web/web_ui.h"

namespace services::web {

namespace {

WebServer* s_server = nullptr;
SettingsChangedFn s_on_settings_changed = nullptr;

bool s_upload_ok = false;
const char* s_upload_error = nullptr;

/** Airports within this distance of the centre are sent to the preview. */
constexpr float kRunwayListRadiusKm = 45.0f;

void sendJson(int code, const JsonDocument& doc) {
  String body;
  body.reserve(1024);
  serializeJson(doc, body);
  s_server->sendHeader("Cache-Control", "no-store");
  s_server->send(code, "application/json", body);
}

void sendError(int code, const char* message) {
  JsonDocument doc;
  doc["error"] = message;
  sendJson(code, doc);
}

void formatColor(uint32_t rgb, char* out, size_t len) {
  snprintf(out, len, "#%06lx", static_cast<unsigned long>(rgb & 0xFFFFFFu));
}

bool parseColor(const char* text, uint32_t* out) {
  if (text == nullptr) return false;
  if (text[0] == '#') ++text;
  if (strlen(text) != 6) return false;
  char* end = nullptr;
  const unsigned long v = strtoul(text, &end, 16);
  if (end == nullptr || *end != '\0') return false;
  *out = static_cast<uint32_t>(v);
  return true;
}

// ---------------------------------------------------------------- UI

void handleUi() {
  if (s_server->hasHeader("If-None-Match") &&
      s_server->header("If-None-Match") == ::web::kWebUiEtag) {
    s_server->send(304);
    return;
  }
  s_server->sendHeader("Content-Encoding", "gzip");
  s_server->sendHeader("Cache-Control", "no-cache");
  s_server->sendHeader("ETag", ::web::kWebUiEtag);
  s_server->send_P(200, "text/html; charset=utf-8",
                   reinterpret_cast<const char*>(::web::kWebUiGz),
                   ::web::kWebUiGzLen);
}

// ---------------------------------------------------------------- state

void fillState(JsonDocument& doc) {
  doc["version"] = kFirmwareVersion;
  doc["mode"] = (WiFi.getMode() & WIFI_MODE_AP) ? "setup" : "lan";

  JsonObject settings = doc["settings"].to<JsonObject>();
  settings["lat"] = services::location::lat();
  settings["lon"] = services::location::lon();
  settings["miles"] = ui::radar::useMiles();
  settings["runways"] = ui::radar::showRunways();
  settings["range"] = ui::radar::rangeIndex();
  settings["rotation"] = services::display::rotationDeg();
  const auto& style = services::display::roadStyle();
  JsonObject road_style = settings["roads"].to<JsonObject>();
  char color[8];
  formatColor(style.color, color, sizeof(color));
  road_style["enabled"] = style.enabled;
  road_style["color"] = color;
  road_style["brightness"] = style.brightness;
  road_style["width"] = static_cast<uint8_t>(style.width);
  road_style["emphasize"] = style.emphasize_major;

  JsonArray ranges = doc["ranges"].to<JsonArray>();
  for (size_t i = 0; i < ui::radar::kRangePresetCount; ++i) {
    const auto& preset = ui::radar::kRangePresets[i];
    JsonObject r = ranges.add<JsonObject>();
    char label[12];
    ui::radar::formatRing3Label(label, sizeof(label), preset.ring3_km,
                                ui::radar::useMiles());
    r["label"] = label;
    r["ring_km"] = preset.ring3_km;
    r["outer_km"] = preset.outer_km;
  }

  JsonObject screen = doc["screen"].to<JsonObject>();
  screen["size"] = ui::radar::kSize;
  screen["outer_radius"] = ui::radar::kGridOuterRadius;
  screen["rings"] = ui::radar::kRingCount;

  const auto& info = services::roads::info();
  JsonObject roads = doc["roads"].to<JsonObject>();
  roads["present"] = info.present;
  if (info.present) {
    roads["bytes"] = info.bytes;
    roads["lat"] = info.center_lat;
    roads["lon"] = info.center_lon;
    roads["created"] = info.created_unix;
    roads["detail"] = info.detail;
    JsonArray levels = roads["levels"].to<JsonArray>();
    for (uint8_t i = 0; i < info.level_count; ++i) {
      JsonObject level = levels.add<JsonObject>();
      level["radius_m"] = info.levels[i].radius_m;
      level["bytes"] = info.levels[i].length;
      level["lines"] = info.levels[i].polyline_count;
      level["max_class"] = info.levels[i].max_class;
    }
  }

  JsonObject status = doc["status"].to<JsonObject>();
  status["ip"] = WiFi.localIP().toString();
  status["ssid"] = WiFi.SSID();
  status["rssi"] = WiFi.RSSI();
  status["uptime_s"] = millis() / 1000;
  status["heap_free"] = ESP.getFreeHeap();
  status["heap_min"] = ESP.getMinFreeHeap();
  status["heap_max_block"] = ESP.getMaxAllocHeap();
  status["chip"] = ESP.getChipModel();
  status["flash_size"] = ESP.getFlashChipSize();
  status["sketch_size"] = ESP.getSketchSize();
  // Size of the app partition we run from (there is no second OTA slot, so
  // ESP.getFreeSketchSpace() doesn't apply).
  const esp_partition_t* app = esp_ota_get_running_partition();
  status["sketch_space"] = app != nullptr ? app->size : 0;
  status["fs_total"] = services::roads::fsTotalBytes();
  status["fs_used"] = services::roads::fsUsedBytes();
  status["aircraft"] = services::adsb::aircraftCount();
  const unsigned long last = services::adsb::lastUpdateMs();
  status["adsb_age_ms"] = last == 0 ? -1L : static_cast<long>(millis() - last);
  const auto stats = services::adsb::fetchStats();
  status["adsb_ok"] = stats.ok;
  status["adsb_failed"] = stats.failed;
  status["adsb_last_error"] = stats.last_error;
}

void handleState() {
  JsonDocument doc;
  fillState(doc);
  sendJson(200, doc);
}

// ---------------------------------------------------------------- settings

void handleSettings() {
  JsonDocument body;
  const DeserializationError err = deserializeJson(body, s_server->arg("plain"));
  if (err || !body.is<JsonObject>()) {
    sendError(400, "expected a JSON object");
    return;
  }
  const bool persist = body["persist"] | true;
  bool changed = false;

  if (body["lat"].is<double>() && body["lon"].is<double>()) {
    if (!services::location::save(body["lat"].as<double>(), body["lon"].as<double>())) {
      sendError(400, "latitude/longitude out of range");
      return;
    }
    changed = true;
  }
  if (body["range"].is<int>()) {
    const int index = body["range"].as<int>();
    if (index < 0 || !ui::radar::rangeSet(static_cast<uint8_t>(index))) {
      sendError(400, "unknown range preset");
      return;
    }
    changed = true;
  }
  if (body["miles"].is<bool>()) {
    ui::radar::setUseMiles(body["miles"].as<bool>());
    changed = true;
  }
  if (body["runways"].is<bool>()) {
    ui::radar::setShowRunways(body["runways"].as<bool>());
    changed = true;
  }
  if (body["rotation"].is<int>() || body["rotation"].is<float>()) {
    long deg = lroundf(body["rotation"].as<float>());
    deg %= 360;
    if (deg < 0) deg += 360;
    services::display::setRotationDeg(static_cast<uint16_t>(deg), persist);
    changed = true;
  }
  if (body["roads"].is<JsonObject>()) {
    JsonObject in = body["roads"].as<JsonObject>();
    auto style = services::display::roadStyle();
    if (in["enabled"].is<bool>()) style.enabled = in["enabled"].as<bool>();
    if (in["color"].is<const char*>() &&
        !parseColor(in["color"].as<const char*>(), &style.color)) {
      sendError(400, "colour must look like #rrggbb");
      return;
    }
    if (in["brightness"].is<int>()) {
      style.brightness = static_cast<uint8_t>(constrain(in["brightness"].as<int>(), 10, 100));
    }
    if (in["width"].is<int>()) {
      style.width = static_cast<services::display::RoadWidth>(
          constrain(in["width"].as<int>(), 0, 2));
    }
    if (in["emphasize"].is<bool>()) style.emphasize_major = in["emphasize"].as<bool>();
    services::display::setRoadStyle(style, persist);
    changed = true;
  }

  if (changed && s_on_settings_changed != nullptr) {
    s_on_settings_changed();
  }
  handleState();
}

// ---------------------------------------------------------------- aircraft

/** Append s as a JSON string (callsigns/types are short ASCII). */
void appendJsonString(String& out, const char* s) {
  out += '"';
  for (; *s != '\0'; ++s) {
    const char c = *s;
    if (c == '"' || c == '\\') {
      out += '\\';
      out += c;
    } else if (static_cast<unsigned char>(c) >= 0x20) {
      out += c;
    }
  }
  out += '"';
}

void handleAircraft() {
  static services::adsb::Aircraft planes[services::adsb::kMaxAircraft];
  unsigned long base_ms = 0;
  const size_t n = services::adsb::snapshotAircraft(
      planes, services::adsb::kMaxAircraft, &base_ms);

  String out;
  out.reserve(64 + n * 110);
  out += "{\"age_ms\":";
  out += base_ms == 0 ? 0UL : millis() - base_ms;
  out += ",\"ac\":[";
  char num[96];
  for (size_t i = 0; i < n; ++i) {
    const auto& p = planes[i];
    snprintf(num, sizeof(num), "%s[%.5f,%.5f,%.1f,%.1f,%.1f,%lu,", i ? "," : "",
             p.lat, p.lon, p.track_deg, p.nose_deg, p.gs_knots,
             static_cast<unsigned long>(p.pos_age_ms));
    out += num;
    appendJsonString(out, p.callsign);
    out += ',';
    appendJsonString(out, p.type);
    out += ',';
    appendJsonString(out, p.alt);
    out += ']';
  }
  out += "]}";
  s_server->sendHeader("Cache-Control", "no-store");
  s_server->send(200, "application/json", out);
}

// ---------------------------------------------------------------- runways

/**
 * {"airports":[{"id","lat","lon"}], "runways":[[lat1,lon1,lat2,lon2,airport]]}
 * where `airport` indexes the airports array.
 */
void handleRunways() {
  namespace ap = data::large_airports;
  static int16_t out_index[ap::kAirportCount];
  String out;
  out.reserve(2048);
  out += "{\"airports\":[";
  int16_t count = 0;
  char buf[112];
  for (size_t i = 0; i < ap::kAirportCount; ++i) {
    const auto& a = ap::kAirports[i];
    const float lat = static_cast<float>(a.lat_e7) * 1e-7f;
    const float lon = static_cast<float>(a.lon_e7) * 1e-7f;
    float east = 0.0f;
    float north = 0.0f;
    float dist = 0.0f;
    ui::radar::offsetKmFromCenter(lat, lon, &east, &north, &dist);
    if (dist > kRunwayListRadiusKm) {
      out_index[i] = -1;
      continue;
    }
    snprintf(buf, sizeof(buf), "%s{\"id\":\"%.4s\",\"lat\":%.5f,\"lon\":%.5f}",
             count ? "," : "", a.ident, lat, lon);
    out += buf;
    out_index[i] = count++;
  }
  out += "],\"runways\":[";
  bool first = true;
  for (size_t i = 0; i < ap::kRunwayCount; ++i) {
    const auto& r = ap::kRunways[i];
    if (out_index[r.airport_idx] < 0) continue;
    snprintf(buf, sizeof(buf), "%s[%.5f,%.5f,%.5f,%.5f,%d]", first ? "" : ",",
             r.le_lat_e7 * 1e-7, r.le_lon_e7 * 1e-7, r.he_lat_e7 * 1e-7,
             r.he_lon_e7 * 1e-7, out_index[r.airport_idx]);
    out += buf;
    first = false;
  }
  out += "]}";
  s_server->sendHeader("Cache-Control", "no-store");
  s_server->send(200, "application/json", out);
}

// ---------------------------------------------------------------- roads

void handleRoadsGet() {
  if (!services::roads::info().present) {
    sendError(404, "no road map stored");
    return;
  }
  File f = LittleFS.open(services::roads::kRoadFilePath, "r");
  if (!f) {
    sendError(500, "could not open the road map");
    return;
  }
  s_server->sendHeader("Cache-Control", "no-store");
  s_server->streamFile(f, "application/octet-stream");
  f.close();
}

void handleRoadsDelete() {
  services::roads::remove();
  handleState();
}

void handleRoadsUploadChunk() {
  HTTPUpload& up = s_server->upload();
  switch (up.status) {
    case UPLOAD_FILE_START: {
      s_upload_error = nullptr;
      const size_t expected =
          static_cast<size_t>(s_server->arg("size").toInt());
      Serial.printf("roads: receiving upload (%u bytes)\n",
                    static_cast<unsigned>(expected));
      s_upload_ok = services::roads::uploadBegin(expected, &s_upload_error);
      break;
    }
    case UPLOAD_FILE_WRITE:
      if (s_upload_ok && !services::roads::uploadWrite(up.buf, up.currentSize)) {
        s_upload_ok = false;
        s_upload_error = "flash write failed (out of space?)";
        services::roads::uploadAbort();
      }
      break;
    case UPLOAD_FILE_END:
      if (s_upload_ok) {
        s_upload_ok = services::roads::uploadEnd(&s_upload_error);
      }
      break;
    case UPLOAD_FILE_ABORTED:
    default:
      services::roads::uploadAbort();
      s_upload_ok = false;
      s_upload_error = "upload aborted";
      break;
  }
}

void handleRoadsUploadDone() {
  if (!s_upload_ok) {
    sendError(400, s_upload_error != nullptr ? s_upload_error : "upload failed");
    return;
  }
  handleState();
}

// ---------------------------------------------------------------- misc

void handleRestart() {
  JsonDocument doc;
  doc["restarting"] = true;
  sendJson(200, doc);
  delay(300);
  ESP.restart();
}

}  // namespace

void setSettingsChangedCallback(SettingsChangedFn fn) { s_on_settings_changed = fn; }

void registerRoutes(WebServer& server, bool serve_root) {
  s_server = &server;
  static const char* kHeaders[] = {"If-None-Match"};
  server.collectHeaders(kHeaders, 1);

  if (serve_root) {
    server.on("/", HTTP_GET, handleUi);
  }
  server.on("/app", HTTP_GET, handleUi);
  server.on("/api/state", HTTP_GET, handleState);
  server.on("/api/settings", HTTP_POST, handleSettings);
  server.on("/api/aircraft", HTTP_GET, handleAircraft);
  server.on("/api/runways", HTTP_GET, handleRunways);
  server.on("/api/roads", HTTP_GET, handleRoadsGet);
  server.on("/api/roads", HTTP_DELETE, handleRoadsDelete);
  server.on("/api/roads", HTTP_POST, handleRoadsUploadDone, handleRoadsUploadChunk);
  server.on("/api/restart", HTTP_POST, handleRestart);
}

}  // namespace services::web
