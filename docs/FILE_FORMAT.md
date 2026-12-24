# Hologic DXA Archive File Format & Parsing Reference

This document describes the proprietary binary format of **Hologic APEX** Whole-Body DXA archive exports (`.p0x` and `.r0x` files) as reverse-engineered through clean-room binary inspection of user-owned export files for **DexaReader**.

> **Scope & Compatibility:** Tested primarily against **Hologic Horizon** Whole-Body scans exported from **APEX 5.x** (e.g., `APEX 5.6.x` / `SW 13.6.x`). Exact record offsets, optional tags, and grid dimensions may vary across older APEX versions, other Hologic hardware generations (Discovery / QDR), or non-whole-body scan modes (AP Spine, Hip/Femur, Forearm).

---

## 1. APEX Archive Directory Layout

When scans are exported using **APEX → Archive** (to a USB drive, folder, or disc), Hologic creates a directory structure similar to:

```text
ArchiveRoot/
├── index.mdb                  # Microsoft Access database indexing archived patients & scans
├── label.dat                  # Small archive volume metadata file
└── <YYMMDDHHMMSS>/            # One subdirectory per archived scan (timestamped)
    ├── <SCANID>.p04           # Processed / analyzed scan TLV archive (primary file)
    └── <SCANID>.r04           # Raw fan-beam detector TLV archive (optional for viewing)
```

* **`.pXX` (Processed / Analysis File):** Contains all patient/scan metadata, scanner configuration, calibration & QC logs, structured clinical tables (BMD, Body Composition, VAT/SAT/TAT, Indices), ROI vertices, tissue classification mask, preview radiograph, and the three high-resolution `float64` imaging matrices. **This file alone is sufficient** for DexaReader's 5 primary imaging layers and all clinical/QC analytics.
* **`.rXX` (Raw Detector File):** Contains the raw multi-pass dual-energy fan-beam detector counts (`uint16`) and pass-stitching geometry. Including the paired `.rXX` unlocks the stitched **140 kVp** and **100 kVp** raw radiograph layers and provides exact `raw_cols` / `raw_rows` dimensions directly.
* **Numeric Extension (`04`, `01`, `02`, etc.):** Identifies the scan sequence/type within the archive (Whole Body scans commonly use `.p04` / `.r04`, though DexaReader matches any `.pNN` / `.rNN` pair by shared stem and numeric suffix).
* **`index.mdb` & `label.dat`:** Not required by DexaReader; every `.pXX` file is self-contained.

---

## 2. Binary Container Structure (Little-Endian TLV)

Both `.p0x` and `.r0x` files are unencrypted sequences of **Tag-Length-Value (TLV)** records packed back-to-back in **little-endian** byte order:

```text
Offset   Size     Type     Field
───────────────────────────────────────────────────────────────
0x00     2 bytes  uint16   tag           Record identifier (e.g. 0x0172)
0x02     4 bytes  uint32   total_length  Total record size in bytes INCLUDING this 6-byte header
0x06     N bytes  bytes    payload       Raw payload (N = total_length - 6)
```

### Parsing Loop
```python
pos = 0
records = {}
while pos + 6 <= len(data):
    tag, total_length = struct.unpack_from('<HI', data, pos)
    if total_length < 6 or pos + total_length > len(data):
        break
    records[tag] = data[pos + 6 : pos + total_length]
    pos += total_length
```

A typical Whole-Body `.p04` contains ~145 TLV records (~11.5 MB), dominated by the three `float64` imaging maps (`~3.74 MB` each). A typical `.r04` contains ~24 TLV records (~2.6 MB), dominated by the raw detector array (`0x00de`).

---

## 3. `.p0x` Processed / Analysis File Tag Reference

### 3.1 Geometry, Scanner Configuration & Calibration

| Tag | Encoding / Format | Description |
| :--- | :--- | :--- |
| `0x0038` | Null-terminated ASCII float | X pixel step size in mm (`step_x_mm`, typically `~1.024217 mm`) |
| `0x0039` | Null-terminated ASCII float | Y scan line step size in mm (`step_y_mm`, typically `~13.030500 mm`) |
| `0x0145` | Null-separated ASCII `key=value` list | Scanner configuration table: `customer` (facility), `serial_number`, `hardware_version`, `software_version`, `apex_version`, `UDI`, `last_qc_date`, `last_stepphantom_date`, `last_airscan_date`, `last_service_date`, `last_flattening_date`, etc. |
| `0x0150` | Null-terminated ASCII | Scan protocol path (e.g., `C:\QDR\scanpro\WBxxxx.PRO`) |
| `0x0158` | Null-terminated ASCII | Step-phantom calibration profile name (fallback if absent from `0x046b`) |
| `0x015d` | Newline-separated ASCII `key = value` | Calibration constants including `ACF` and `BCF` |
| `0x0434` | `float64` (LE) | Tissue calibration `k` factor |
| `0x0435` | `float64` (LE) | Tissue calibration `d0` baseline |
| `0x046b` | Plaintext ASCII log | Step-phantom and spine-phantom attenuation calibration report (see §3.7) |

