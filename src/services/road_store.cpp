#include "services/road_store.h"

#include <Arduino.h>
#include <FS.h>
#include <LittleFS.h>

#include <cstring>

namespace services::roads {

namespace {

constexpr char kTempPath[] = "/roads.tmp";
constexpr char kMountPoint[] = "/littlefs";
constexpr char kPartitionLabel[] = "spiffs";

bool s_mounted = false;
Info s_info;
uint32_t s_revision = 1;

File s_upload;
size_t s_upload_bytes = 0;
bool s_upload_failed = false;

bool mount(bool format_if_needed) {
  if (s_mounted) {
    return true;
  }
  s_mounted = LittleFS.begin(false, kMountPoint, 4, kPartitionLabel);
  if (!s_mounted && format_if_needed) {
    Serial.println("roads: formatting data partition (first use)");
    if (LittleFS.format()) {
      s_mounted = LittleFS.begin(false, kMountPoint, 4, kPartitionLabel);
    }
  }
  return s_mounted;
}

/** Parse and sanity-check a road file. Fills `out` on success. */
bool readHeader(File& f, Info* out, const char** error) {
  const size_t size = f.size();
  data::roads::FileHeader header;
  if (size < sizeof(header) ||
      f.read(reinterpret_cast<uint8_t*>(&header), sizeof(header)) != sizeof(header)) {
    *error = "file too small";
    return false;
  }
  if (memcmp(header.magic, data::roads::kMagic, sizeof(header.magic)) != 0) {
    *error = "not a road map file";
    return false;
  }
  if (header.version != data::roads::kVersion) {
    *error = "unsupported road file version";
    return false;
  }
  if (header.level_count == 0 || header.level_count > data::roads::kMaxLevels ||
      header.unit_m == 0) {
    *error = "bad road file header";
    return false;
  }
  const size_t table_end =
      sizeof(header) + header.level_count * sizeof(data::roads::LevelEntry);
  if (size < table_end) {
    *error = "truncated level table";
    return false;
  }

  Info info;
  info.present = true;
  info.bytes = size;
  info.center_lat = static_cast<double>(header.center_lat_e7) * 1e-7;
  info.center_lon = static_cast<double>(header.center_lon_e7) * 1e-7;
  info.unit_m = header.unit_m;
  info.created_unix = header.created_unix;
  info.detail = header.detail;
  info.level_count = header.level_count;
  for (uint8_t i = 0; i < header.level_count; ++i) {
    data::roads::LevelEntry& level = info.levels[i];
    if (f.read(reinterpret_cast<uint8_t*>(&level), sizeof(level)) != sizeof(level)) {
      *error = "truncated level table";
      return false;
    }
    if (level.offset < table_end || level.offset > size ||
        level.length > size - level.offset) {
      *error = "level points outside the file";
      return false;
    }
  }
  *out = info;
  return true;
}

void loadInfo() {
  s_info = Info();
  if (!s_mounted || !LittleFS.exists(kRoadFilePath)) {
    return;
  }
  File f = LittleFS.open(kRoadFilePath, "r");
  if (!f) {
    return;
  }
  const char* error = nullptr;
  if (!readHeader(f, &s_info, &error)) {
    Serial.printf("roads: ignoring %s (%s)\n", kRoadFilePath, error);
    s_info = Info();
  }
  f.close();
}

}  // namespace

void init() {
  if (mount(false)) {
    loadInfo();
    if (s_info.present) {
      Serial.printf("roads: %u bytes, %u levels around %.4f, %.4f\n",
                    static_cast<unsigned>(s_info.bytes), s_info.level_count,
                    s_info.center_lat, s_info.center_lon);
    }
  } else {
    Serial.println("roads: data partition not formatted yet");
  }
}

bool fsMounted() { return s_mounted; }

size_t fsTotalBytes() { return s_mounted ? LittleFS.totalBytes() : 0; }

size_t fsUsedBytes() { return s_mounted ? LittleFS.usedBytes() : 0; }

const Info& info() { return s_info; }

uint32_t revision() { return s_revision; }

bool remove() {
  if (!s_mounted) {
    return true;
  }
  bool ok = true;
  if (LittleFS.exists(kRoadFilePath)) {
    ok = LittleFS.remove(kRoadFilePath);
  }
  s_info = Info();
  ++s_revision;
  return ok;
}

bool uploadBegin(size_t expected_bytes, const char** error) {
  uploadAbort();
  if (!mount(true)) {
    *error = "could not mount the data partition";
    return false;
  }
  // The partition can't hold the old and new map at once; drop the old one.
  remove();
  if (LittleFS.exists(kTempPath)) {
    LittleFS.remove(kTempPath);
  }
  const size_t free_bytes = LittleFS.totalBytes() - LittleFS.usedBytes();
  if (expected_bytes > 0 && expected_bytes + 8192 > free_bytes) {
    *error = "road map is larger than the free flash space";
    return false;
  }
  s_upload = LittleFS.open(kTempPath, "w");
  if (!s_upload) {
    *error = "could not create the upload file";
    return false;
  }
  s_upload_bytes = 0;
  s_upload_failed = false;
  return true;
}

bool uploadWrite(const uint8_t* data, size_t len) {
  if (!s_upload || s_upload_failed) {
    return false;
  }
  if (s_upload.write(data, len) != len) {
    s_upload_failed = true;
    return false;
  }
  s_upload_bytes += len;
  return true;
}

bool uploadEnd(const char** error) {
  if (!s_upload) {
    *error = "no upload in progress";
    return false;
  }
  s_upload.close();
  if (s_upload_failed) {
    LittleFS.remove(kTempPath);
    *error = "flash write failed (out of space?)";
    return false;
  }

  File f = LittleFS.open(kTempPath, "r");
  Info parsed;
  const bool valid = f && readHeader(f, &parsed, error);
  if (f) {
    f.close();
  }
  if (!valid) {
    LittleFS.remove(kTempPath);
    return false;
  }
  if (!LittleFS.rename(kTempPath, kRoadFilePath)) {
    LittleFS.remove(kTempPath);
    *error = "could not install the road file";
    return false;
  }
  s_info = parsed;
  ++s_revision;
  Serial.printf("roads: installed %u bytes, %u levels\n",
                static_cast<unsigned>(parsed.bytes), parsed.level_count);
  return true;
}

void uploadAbort() {
  if (s_upload) {
    s_upload.close();
  }
  if (s_mounted && LittleFS.exists(kTempPath)) {
    LittleFS.remove(kTempPath);
  }
  s_upload_bytes = 0;
  s_upload_failed = false;
}

}  // namespace services::roads
