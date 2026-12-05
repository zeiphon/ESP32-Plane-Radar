# Plane Radar

<img width="800" height="450" alt="plane-radar" src="https://github.com/user-attachments/assets/716d0992-dab8-47ba-8f1a-2aec7f607419" />

**3D printed case (STL + assembly):** [MakerWorld](https://makerworld.com/en/models/2872376-esp32-plane-radar-live-ads-b-on-a-round-display#profileId-3207083) · **Firmware:** [Releases](../../releases)

Firmware for an **ESP32-C3 Super Mini** and a **1.28″ round GC9A01** display (240×240). Shows a circular **ADS-B radar** around your configured location, with **WiFiManager** for first-time setup.

## What it does

1. **Wi‑Fi setup** (if needed) — captive portal on AP **`PlaneRadar-Setup`**
2. **Radar** — live aircraft from [adsb.fi](https://opendata.adsb.fi/) on a sonar-style grid
3. **Web UI** — at **`http://plane-radar.local`**: live preview, drag-to-rotate map orientation, map location picker, OpenStreetMap road background, device status

After Wi‑Fi is saved, the device reconnects automatically; the radar runs in the main loop with periodic ADS-B updates (~5 s).

## Controls (BOOT, GPIO 9, active LOW)

| Action | Effect |
|--------|--------|
| **Short tap** | Cycle range preset (5 → 10 → 15 → 25 km); saved to flash |
| **Hold 3 s** | Clear Wi‑Fi, location, units, rotation and road map; reboot into setup portal |

During setup you can also hold BOOT at power-on to force a credential reset (same as the long press).

## Wi‑Fi setup portal

**First-time setup** (no saved Wi‑Fi):

1. Connect to **`PlaneRadar-Setup`**
2. Open **`http://plane-radar.local`** (preferred) or **`http://192.168.4.1`** — both are shown on the yellow setup screen; captive portal may open automatically
3. Set home Wi‑Fi (and optionally latitude/longitude), then save

The setup portal is WiFiManager's simple page; its **Radar settings** button opens the full web UI, but map search and road downloads need internet, so finish Wi‑Fi setup first.

After a reset, the device reboots and shows the setup screen immediately (no “Connecting” loop on stale credentials).

## Web UI

Once the radar is on your network, open **`http://plane-radar.local`** or **`http://<device-ip>`** (shown in the serial log at boot). mDNS hostname is `plane-radar` (`kPortalHostname` in `config.h`); some clients resolve `.local` slowly, so use the IP if needed.

| Section | What you can do |
|---------|-----------------|
| **Live preview** | A mirror of the round display (rings, roads, runways, live aircraft), drawn with the device's own geometry and 8-bit colours. **Drag the map to rotate it**: the device turns live while you drag and saves when you let go. Fine-tune with ±1° / ±15° buttons, type a bearing, or pick North/East/South/West up. Arrow keys work too (Shift = 15°). |
| **Display** | Range preset, km / miles, runway overlay. |
| **Location** | Search for a place, tap the map or drag the pin, or type coordinates; rings show each range preset. Then **Save location**. (Map tiles and search need internet on your phone/PC.) |
| **Road map** | Download roads for your area and style them (see below). |
| **Device** | Firmware version, Wi‑Fi signal, uptime, free memory, storage, ADS-B fetch health; links to Wi‑Fi settings and restart. |

Settings are stored in NVS and survive reboots. WiFiManager's pages are still there: `/wifi` (change network) and `/info`.

### Map rotation

Set the bearing that the **top of the display** faces (0–359°). Everything turns to match: aircraft, track vectors, runways, roads, the N–S/E–W spokes and the N/E/S/W letters, which walk around the bezel and stay upright. Rim dots for distant traffic keep their true bearing. Text stays upright and the range label stays on the right.

### Road map background

A subdued street map drawn under the radar, from [OpenStreetMap](https://www.openstreetmap.org/copyright) (© OpenStreetMap contributors, ODbL).

- **How it's downloaded:** the ESP32-C3 doesn't have the RAM to fetch and parse OSM data, so **your browser** does it. It asks the Overpass API for roads around the radar, then projects, clips and simplifies them separately for each range preset, keeping only what's visible at that zoom. It quantizes them into a compact file (typically 5–300 KB) and uploads that to the device's flash (the 896 KB data partition, LittleFS).
- **Detail:** *Low*, *Medium* or *High*. This decides how minor a road can be and still appear at each range. For example, *Medium* shows down to tertiary roads at 5 km and only primary roads and motorways at 25 km. Files over 700 KB are refused; choose a lower detail level if that happens.
- **Style:** on/off, colour (snapped to the display's 256 colours), brightness, line width (thin / bold major roads / bold all), and dimmer minor roads.
- **On the device:** the visible level is rasterised once into a 14 KB 2-bit cache whenever range, rotation, location or style width change. Each frame just copies it in, so the radar keeps its 4 Hz redraw.
- If you move the radar location, the stored map is shifted to stay aligned. The UI warns you to download again once you've moved more than 1 km.

## Radar display

### Grid

- Dark blue background, subdued green rings and crosshairs
- White **N / S / E / W** at the bezel (they move with the [map rotation](#map-rotation)); range label on the right, between rings 3 and 4 (ring 3 = ¾ of outer radius)
- Optional subdued [road map](#road-map-background) underneath
- White center dot

Layout and colors: `include/ui/radar_theme.h`.

### Range presets

| Ring 3 label | Outer radius (aircraft scale) |
|------------|-------------------------------|
| 5 km / 3 mi | ~6.7 km |
| 10 km / 6 mi | ~13.3 km (default) |
| 15 km / 9 mi | ~20 km |
| 25 km / 16 mi | ~33.3 km |

Preset and miles/km choice persist across reboot (`planeradar` NVS namespace).

### Runways

- Major airports from OurAirports (`large_airport`); all open runway strips in range (helipads excluded)
- Teal runway lines with one ICAO label per airport (e.g. `KJFK`); toggle in the web UI
- Update the embedded list: `python3 scripts/build_large_airports.py`

### Aircraft

- **Inside the outer ring** — red heading triangle, magenta speed vector (clipped at the ring), callsign / type / altitude tags
- **Outside the ring** (still within ADS-B fetch) — small **red dot on the screen rim** at the correct bearing (direction cue; not distance-accurate past the ring)
- **Tags** — placed toward the **center**: west (left) → tag on the **right** of the symbol; east (right) → tag on the **left**

As range decreases (or aircraft approach), targets move inward; beyond-ring dots become full symbols when they cross the outer ring.

### ADS-B

- Source: `https://opendata.adsb.fi/api/v3/`
- Fetch radius: `ui::radar::fetchRadiusKm()` — scales with the active preset to roughly the screen edge (so rim dots have data)
- Poll interval: `kAdsbFetchIntervalMs` (5 s) in `config.h`
- Ground aircraft hidden by default (`kAdsbShowGroundAircraft`)

## Configuration

Edit **`include/config.h`** for hardware and behavior:

| Area | Keys / notes |
|------|----------------|
| Portal | `kPortalApName`, `kPortalIp`, `kPortalHostname` / `kPortalHostUrl` (mDNS; needs `-DWM_MDNS` in `platformio.ini`) |
| Wi‑Fi timing | connect attempts, reconnect grace, portal timeout (`0` = no timeout) |
| BOOT | `kBootPin`, `kBootResetHoldMs`, `kBootTapMinMs` |
| Display SPI | pins, `kDisplayInvert`, `kDisplayRgbOrder`, `kDisplaySpiWriteHz` |
| Default location | `kDefaultRadarLat`, `kDefaultRadarLon` (until portal overrides) |
| ADS-B | `kAdsbFetchIntervalMs`, `kAdsbShowGroundAircraft` |

Range presets: `include/ui/radar_range.h` (`kRangePresets`).

## Project layout

```
include/
  config.h
  build_info.h             — firmware version (generated at build)
  hardware/                — LovyanGFX panel config, display, fonts
  data/
    large_airports.h
    road_format.h          — road map file format (shared with web/js/roads.js)
  ui/
    radar_theme.h          — layout + colours
    radar_projection.h     — lat/lon → screen with map rotation
    radar_range.h
    radar_display.h
    road_raster.h          — road file → 2-bit mask (portable, host-tested)
    road_layer.h           — cached road layer composited into the frame
    runway_overlay.h
    status_screens.h
  services/
    wifi_setup.h
    web_api.h              — web UI + JSON API on WiFiManager's server
    display_settings.h     — rotation + road style (NVS)
    road_store.h           — road file on LittleFS
    radar_location.h
    adsb_client.h
  web/web_ui.h
web/                       — web UI source (Preact + htm, no build step)
  index.html, style.css
  js/app.js                — UI
  js/radar_render.js       — browser mirror of the radar drawing
  js/roads.js              — OSM download → simplify → road file encoder
  vendor/htm-preact.umd.js
data/
  ui_font.vlw              — embedded smooth UI font (Noto Sans Bold)
scripts/
  generate_sources.py      — PlatformIO pre-build: gzips web/ into firmware, sets version
  web_dev_server.py        — run the web UI locally against a simulated radar
  merge_firmware.py, merge-firmware.sh
  build_large_airports.py
test/host/                 — host tests: JS road encoder ↔ C++ rasterizer
src/
  main.cpp
  generated/               — build output (git-ignored)
  data/ hardware/ ui/ services/
```

## Wiring (GC9A01 ↔ ESP32-C3 Super Mini)

| Display | ESP32-C3 |
|---------|----------|
| VCC | 3V3 |
| GND | GND |
| RST | GPIO **0** |
| CS | GPIO **1** |
| DC | GPIO **10** |
| SDA (MOSI) | GPIO **3** |
| SCL (SCLK) | GPIO **4** |
| BOOT (user) | GPIO **9** |

## Build

```bash
pio run -t upload
pio device monitor
```

- PlatformIO env: **`supermini`**
- Serial: **115200** baud
- USB CDC on boot enabled in `platformio.ini` for the Super Mini
- The web UI in `web/` is inlined and gzipped into the firmware by `scripts/generate_sources.py` on every build (Python only; no Node.js needed). It adds about 31 KB of flash.

### Working on the web UI

Run the UI on your computer against a simulated radar. The simulation has moving aircraft, real runways from the airport list, and road upload/download:

```bash
python3 scripts/web_dev_server.py            # http://127.0.0.1:8080, serves web/ live
python3 scripts/web_dev_server.py --bundled  # exactly the page the firmware embeds
```

### Tests

```bash
test/host/run_tests.sh   # needs node and g++
```

This encodes a synthetic city with `web/js/roads.js`, decodes it again, then rasterises every level with the firmware's `road_raster.cpp`, unrotated and rotated. It checks that point counts match and nothing is drawn outside the ring.

### Memory budget (ESP32-C3, 4 MB flash, ~320 KB RAM, no PSRAM)

| | Used |
|---|---|
| App flash | ~1.37 MB of 3 MB |
| Static RAM | ~61 KB |
| Frame buffer (RGB332) | 57.6 KB |
| Road layer cache | 14.4 KB (only while a road map is shown) |
| Road map file | LittleFS on the 896 KB `spiffs` partition |

### Web-flashable release image

Single `.bin` for [esptool-js](https://espressif.github.io/esptool-js/) and similar tools (ESP32-C3, 4 MB, flash at **0x0**):

```bash
chmod +x scripts/merge-firmware.sh   # once
./scripts/merge-firmware.sh
```

Writes `release/plane-radar-merged.bin`. Skip rebuild if firmware is already built:

```bash
./scripts/merge-firmware.sh --no-build
```

Or via PlatformIO only (output: `.pio/build/supermini/firmware-merged.bin`):

```bash
pio run -e supermini
pio run -t merge -e supermini
```

Put the board in download mode (hold **BOOT**, tap **RESET**), then flash with Chrome/Edge over USB.

### CI and releases (GitHub Actions)

| Workflow | When | Output |
|----------|------|--------|
| [Build](.github/workflows/build.yml) | Pull requests and pushes to branches other than `main` | Host tests + firmware; artifact `plane-radar-supermini` (30 days) |
| [Release](.github/workflows/release.yml) | **Every push to `main`** (or run by hand) | Host tests + firmware, then a GitHub Release with the next version |

**Versioning:** each push to `main` bumps the patch version (`v1.0.0` → `v1.0.1` …; the first release is `v1.0.0`). The version is built into the firmware and shown in the web UI. To bump the minor or major version, open **Actions → Release → Run workflow** and pick `minor` or `major`. Releases are skipped for documentation-only changes (`*.md`, `LICENSE`), and for commits whose message contains `[skip release]`.

**Release assets:**

| File | Flash at | Use it for |
|------|----------|------------|
| `plane-radar-vX.Y.Z-full.bin` | `0x0` | First install or a clean start (wipes Wi‑Fi and settings) |
| `plane-radar-vX.Y.Z-app.bin` | `0x10000` | Updating a radar that already runs Plane Radar (keeps Wi‑Fi, settings and road map) |
| `SHA256SUMS.txt` | | Checksums |

**On a fork:** GitHub disables Actions on forks until you turn them on. Open your fork's **Actions** tab and click **"I understand my workflows, go ahead and enable them"**. The release job uses the built-in `GITHUB_TOKEN` (the workflow requests `contents: write`). If releases fail with a permissions error, set **Settings → Actions → General → Workflow permissions** to *Read and write*.

## Dependencies

- [LovyanGFX](https://github.com/lovyan03/LovyanGFX)
- [WiFiManager](https://github.com/tzapu/WiFiManager)
- [ArduinoJson](https://github.com/bblanchon/ArduinoJson)
- Web UI: [Preact](https://preactjs.com) + [htm](https://github.com/developit/htm) (vendored, ~5 KB gz); [Leaflet](https://leafletjs.com) and map tiles load from the internet only for the location map
- Map data: [OpenStreetMap](https://www.openstreetmap.org/copyright) via the [Overpass API](https://overpass-api.de) and [Nominatim](https://nominatim.org) (place search), fetched by your browser