### 3.2 Patient & Scan Metadata

| Tag | Encoding / Format | Description |
| :--- | :--- | :--- |
| `0x03e9` | UTF-16LE | Internal patient key / GUID |
| `0x03ea` | UTF-16LE | Patient last name |
| `0x03eb` | UTF-16LE | Patient first name |
| `0x03f0` | ASCII | Date of birth |
| `0x03f1` | `uint32` (LE) | Sex ASCII code (`77` = `'M'` Male, `70` = `'F'` Female) |
| `0x03f2` | ASCII | Ethnicity code |
| `0x03f3` | UTF-16LE | Referring physician |
| `0x0403` | `float64` (LE) | Clinic-entered patient weight in kg |
| `0x0404` | `float64` (LE) | Patient height in cm |
| `0x0406` | `float64` (LE) | Exact decimal age at scan (years) |
| `0x041b` | UTF-16LE | Internal scan ID |
| `0x041c` | UTF-16LE | Scanner serial number |
| `0x041d` | ASCII | Analysis timestamp |
| `0x041f` | ASCII | Scan acquisition date/time |
| `0x0424` | UTF-16LE | Linked baseline/comparison scan ID (if any) |
| `0x042d` | UTF-16LE | Operator ID / initials |

### 3.3 Radiation Dose & Exposure

| Tag | Encoding / Format | Description |
| :--- | :--- | :--- |
| `0x048c` | `float64` (LE) | Dose Area Product (DAP) in `mGy·cm²` |
| `0x0490` | `float64` (LE) | Entrance air kerma / dose in `mGy` (`× 1000` for `µGy`) |
| `0x0491` | `uint32` (LE) | Scan duration in centiseconds (`value / 100.0` = seconds) |
| `0x0492` | `float64` (LE) | Peak X-ray tube voltage (`kVp`, typically `140`) |
| `0x0493` | `float64` (LE) | X-ray tube current (`mA`, typically `2.5`) |
| `0x0494` | `uint32` (LE) | Total tube exposure in `0.01 mAs` (`value / 100.0` = `mAs`) |

### 3.4 High-Resolution Float64 Imaging Matrices (`0x0172`, `0x0174`, `0x0176`)

All three high-resolution whole-body maps share an identical binary layout:

```text
Offset   Size         Type         Field
──────────────────────────────────────────────────────────────────
0x00     4 bytes      uint32 (LE)  H  (image height in rows, e.g. 667)
0x04     4 bytes      uint32 (LE)  W  (image width in cols, e.g. 701)
0x08     32 bytes     zeros        Reserved header padding
0x28     W * H * 8 B  float64 (LE) Row-major pixel matrix (top-to-bottom, left-to-right)
```

| Tag | Layer Name | Pixel Semantics |
| :--- | :--- | :--- |
| `0x0172` | **Body Composition Map** | Pixels where `0x0174 <= 0` are background air. Inside the body: values `>= 0` represent local soft-tissue **% Fat** (`0` = pure lean → `85+` = high adipose); values `< 0` represent **bone density index** (`0` → `-100` dense bone). |
| `0x0174` | **Soft-Tissue Attenuation Map** | `<= 0` = background air; `> 0` (typically `0.5`–`4.6`) = soft-tissue attenuation. Reveals body silhouette, lower-attenuation lung fields, heart shadow, and diaphragm. Also serves as the exact body mask for `0x0172`. |
| `0x0176` | **Skeletal / BMD Q-Map** | Dual-energy bone & tissue Q-density map. Windowing between the 0.5th and 99.6th percentiles produces a crisp skeletal radiograph. |

### 3.5 Preview Radiograph (`0x0046`) & RLE Tissue Mask (`0x0454`)

* **Tag `0x0046` (Scanner Preview Radiograph):**
  * Header (6 bytes): `<3H` → `(width, height, flags)` (typically `318 × 750`).
  * Payload (`offset 6`): `width × height` raw `uint8` grayscale pixels.
* **Tag `0x0454` (Run-Length Encoded Tissue Classification Mask):**
  * Header: 19 bytes (skipped during stream decode).
  * Compressed byte stream starting at `offset 19`, decoding to `mask_w × mask_h` (`318 × 150`) `uint8` class labels:
    * Read control byte `ctrl`:
      * If `ctrl & 0x80` is set (**literal run**): copy the next `(ctrl & 0x7f) + 1` bytes verbatim.
      * Otherwise (**repeat run**): read one byte `val` and emit it `ctrl + 1` times.
  * Decoded pixel class values:
    * `0` — Near-bone soft tissue
    * `1` — Bone
    * `2` — Background air
    * `3` — Pure soft-tissue calibration baseline

