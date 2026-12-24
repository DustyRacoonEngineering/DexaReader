# DexaReader

**An open-source, 100% client-side viewer and analyzer to open raw Hologic DXA archive files (`.p04` / `.r04`, `.p0x` / `.r0x`) directly in your browser.**

* **Live Web App (100% Local in Browser):** [dustyracoonengineering.github.io/DexaReader](https://dustyracoonengineering.github.io/DexaReader/)
* **Try the 3-Scan Synthetic Demo:** [dustyracoonengineering.github.io/DexaReader/?demo=1](https://dustyracoonengineering.github.io/DexaReader/?demo=1)

![DexaReader Workstation — Synthetic Phantom Demo](assets/preview-workstation.png)
*Screenshot uses 100% mathematically generated synthetic phantom data—no real personal health data is included in this repository.*

Drop an exported **Hologic Horizon / Discovery APEX Archive** folder (with **one or multiple scans**) straight into your browser to inspect high-resolution body composition maps, skeletal BMD radiographs, soft-tissue & lung attenuation, hidden subcutaneous/visceral abdominal fat (VAT/SAT/TAT), radiation dose, scanner QC status, and multi-year trends—**without your medical files ever leaving your computer**.

---

## Features

* **100% Local & Privacy-First:** Pure static HTML/CSS/JS—no backend server, no cloud uploads, no analytics. Works on GitHub Pages or completely offline by double-clicking `index.html`.
* **Multi-Scan Archive Support:** Drop an entire Hologic Archive USB folder containing multiple historical scans. DexaReader automatically finds every `.p0x` file, pairs matching `.r0x` fan-beam detector files, sorts chronologically, and builds longitudinal trend charts and scan-to-scan diffs.
* **7 Interactive Imaging Layers:**
  1. **Color Body Composition** (`0x0172`) — high-res fat / lean / bone map at true physical aspect ratio
  2. **Skeletal / BMD Radiograph** (`0x0176`) — bone & tissue Q-map with live Window/Level contrast
  3. **Soft Tissue & Organs** (`0x0174`) — attenuation map showing lungs, heart silhouette, and contour
  4. **Pure % Fat Heatmap** — isolates soft-tissue adipose distribution with bone muted
  5. **Scanner Classification Mask** (`0x0454`) — bone, near-bone soft tissue, and calibration baseline pixels
  6. **Raw 140 kVp Fan-Beam X-Ray** (`.r0x`) — stitched multi-pass high-energy detector radiograph
  7. **Raw 100 kVp Fan-Beam X-Ray** (`.r0x`) — stitched multi-pass low-energy detector radiograph
* **Workstation Tools:** Live pixel composition probe, horizontal cross-section slice profiler (click to lock height), zoom/pan, physical cm/inch ruler, Hologic 14-vertex ROI lines (`0x0144`), Android/Gynoid/VAT boxes, and 10 cm grid.
* **Beyond the Clinic PDF:**
  * Full **L4–L5 Abdominal Fat Breakdown** (`0x04bc`): Visceral (VAT), Subcutaneous (SAT), Total Abdominal (TAT), VAT/SAT ratio, and concentric InnerCore™ abdominal wall shells.
  * **Entered vs. DXA-Measured Weight / BMI Check** + extra indices (`(Lean+BMC)/H²`, `Appendicular (Lean+BMC)/H²`, LMI, ALMI, FMI).
  * **Radiation Dose & Scanner QC Audit:** kVp, mA, scan duration, mAs, entrance air kerma (µGy), DAP (mGy·cm²), calibration profile, and dynamically computed spine-phantom attenuation drift.
* **Built-In Privacy Mode (`Hide PII`):** Redact patient name, DOB, patient ID, facility, operator, and serial number on screen and in PNG/JSON exports with one click before taking screenshots.
* **3-Scan Synthetic Demo:** Click **Load 3-Scan Synthetic Demo** to explore every imaging layer and trend chart using 100% mathematically generated phantom data—zero real health data is included in this repository.

---

## Quick Start

### Option A: Browser Viewer (No Install Required)
1. Clone or download this repository (or host it on **GitHub Pages**).
2. Open [`index.html`](index.html) directly in Chrome, Edge, Firefox, or Safari.
3. Drag and drop your Hologic APEX Archive folder (or individual `.p0x` / `.r0x` files)—or click **Load 3-Scan Synthetic Demo** to try it first.

### Option B: Python CLI (Batch PNG & JSON Exports)
The companion CLI uses only the Python 3 standard library (zero `pip install` needed):

```bash
# Process an entire Hologic APEX Archive folder (one or multiple scans)
python cli/extract_dexa.py /path/to/Hologic_Archive_USB --out ./exports

# Process a single scan (.r04 is optional)
python cli/extract_dexa.py SCAN001.p04 SCAN001.r04 --out ./exports

# Export JSON only with PII redacted
python cli/extract_dexa.py /path/to/Archive --no-images --anonymize --out ./exports

# Export anonymized structural diagnostics only (safe to share in GitHub Issues)
python cli/extract_dexa.py SCAN001.p04 --diagnostics --out ./exports
```

---

## How to Get Your Raw Hologic Scan Files (APEX Archive)

Most DXA clinics hand out only a summary PDF by default, so you will need to ask the technician to export your **Raw Scan Archive** to a USB drive (or send it as a ZIP).

On a **Hologic Horizon / Discovery** workstation running **Hologic APEX** software:

1. **Select Archive:** From the main APEX screen, click **Archive** *(important: this is distinct from **System Backup**, which only saves calibration and configuration databases without scan images)*.
2. **Select patients and destination:** Highlight one or multiple scans you want to copy and select your destination (a **USB drive**, removable media, secondary internal drive, or network drive).
3. You will receive one or more scan folders containing proprietary `.p0x` (processed/analysis) and `.r0x` (raw fan-beam detector) files alongside `index.mdb` / `label.dat`.
4. Drop that entire exported folder directly into **DexaReader**!

> **Tip:** Both `.p0x` and `.r0x` are useful—`.p0x` alone gives you all 5 primary imaging layers and every clinical/QC metric, while including the matching `.r0x` unlocks the stitched raw 140 kVp and 100 kVp fan-beam radiographs.

---

## File Format & Parsing Documentation

Want to know what is inside `.p0x` / `.r0x` files, how the little-endian TLV container works, or the exact binary offsets for imaging maps, RLE masks, VAT/SAT tables, and 7-pass fan-beam stitching?

See the full technical specification in **[docs/FILE_FORMAT.md](docs/FILE_FORMAT.md)**.

---

## Scanner Compatibility & Reporting Issues

* **Tested & Supported:** Hologic Horizon Whole-Body scans (`.p0x` / `.r0x`, APEX 5.x).
* **Not Yet Supported:** Regional Spine / Hip / Forearm scans, GE Lunar (`.dfb` / enCORE), and DICOM DXA exports.

If your Hologic Whole-Body scan fails to parse or misses fields on a different APEX or hardware version:
1. Click **Diagnostics** in the viewer header (or run `python cli/extract_dexa.py your_scan.p04 --diagnostics`).
2. Review the output—it contains **only TLV tag IDs, byte lengths, grid dimensions, and software versions** (zero patient data, zero names, zero images).
3. Open a GitHub Issue and paste the anonymized diagnostics JSON.

---

## Privacy & Git Safety

* Never commit your personal scan files or PDFs to a public repository. This repo's `.gitignore` blocks `*.p0*`, `*.r0*`, `*.mdb`, `*.dat`, `*.pdf`, `scan_data.js`, and `dexa_extracted.json` by default.
* All parsing in `index.html` happens strictly in client-side browser memory (`ArrayBuffer` / `DataView`).

---

## Disclaimer & License

**Medical & Non-Affiliation Disclaimer:** DexaReader is an independent, open-source project built for educational and personal exploration of user-owned DXA export files. It is **not a medical device**, is not FDA-cleared, and is **not affiliated with, endorsed by, or supported by Hologic, Inc.** Do not use this software for clinical diagnosis or medical decision-making; consult a qualified healthcare professional for medical interpretation of your scan.

Licensed under the [MIT License](LICENSE).
