// Host-side check of the firmware road rasterizer against a road file produced
// by the web UI's encoder (web/js/roads.js). Built and run by
// test/host/run_tests.sh; not part of the firmware build.
//
//   road_raster_host <roads.bin> <out_prefix> <rotation_deg> <expected_points_per_level...>

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

#include "data/road_format.h"
#include "ui/road_raster.h"

using namespace ui::roads;

namespace {

class MemSource : public ByteSource {
 public:
  MemSource(const uint8_t* data, size_t len) : data_(data), len_(len) {}
  size_t read(uint8_t* dst, size_t n) override {
    const size_t take = n < len_ - pos_ ? n : len_ - pos_;
    memcpy(dst, data_ + pos_, take);
    pos_ += take;
    return take;
  }

 private:
  const uint8_t* data_;
  size_t len_;
  size_t pos_ = 0;
};

int fail(const char* msg) {
  fprintf(stderr, "FAIL: %s\n", msg);
  return 1;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 4) {
    fprintf(stderr, "usage: %s roads.bin out_prefix rotation [expected_points...]\n", argv[0]);
    return 2;
  }
  FILE* f = fopen(argv[1], "rb");
  if (!f) return fail("cannot open road file");
  std::vector<uint8_t> file;
  uint8_t chunk[4096];
  size_t n;
  while ((n = fread(chunk, 1, sizeof(chunk), f)) > 0) file.insert(file.end(), chunk, chunk + n);
  fclose(f);

  data::roads::FileHeader header;
  if (file.size() < sizeof(header)) return fail("file too small");
  memcpy(&header, file.data(), sizeof(header));
  if (memcmp(header.magic, data::roads::kMagic, 4) != 0) return fail("bad magic");
  if (header.version != data::roads::kVersion) return fail("bad version");

  const float rotation = static_cast<float>(atof(argv[3]));
  const float outer_km[] = {5.0f * 4 / 3, 10.0f * 4 / 3, 15.0f * 4 / 3, 25.0f * 4 / 3};
  int failures = 0;

  for (uint8_t i = 0; i < header.level_count; ++i) {
    data::roads::LevelEntry level;
    memcpy(&level, file.data() + sizeof(header) + i * sizeof(level), sizeof(level));
    if (level.offset + level.length > file.size()) return fail("level outside file");

    RasterParams p;
    p.unit_km = header.unit_m / 1000.0f;
    p.rot_sin = sinf(rotation * 0.01745329252f);
    p.rot_cos = cosf(rotation * 0.01745329252f);
    p.px_per_km = 107.0f / outer_km[i < 4 ? i : 3];

    std::vector<uint8_t> mask(kMaskBytes, 0);
    MemSource src(file.data() + level.offset, level.length);
    const RasterStats stats = rasterLevel(mask.data(), p, src, level.length, level.polyline_count);

    if (stats.truncated) {
      fprintf(stderr, "level %u: truncated\n", i);
      ++failures;
    }
    if (stats.polylines != level.polyline_count) {
      fprintf(stderr, "level %u: %u polylines, table says %u\n", i, stats.polylines,
              level.polyline_count);
      ++failures;
    }
    if (argc > 4 + i) {
      const unsigned long expected = strtoul(argv[4 + i], nullptr, 10);
      if (stats.points != expected) {
        fprintf(stderr, "level %u: %u points, encoder wrote %lu\n", i, stats.points, expected);
        ++failures;
      }
    }

    unsigned set = 0;
    unsigned outside = 0;
    unsigned tiers[4] = {0, 0, 0, 0};
    char path[512];
    snprintf(path, sizeof(path), "%s_level%u.pgm", argv[2], i);
    FILE* out = fopen(path, "wb");
    fprintf(out, "P5\n%d %d\n255\n", kMaskSide, kMaskSide);
    for (int y = 0; y < kMaskSide; ++y) {
      for (int x = 0; x < kMaskSide; ++x) {
        const uint8_t v = maskGet(mask.data(), x, y);
        const int dx = x - 120;
        const int dy = y - 120;
        if (v) {
          ++set;
          ++tiers[v];
          if (dx * dx + dy * dy > 107 * 107) ++outside;
        }
        const uint8_t shade = v ? static_cast<uint8_t>(80 + v * 58)
                                : (dx * dx + dy * dy > 107 * 107 ? 30 : 0);
        fputc(shade, out);
      }
    }
    fclose(out);

    printf("level %u: radius %u m, %u lines, %u points, %u px set (minor %u / medium %u / major %u)\n",
           i, level.radius_m, stats.polylines, stats.points, set, tiers[1], tiers[2], tiers[3]);
    if (outside) {
      fprintf(stderr, "level %u: %u pixels outside the outer ring\n", i, outside);
      ++failures;
    }
    if (set == 0) {
      fprintf(stderr, "level %u: nothing drawn\n", i);
      ++failures;
    }
  }
  if (failures) return fail("road raster checks failed");
  printf("OK\n");
  return 0;
}