### 3.6 Whole-Body ROI Segmentation Lines (`0x0144`)

Tag `0x0144` stores 128 little-endian `uint16` values (256 bytes). Starting at `uint16` index `21` (byte offset `42`), it contains **14 `(x, y)` control vertices** in the `mask_w × mask_h` (`318 × 150`) analysis coordinate grid:

* **Neck cut:** Horizontal line at `y = pt[0].y` across the scan width
* **Left / Right arm cuts:** `pt[0] → pt[6] → pt[11]` and `pt[3] → pt[9] → pt[13]`
* **Thoracic / Lumbar spine box:** `pt[1] → pt[4] → pt[7]`, `pt[2] → pt[5] → pt[8]`, and T/L divider `pt[4] → pt[5]`
* **Pelvis triangle:** `pt[6] → pt[9]`, `pt[6] → pt[10]`, `pt[9] → pt[10]`
* **Leg midline divider:** `pt[10] → pt[12]`

**Derived Android / Gynoid / VAT Regions:**
Using `y_neck = pt[0].y / mask_h` and `y_pelvis = pt[6].y / mask_h`:
* **Android height:** `H_and = 0.20 × (y_pelvis - y_neck)`, spanning `[y_pelvis - H_and, y_pelvis]` between `pt[6].x` and `pt[9].x`.
* **L4–L5 VAT slice:** Height `4 × step_y_mm` (`~5.21 cm`), positioned ~`1 cm` above the iliac crest (`y_pelvis`).
* **Gynoid box:** Height `2.0 × H_and`, starting `1.5 × H_and` below `y_pelvis`.

### 3.7 Structured Clinical Result Tables (`0x04b6`, `0x04b7`, `0x04bc`, `0x04bd`)

All clinical tables store IEEE-754 little-endian `float64` values at full double precision:

1. **Tag `0x04b6` — Bone Mineral Density (BMD) by Region:**
   * 12 fixed-size records of **82 bytes** starting at byte offset `456`.
   * Inside each record, at relative offset `+42`, unpack `<3d`: `(area_cm2, bmc_g, bmd_g_cm2)`.
   * Region order: `Total`, `Subtotal`, `Head`, `L Arm`, `R Arm`, `L Ribs`, `R Ribs`, `T Spine`, `L Spine`, `Pelvis`, `L Leg`, `R Leg`.
2. **Tag `0x04b7` — Body Composition by Region:**
   * 8 fixed-size records of **74 bytes** starting at byte offset `492`.
   * Inside each record, at relative offset `+42`, unpack `<4d`: `(fat_g, lean_plus_bmc_g, total_g, pct_fat)`.
   * Region order: `Total`, `Head`, `L Arm`, `R Arm`, `Trunk`, `L Leg`, `R Leg`, `Subtotal`.
   * Pure Lean Mass is computed as `lean_g = lean_plus_bmc_g - bmc_g` (where Trunk BMC is the sum of `L Ribs + R Ribs + T Spine + L Spine + Pelvis` from `0x04b6`).
3. **Tag `0x04bc` — Android / Gynoid / InnerCore™ Abdominal Layers & VAT/SAT/TAT:**
   * 6 fixed-size records of **74 bytes** starting at byte offset `492` (`<4d` at `+42`: `fat_g, lean_plus_bmc_g, total_g, pct_fat`):
     1. `Android + Gynoid Combined`
     2. `Android (A)`
     3. `Gynoid (G)`
     4. `L4-L5 Slice: Outer Skin (Total Abdomen)`
     5. `L4-L5 Slice: Outer Abdominal Muscle Wall`
     6. `L4-L5 Slice: Inner Abdominal Cavity`
   * Immediately following at byte offset `936`, unpack `<12d`:
     * `[0..2]`: Visceral Adipose Tissue — `vat_area_cm2`, `vat_mass_g`, `vat_volume_cm3`
     * `[3..5]`: Total Abdominal Adipose — `tat_area_cm2`, `tat_mass_g`, `tat_volume_cm3`
     * `[6..8]`: Subcutaneous Adipose Tissue — `sat_area_cm2`, `sat_mass_g`, `sat_volume_cm3`
     * `[9..10]`: Two stored abdominal contour/circumference-scale metrics (cm)
4. **Tag `0x04bd` — Adipose & Lean Indices:**
   * At byte offset `492`, unpack `<15d`:
     * `[0]` Total `% Fat`, `[1]` Entered-weight BMI, `[2]` A/G Ratio, `[3]` Android `% Fat`, `[4]` Gynoid `% Fat`, `[5]` `% Fat Trunk/Legs`, `[6]` Trunk/Limb Fat Mass Ratio, `[7]` Fat Mass Index (FMI), `[8]` Total Fat Mass (g), `[9]` `(Lean+BMC)/Height²`, `[10]` `Appendicular (Lean+BMC)/Height²`, `[11]` Total `Lean+BMC` (g), `[12]` Lean Mass Index (LMI), `[13]` Appendicular LMI (ALMI), `[14]` Total Lean Mass (g).
5. **Tag `0x046b` — Phantom Calibration & Spine QC Log:**
   * Plaintext report containing sections:
     * `Baseline Step Phantom Attenuations (<PROFILE_NAME>):` → parsed for calibration profile ID.
     * `Baseline Spine Attenuations (<MODEL_NAME>: #<SERIAL>):` followed by 6 space-separated float attenuations → parsed for scanner model and baseline attenuation `B0`.
     * `Current Spine Attenuations:` followed by 6 space-separated float attenuations → parsed for current attenuation `C0`.
     * Spine phantom attenuation drift is computed dynamically as `100.0 × (C0 - B0) / B0`.

---

## 4. `.r0x` Raw Fan-Beam Detector File & Pass Stitching

The `.r0x` file stores the raw dual-energy fan-beam detector passes captured as the C-arm sweeps back and forth over the scan table.

| Tag | Encoding / Format | Description |
| :--- | :--- | :--- |
| `0x003a` | `uint16` (LE) | `raw_cols` (e.g., `636`) |
| `0x003b` | `uint16` (LE) | `raw_rows` (e.g., `150`) |
| `0x00fb` | `uint16` (LE) | `n_lines` per sweep pass (e.g., `225`) |
| `0x007e` | `uint16[]` (LE) | Pass geometry table: `[version, n_passes, (dets_0, dir_0, ov_0, pad_0), ...]` (typically 7 passes of 126 active detectors with 24–28 detector overlaps) |
| `0x00de` | `uint16[]` (LE) | Raw detector sample matrix: `n_passes × n_lines` rows, each row containing 6 interleaved channels (`row_stride = total_u16 / (n_passes × n_lines)`, `ch_stride = row_stride / 6`, typically `780` and `130`). Channel `0` = high-energy (`140 kVp`), Channel `1` = low-energy (`100 kVp`). |

### Seamless Pass-Stitching Algorithm
1. **Compute horizontal pass offsets:** `x_0 = 0`, and `x_{i+1} = x_i + dets_i - ov_i`. Total stitched width `W_total = x_{n-1} + dets_{n-1}`.
2. **Correct bidirectional sweep direction:** For pass `p` and output row `line ∈ [0, n_lines - 1]`, if `dir_p == 1` (return sweep), read source row `n_lines - 1 - line`; otherwise read `line`.
3. **Feather-blend overlaps:** In the left overlap zone (`d < ov_{p-1}`) and right overlap zone (`d >= dets_p - ov_p`), apply linear ramp weights `(d + 0.5) / ov_left` and `(dets - d - 0.5) / ov_right` so adjacent passes blend without vertical seams.
4. **Normalize for display:** Window the stitched float array between its 1st and 99.6th percentiles into `[0, 255]`.

---

## 5. Physical Aspect Ratio & Geometry Scaling

Native DXA detector pixels are **non-square** (much taller in physical mm per row than per column):

```text
phys_width_cm  = (raw_cols × step_x_mm) / 10.0     # e.g., 636 × 1.024217 / 10 ≈ 65.14 cm
phys_height_cm = (raw_rows × step_y_mm) / 10.0     # e.g., 150 × 13.03050 / 10 ≈ 195.46 cm
aspect_ratio   = phys_height_cm / phys_width_cm    # ≈ 3.00 : 1
```

* **`.p0x`-only fallback:** Because `0x003a` and `0x003b` live in `.r0x`, when a user loads only `.p0x`, DexaReader derives `mask_w` from `0x0046` (or default `318`) and `mask_h` from `len(decoded_mask_0454) / mask_w` (or `preview_h / 5`), then computes `raw_cols = mask_w × 2` and `raw_rows = mask_h`—yielding the exact same physical dimensions.
* All canvas displays and exported PNGs stretch vertically to `aspect_ratio` so anatomical proportions and physical ruler measurements (`cm` / `in`) are 1:1 true to scale.

---

## 6. Contributing New Scanner / APEX Support

If you encounter a Hologic Whole-Body scan (or want to help add Spine/Hip support) where tags differ from the layout above:

1. Open the scan in **DexaReader** and click **Diagnostics** (or run `python cli/extract_dexa.py scan.p04 --diagnostics`).
2. Verify that the exported JSON contains **no personal information** (it outputs only tag IDs, byte lengths, grid dimensions, and APEX/SW version strings).
3. Open an issue or pull request referencing the scanner model, APEX version, and anonymized tag map.
