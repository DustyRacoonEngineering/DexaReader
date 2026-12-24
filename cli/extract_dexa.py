#!/usr/bin/env python3
"""
DexaReader CLI — Hologic Horizon / Discovery Raw DXA Extractor
Pure Python 3 standard library (zero third-party dependencies).

Accepts an exported Hologic APEX Archive directory (recursively discovering all
.p0x / .r0x scan pairs) or individual .p0x / .r0x file paths. Exports true-aspect-ratio
high-resolution PNGs, structured JSON metrics, and optional anonymized diagnostics.
"""

import argparse
import array
import json
import os
import re
import struct
import sys
import zlib
from pathlib import Path

LB_PER_KG = 2.20462262185


def load_tlv(path: Path) -> dict:
    data = path.read_bytes()
    pos = 0
    recs = {}
    total = len(data)
    while pos + 6 <= total:
        tag, length = struct.unpack_from('<HI', data, pos)
        if length < 6 or pos + length > total:
            break
        recs[tag] = data[pos + 6 : pos + length]
        pos += length
    return recs


def parse_utf16(b: bytes | None) -> str:
    if not b:
        return ''
    return b.decode('utf-16le', errors='ignore').split('\x00', 1)[0].strip()


def parse_ascii(b: bytes | None) -> str:
    if not b:
        return ''
    return b.decode('ascii', errors='ignore').split('\x00', 1)[0].strip()


def read_f64(b: bytes | None, off: int = 0) -> float | None:
    if not b or off + 8 > len(b):
        return None
    val = struct.unpack_from('<d', b, off)[0]
    return val if val == val else None


def read_u32(b: bytes | None, off: int = 0) -> int | None:
    if not b or off + 4 > len(b):
        return None
    return struct.unpack_from('<I', b, off)[0]


def read_u16(b: bytes | None, off: int = 0) -> int | None:
    if not b or off + 2 > len(b):
        return None
    return struct.unpack_from('<H', b, off)[0]


def save_png(path: Path, w: int, h: int, data_bytes: bytes | bytearray, color_type: int = 2) -> None:
    def chunk(tag: bytes, payload: bytes) -> bytes:
        return (
            struct.pack('>I', len(payload))
            + tag
            + payload
            + struct.pack('>I', zlib.crc32(tag + payload) & 0xFFFFFFFF)
        )

    ihdr = struct.pack('>IIBBBBB', w, h, 8, color_type, 0, 0, 0)
    bpp = 3 if color_type == 2 else 1
    stride = w * bpp
    rows = bytearray()
    mv = memoryview(data_bytes)
    for y in range(h):
        rows.append(0)
        rows.extend(mv[y * stride : (y + 1) * stride])
    idat = zlib.compress(bytes(rows), 6)
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', idat) + chunk(b'IEND', b'')
    path.write_bytes(png)


def resize_vertical_bilinear_rgb(src: bytearray, w: int, h_src: int, h_dst: int) -> bytearray:
    dst = bytearray(w * h_dst * 3)
    scale = (h_src - 1) / max(1, h_dst - 1)
    row_stride = w * 3
    for yd in range(h_dst):
        ys = yd * scale
        y0 = int(ys)
        y1 = min(h_src - 1, y0 + 1)
        frac = ys - y0
        if frac < 1e-6 or y0 == y1:
            dst[yd * row_stride : (yd + 1) * row_stride] = src[y0 * row_stride : (y0 + 1) * row_stride]
        else:
            inv = 1.0 - frac
            o0 = y0 * row_stride
            o1 = y1 * row_stride
            od = yd * row_stride
            for i in range(row_stride):
                dst[od + i] = int(src[o0 + i] * inv + src[o1 + i] * frac + 0.5)
    return dst


def resize_vertical_bilinear_gray(src: bytes | bytearray, w: int, h_src: int, h_dst: int) -> bytearray:
    dst = bytearray(w * h_dst)
    scale = (h_src - 1) / max(1, h_dst - 1)
    for yd in range(h_dst):
        ys = yd * scale
        y0 = int(ys)
        y1 = min(h_src - 1, y0 + 1)
        frac = ys - y0
        if frac < 1e-6 or y0 == y1:
            dst[yd * w : (yd + 1) * w] = src[y0 * w : (y0 + 1) * w]
        else:
            inv = 1.0 - frac
            o0 = y0 * w
            o1 = y1 * w
            od = yd * w
            for i in range(w):
                dst[od + i] = int(src[o0 + i] * inv + src[o1 + i] * frac + 0.5)
    return dst


def hologic_color(v: float, is_body: bool) -> tuple[int, int, int]:
    if not is_body:
        return (0, 0, 0)
    if v >= 0:
        t = min(1.0, v / 85.0)
        return (255, int(255 * (t ** 0.85)), 0)
    t = min(1.0, -v / 100.0)
    if t < 0.30:
        u = t / 0.30
        return (int(255 * (1 - 0.55 * u)), 0, int(255 * u))
    if t < 0.65:
        u = (t - 0.30) / 0.35
        return (int(115 * (1 - u)), int(45 * u), 255)
    u = (t - 0.65) / 0.35
    return (0, int(45 + 210 * u), 255)


def fat_heatmap_color(v: float, is_body: bool) -> tuple[int, int, int]:
    if not is_body:
        return (8, 10, 14)
    if v < 0:
        t = min(1.0, -v / 100.0)
        return (int(28 + 30 * t), int(48 + 55 * t), int(85 + 95 * t))
    t = min(1.0, v / 80.0)
    if t < 0.25:
        u = t / 0.25
        return (int(15 + 15 * u), int(80 + 100 * u), int(120 - 20 * u))
    if t < 0.55:
        u = (t - 0.25) / 0.30
        return (int(30 + 215 * u), int(180 + 20 * u), int(100 - 80 * u))
    if t < 0.82:
        u = (t - 0.55) / 0.27
        return (255, int(200 - 110 * u), int(20 - 15 * u))
    u = (t - 0.82) / 0.18
    return (255, int(90 + 165 * u), int(5 + 190 * u))


def decode_rle_mask(b: bytes, max_pixels: int) -> bytes:
    pos = 19
    out = bytearray()
    while pos < len(b) and len(out) < max_pixels:
        ctrl = b[pos]
        pos += 1
        if ctrl & 0x80:
            cnt = (ctrl & 0x7F) + 1
            out.extend(b[pos : pos + cnt])
            pos += cnt
        else:
            if pos >= len(b):
                break
            val = b[pos]
            pos += 1
            out.extend([val] * (ctrl + 1))
    return bytes(out[:max_pixels])


def stitch_r0x_channel(r_recs: dict, ch: int):
    if 0x00DE not in r_recs or 0x007E not in r_recs or 0x00FB not in r_recs:
        return None
    arr_de = array.array('H')
    arr_de.frombytes(r_recs[0x00DE])
    h7e = struct.unpack(f'<{len(r_recs[0x007E]) // 2}H', r_recs[0x007E])
    n_passes = h7e[1]
    if n_passes < 1 or 2 + n_passes * 4 > len(h7e):
        return None
    passes = [(h7e[2 + i * 4], h7e[2 + i * 4 + 1], h7e[2 + i * 4 + 2]) for i in range(n_passes)]
    n_lines = read_u16(r_recs[0x00FB], 0)
    if not n_lines:
        return None

    total_rows = n_passes * n_lines
    row_stride = len(arr_de) // total_rows
    ch_stride = row_stride // 6
    if ch_stride < passes[0][0]:
        return None

    offsets = [0]
    for i in range(n_passes - 1):
        dets, _, ov = passes[i]
        offsets.append(offsets[-1] + dets - ov)
    total_w = offsets[-1] + passes[-1][0]

    acc = [0.0] * (n_lines * total_w)
    wgt = [0.0] * (n_lines * total_w)
    for p_idx in range(n_passes):
        dets, direction, ov_right = passes[p_idx]
        ov_left = passes[p_idx - 1][2] if p_idx > 0 else 0
        x0 = offsets[p_idx]
        for line in range(n_lines):
            r_idx = p_idx * n_lines + (n_lines - 1 - line if direction else line)
            base = r_idx * row_stride + ch * ch_stride
            row_off = line * total_w + x0
            for d in range(dets):
                w = 1.0
                if ov_left > 0 and d < ov_left:
                    w = (d + 0.5) / ov_left
                if ov_right > 0 and d >= dets - ov_right:
                    w = min(w, (dets - d - 0.5) / ov_right)
                acc[row_off + d] += arr_de[base + d] * w
                wgt[row_off + d] += w

    stitched = [acc[i] / wgt[i] if wgt[i] > 0 else 0.0 for i in range(n_lines * total_w)]
    return total_w, n_lines, stitched


def parse_phantom_qc(text: str) -> dict:
    res = {'model': None, 'calibration_profile': None, 'spine_drift_pct': None}
    if not text:
        return res
    m_cal = re.search(r'Baseline Step Phantom Attenuations\s*\(([^)]+)\)', text, re.I)
    if m_cal:
        res['calibration_profile'] = m_cal.group(1).strip()
    m_mod = re.search(r'Baseline Spine Attenuations\s*\(([^:)]+)', text, re.I)
    if m_mod:
        raw = m_mod.group(1).strip()
        res['model'] = raw if raw.lower().startswith('hologic') else f'Hologic {raw}'
    m_base = re.search(r'Baseline Spine Attenuations[^\n]*\n\s*([0-9.\s]+)', text, re.I)
    m_cur = re.search(r'Current Spine Attenuations[^\n]*\n\s*([0-9.\s]+)', text, re.I)
    if m_base and m_cur:
        b_vals = [float(x) for x in m_base.group(1).split() if x]
        c_vals = [float(x) for x in m_cur.group(1).split() if x]
        if b_vals and c_vals and b_vals[0] > 0:
            res['spine_drift_pct'] = round(100.0 * (c_vals[0] - b_vals[0]) / b_vals[0], 3)
    return res


def discover_scan_pairs(inputs: list[Path]) -> list[tuple[Path, Path | None]]:
    p_files: dict[tuple[Path, str], Path] = {}
    r_files: dict[tuple[Path, str], Path] = {}
    r_by_stem: dict[str, tuple[Path, str]] = {}

    def register(path: Path) -> None:
        m_p = re.match(r'^(.+)\.p(\d{2})$', path.name, re.I)
        m_r = re.match(r'^(.+)\.r(\d{2})$', path.name, re.I)
        if m_p:
            stem = f'{m_p.group(1).upper()}_{m_p.group(2)}'
            p_files[(path.parent.resolve(), stem)] = path
        elif m_r:
            stem = f'{m_r.group(1).upper()}_{m_r.group(2)}'
            key = (path.parent.resolve(), stem)
            r_files[key] = path
            r_by_stem.setdefault(stem, key)

    for item in inputs:
        if item.is_dir():
            for root, _, files in os.walk(item):
                for fname in files:
                    register(Path(root) / fname)
        elif item.is_file():
            register(item)

    used_r = set()
    pairs: list[tuple[Path, Path | None]] = []
    for key, p_path in sorted(p_files.items(), key=lambda kv: str(kv[1])):
        r_path = None
        if key in r_files:
            r_path = r_files[key]
            used_r.add(key)
        elif key[1] in r_by_stem and r_by_stem[key[1]] not in used_r:
            rk = r_by_stem[key[1]]
            r_path = r_files[rk]
            used_r.add(rk)
        pairs.append((p_path, r_path))
    return pairs


def extract_scan(
    p_path: Path,
    r_path: Path | None,
    out_dir: Path,
    *,
    export_images: bool = True,
    anonymize: bool = False,
    diagnostics_only: bool = False,
) -> dict:
    p = load_tlv(p_path)
    r = load_tlv(r_path) if r_path else None
    warnings: list[str] = []

    protocol = parse_ascii(p.get(0x0150))
    if 0x0172 not in p or 0x0174 not in p or 0x0176 not in p:
        raise ValueError(
            f'{p_path.name} (protocol={protocol or "unknown"}) does not contain Whole Body maps (0x0172/0x0174/0x0176).'
        )

    cfg = {}
    if 0x0145 in p:
        for s in p[0x0145].split(b'\x00'):
            line = s.decode('ascii', errors='replace')
            if '=' in line:
                k, v = line.split('=', 1)
                cfg[k.strip()] = v.strip()

    cal = {}
    for line in parse_ascii(p.get(0x015D)).splitlines():
        if '=' in line:
            k, v = line.split('=', 1)
            cal[k.strip()] = v.strip()

    phantom_qc = parse_phantom_qc(parse_ascii(p.get(0x046B)))
    cal_profile = phantom_qc['calibration_profile'] or parse_ascii(p.get(0x0158))

    # High-res maps
    H, W = struct.unpack_from('<2I', p[0x0172], 0)
    m72 = array.array('d'); m72.frombytes(p[0x0172][40 : 40 + W * H * 8])
    m74 = array.array('d'); m74.frombytes(p[0x0174][40 : 40 + W * H * 8])
    m76 = array.array('d'); m76.frombytes(p[0x0176][40 : 40 + W * H * 8])

    # Geometry & classification mask
    mask_w = 318
    preview_h = 750
    if 0x0046 in p and len(p[0x0046]) >= 6:
        pw, ph = struct.unpack_from('<2H', p[0x0046], 0)
        if 64 <= pw <= 2048:
            mask_w = pw
        if 64 <= ph <= 4096:
            preview_h = ph

    raw_cols = read_u16(r.get(0x003A), 0) if r else None
    raw_rows = read_u16(r.get(0x003B), 0) if r else None
    mask_h = raw_rows or (preview_h // 5) or 150
    mask_raw = None
    if 0x0454 in p:
        decoded = decode_rle_mask(p[0x0454], mask_w * max(mask_h, 512))
        if decoded and len(decoded) >= mask_w:
            if not raw_rows and len(decoded) % mask_w == 0:
                mask_h = len(decoded) // mask_w
            mask_raw = decoded[: mask_w * mask_h]

    raw_cols = raw_cols or (mask_w * 2)
    raw_rows = raw_rows or mask_h
    step_x_mm = float(parse_ascii(p.get(0x0038)) or 1.024217)
    step_y_mm = float(parse_ascii(p.get(0x0039)) or 13.0305)
    phys_w_cm = raw_cols * step_x_mm / 10.0
    phys_h_cm = raw_rows * step_y_mm / 10.0

    diagnostics = {
        'dexareader_schema': '1.0',
        'note': 'Anonymized structural diagnostics — no PII, no names, no scan IDs, no images.',
        'scanner_model': phantom_qc['model'] or 'Hologic DXA Scanner',
        'apex_version': cfg.get('apex_version', ''),
        'software_version': cfg.get('software_version', ''),
        'hardware_version': cfg.get('hardware_version', ''),
        'protocol_basename': os.path.basename(protocol) if protocol else '',
        'high_res_grid': [W, H],
        'analysis_grid': [mask_w, mask_h],
        'physical_cm': [round(phys_w_cm, 3), round(phys_h_cm, 3)],
        'has_raw_r0x': bool(r),
        'p_file_tags': [{'tag': f'0x{t:04x}', 'bytes': len(v)} for t, v in sorted(p.items())],
        'r_file_tags': [{'tag': f'0x{t:04x}', 'bytes': len(v)} for t, v in sorted(r.items())] if r else [],
    }
    if diagnostics_only:
        out_dir.mkdir(parents=True, exist_ok=True)
        diag_path = out_dir / f'{p_path.stem}_diagnostics.json'
        diag_path.write_text(json.dumps(diagnostics, indent=2), encoding='utf-8')
        return diagnostics

    # Clinical metrics
    bmd_names = [
        'Total', 'Subtotal', 'Head', 'L Arm', 'R Arm', 'L Ribs', 'R Ribs',
        'T Spine', 'L Spine', 'Pelvis', 'L Leg', 'R Leg',
    ]
    bmd_regions = {}
    if 0x04B6 in p and len(p[0x04B6]) >= 456 + len(bmd_names) * 82:
        b4b6 = p[0x04B6]
        for i, name in enumerate(bmd_names):
            rec = b4b6[456 + i * 82 : 456 + (i + 1) * 82]
            area, bmc, bmd = struct.unpack_from('<3d', rec, 42)
            bmd_regions[name] = {'area_cm2': area, 'bmc_g': bmc, 'bmd_g_cm2': bmd}
    else:
        warnings.append('Tag 0x04b6 (BMD regions) missing or unexpected size.')

    bca_names = ['Total', 'Head', 'L Arm', 'R Arm', 'Trunk', 'L Leg', 'R Leg', 'Subtotal']
    bca_regions = {}
    if 0x04B7 in p and len(p[0x04B7]) >= 492 + len(bca_names) * 74:
        b4b7 = p[0x04B7]
        for i, name in enumerate(bca_names):
            rec = b4b7[492 + i * 74 : 492 + (i + 1) * 74]
            fat, lb, tot, pfat = struct.unpack_from('<4d', rec, 42)
            if name in bmd_regions:
                bmc = bmd_regions[name]['bmc_g']
            elif name == 'Trunk' and 'Pelvis' in bmd_regions:
                bmc = sum(bmd_regions.get(k, {}).get('bmc_g', 0.0) for k in ('L Ribs', 'R Ribs', 'T Spine', 'L Spine', 'Pelvis'))
            else:
                bmc = 0.0
            bca_regions[name] = {
                'fat_g': fat, 'lean_g': lb - bmc, 'bmc_g': bmc,
                'lean_plus_bmc_g': lb, 'total_g': tot, 'pct_fat': pfat,
            }
    else:
        warnings.append('Tag 0x04b7 (body composition) missing or unexpected size.')

    subregions = {}
    abdominal_adipose = None
    sub_names = [
        'Android + Gynoid Combined',
        'Android (A)',
        'Gynoid (G)',
        'L4-L5 Slice: Outer Skin (Total Abdomen)',
        'L4-L5 Slice: Outer Abdominal Muscle Wall',
        'L4-L5 Slice: Inner Abdominal Cavity',
    ]
    if 0x04BC in p and len(p[0x04BC]) >= 492 + len(sub_names) * 74:
        b4bc = p[0x04BC]
        for i, name in enumerate(sub_names):
            rec = b4bc[492 + i * 74 : 492 + (i + 1) * 74]
            fat, lb, tot, pfat = struct.unpack_from('<4d', rec, 42)
            subregions[name] = {'fat_g': fat, 'lean_plus_bmc_g': lb, 'total_g': tot, 'pct_fat': pfat}
        if len(b4bc) >= 936 + 11 * 8:
            tail = struct.unpack_from('<12d', b4bc, 936)
            if tail[3] > 0 and tail[6] > 0:
                abdominal_adipose = {
                    'slice_thickness_cm': 4 * step_y_mm / 10.0,
                    'vat_area_cm2': tail[0], 'vat_mass_g': tail[1], 'vat_volume_cm3': tail[2],
                    'tat_area_cm2': tail[3], 'tat_mass_g': tail[4], 'tat_volume_cm3': tail[5],
                    'sat_area_cm2': tail[6], 'sat_mass_g': tail[7], 'sat_volume_cm3': tail[8],
                    'vat_to_sat_ratio': tail[0] / tail[6],
                    'vat_pct_of_tat': 100.0 * tail[0] / tail[3],
                    'sat_pct_of_tat': 100.0 * tail[6] / tail[3],
                    'stored_metric_9': tail[9],
                    'stored_metric_10': tail[10],
                }

    weight_kg_entered = read_f64(p.get(0x0403))
    height_cm = read_f64(p.get(0x0404))
    age_exact = read_f64(p.get(0x0406))
    dxa_mass_kg = bca_regions['Total']['total_g'] / 1000.0 if 'Total' in bca_regions else None
    h_m = height_cm / 100.0 if height_cm and height_cm > 0 else None

    indices = None
    if 0x04BD in p and len(p[0x04BD]) >= 492 + 15 * 8:
        iv = struct.unpack_from('<15d', p[0x04BD], 492)
        indices = {
            'total_pct_fat': iv[0],
            'bmi_entered_weight': iv[1],
            'bmi_dxa_measured_weight': dxa_mass_kg / (h_m * h_m) if dxa_mass_kg and h_m else None,
            'android_gynoid_ratio': iv[2],
            'android_pct_fat': iv[3],
            'gynoid_pct_fat': iv[4],
            'pct_fat_trunk_to_legs': iv[5],
            'trunk_to_limb_fat_mass_ratio': iv[6],
            'fat_mass_index_kg_m2': iv[7],
            'total_fat_mass_g': iv[8],
            'lean_plus_bmc_index_kg_m2': iv[9],
            'appen_lean_plus_bmc_index_kg_m2': iv[10],
            'total_lean_plus_bmc_g': iv[11],
            'lean_mass_index_kg_m2': iv[12],
            'appen_lean_mass_index_kg_m2': iv[13],
            'total_lean_mass_g': iv[14],
        }

    roi_pts = None
    if 0x0144 in p and len(p[0x0144]) >= 256:
        u144 = struct.unpack_from('<128H', p[0x0144], 0)
        roi_pts = [[u144[21 + i * 2], u144[21 + i * 2 + 1]] for i in range(14)]

    sex_code = read_u32(p.get(0x03F1))
    sex = 'Male' if sex_code == 77 else ('Female' if sex_code == 70 else 'Unspecified')

    dap = read_f64(p.get(0x048C))
    dose_mgy = read_f64(p.get(0x0490))
    scan_time_raw = read_u32(p.get(0x0491))
    mas_raw = read_u32(p.get(0x0494))

    # Export PNGs
    scan_datetime = parse_ascii(p.get(0x041F))
    raw_date = scan_datetime.split()[0] if scan_datetime else ''
    m_us = re.match(r'^(\d{1,2})/(\d{1,2})/(\d{4})$', raw_date)
    if m_us:
        scan_date_tag = f'{m_us.group(3)}-{int(m_us.group(1)):02d}-{int(m_us.group(2)):02d}'
    elif re.match(r'^\d{4}-\d{2}-\d{2}$', raw_date):
        scan_date_tag = raw_date
    else:
        scan_date_tag = (raw_date or p_path.stem).replace('/', '-').replace(':', '-')
    scan_out = out_dir / f'{scan_date_tag}_{p_path.stem}'
    scan_out.mkdir(parents=True, exist_ok=True)

    r04_grid = None
    if export_images:
        img_dir = scan_out / 'images'
        img_dir.mkdir(parents=True, exist_ok=True)
        h_phys = int(round(W * phys_h_cm / phys_w_cm))

        rgb_comp = bytearray(W * H * 3)
        rgb_fat = bytearray(W * H * 3)
        for i in range(W * H):
            is_body = m74[i] > 0.0
            c1 = hologic_color(m72[i], is_body)
            c2 = fat_heatmap_color(m72[i], is_body)
            rgb_comp[i * 3 : i * 3 + 3] = bytes(c1)
            rgb_fat[i * 3 : i * 3 + 3] = bytes(c2)

        save_png(img_dir / '01_body_composition_color.png', W, h_phys, resize_vertical_bilinear_rgb(rgb_comp, W, H, h_phys), 2)
        save_png(img_dir / '04_fat_percentage_heatmap.png', W, h_phys, resize_vertical_bilinear_rgb(rgb_fat, W, H, h_phys), 2)

        v76_sorted = sorted(m76)
        lo76 = v76_sorted[int(len(v76_sorted) * 0.005)]
        hi76 = v76_sorted[int(len(v76_sorted) * 0.996)]
        scale76 = 255.0 / max(1e-6, hi76 - lo76)
        gray76 = bytearray(max(0, min(255, int((v - lo76) * scale76))) for v in m76)
        save_png(img_dir / '02_skeleton_bmd_xray.png', W, h_phys, resize_vertical_bilinear_gray(gray76, W, H, h_phys), 0)

        gray74 = bytearray(
            0 if v <= 0 else int(255 * (max(0.0, min(1.0, (v - 0.5) / 4.1)) ** 1.35))
            for v in m74
        )
        save_png(img_dir / '03_soft_tissue_organs.png', W, h_phys, resize_vertical_bilinear_gray(gray74, W, H, h_phys), 0)

        if 0x0046 in p and len(p[0x0046]) >= 6 + mask_w * preview_h:
            b46 = p[0x0046][6 : 6 + mask_w * preview_h]
            h46_phys = int(round(mask_w * phys_h_cm / phys_w_cm))
            save_png(img_dir / '05_scanner_radiograph_preview.png', mask_w, h46_phys, resize_vertical_bilinear_gray(b46, mask_w, preview_h, h46_phys), 0)

        if mask_raw:
            h_mask_phys = int(round(mask_w * phys_h_cm / phys_w_cm))
            cmap = {0: (45, 165, 110), 1: (240, 248, 255), 2: (10, 12, 18), 3: (245, 110, 65)}
            rgb_mask = bytearray()
            for v in mask_raw:
                rgb_mask.extend(cmap.get(v, (128, 0, 128)))
            rgb_mask_tall = bytearray(mask_w * h_mask_phys * 3)
            for yd in range(h_mask_phys):
                ys = min(mask_h - 1, int(yd * mask_h / h_mask_phys))
                rgb_mask_tall[yd * mask_w * 3 : (yd + 1) * mask_w * 3] = rgb_mask[ys * mask_w * 3 : (ys + 1) * mask_w * 3]
            save_png(img_dir / '06_tissue_classification_mask.png', mask_w, h_mask_phys, rgb_mask_tall, 2)

        if r:
            for ch, fname in ((0, '07_raw_r0x_high_energy_140kvp.png'), (1, '08_raw_r0x_low_energy_100kvp.png')):
                res = stitch_r0x_channel(r, ch)
                if res:
                    rw, rh, arr_v = res
                    r04_grid = [rw, rh]
                    rh_phys = int(round(rw * phys_h_cm / phys_w_cm))
                    sv = sorted(arr_v)
                    lov, hiv = sv[int(len(sv) * 0.01)], sv[int(len(sv) * 0.996)]
                    scv = 255.0 / max(1.0, hiv - lov)
                    g = bytearray(max(0, min(255, int((v - lov) * scv))) for v in arr_v)
                    save_png(img_dir / fname, rw, rh_phys, resize_vertical_bilinear_gray(g, rw, rh, rh_phys), 0)

    extracted = {
        'source': {
            'p_filename': 'REDACTED.p0x' if anonymize else p_path.name,
            'r_filename': ('REDACTED.r0x' if anonymize else r_path.name) if r_path else None,
            'warnings': warnings,
        },
        'patient': {
            'last_name': 'REDACTED' if anonymize else parse_utf16(p.get(0x03EA)),
            'first_name': 'REDACTED' if anonymize else parse_utf16(p.get(0x03EB)),
            'dob': 'REDACTED' if anonymize else (parse_ascii(p.get(0x03F0)).split()[0] if parse_ascii(p.get(0x03F0)) else ''),
            'age_exact': round(age_exact, 4) if age_exact is not None else None,
            'sex': sex,
            'ethnicity': parse_ascii(p.get(0x03F2)),
            'height_cm': height_cm,
            'height_in': round(height_cm / 2.54, 2) if height_cm is not None else None,
            'entered_weight_kg': round(weight_kg_entered, 4) if weight_kg_entered is not None else None,
            'entered_weight_lb': round(weight_kg_entered * LB_PER_KG, 2) if weight_kg_entered is not None else None,
            'dxa_measured_weight_kg': round(dxa_mass_kg, 4) if dxa_mass_kg is not None else None,
            'dxa_measured_weight_lb': round(dxa_mass_kg * LB_PER_KG, 2) if dxa_mass_kg is not None else None,
            'referring_physician': 'REDACTED' if anonymize else parse_utf16(p.get(0x03F3)),
            'patient_key': 'REDACTED' if anonymize else parse_utf16(p.get(0x03E9)),
        },
        'scan': {
            'scan_id_internal': 'REDACTED' if anonymize else parse_utf16(p.get(0x041B)),
            'baseline_scan_id': 'REDACTED' if anonymize else parse_utf16(p.get(0x0424)),
            'scan_datetime': scan_datetime,
            'analysis_datetime': parse_ascii(p.get(0x041D)),
            'operator': 'REDACTED' if anonymize else parse_utf16(p.get(0x042D)),
            'facility': 'REDACTED' if anonymize else cfg.get('customer', ''),
            'model': phantom_qc['model'] or 'Hologic DXA Scanner',
            'serial_number': 'REDACTED' if anonymize else (parse_utf16(p.get(0x041C)) or cfg.get('serial_number', '')),
            'hardware_version': cfg.get('hardware_version', ''),
            'software_version': cfg.get('software_version', ''),
            'apex_version': cfg.get('apex_version', ''),
            'udi': 'REDACTED' if anonymize else cfg.get('UDI', ''),
            'protocol': protocol,
            'k_factor': read_f64(p.get(0x0434)),
            'd0': read_f64(p.get(0x0435)),
            'physical_width_cm': round(phys_w_cm, 3),
            'physical_height_cm': round(phys_h_cm, 3),
            'pixel_step_x_mm': step_x_mm,
            'line_step_y_mm': step_y_mm,
            'high_res_grid': [W, H],
            'analysis_grid': [mask_w, mask_h],
            'r04_stitched_grid': r04_grid,
        },
        'dose_and_qc': {
            'tube_kvp': read_f64(p.get(0x0492)),
            'tube_ma': read_f64(p.get(0x0493)),
            'scan_duration_sec': scan_time_raw / 100.0 if scan_time_raw is not None else None,
            'exposure_mas': mas_raw / 100.0 if mas_raw is not None else None,
            'entrance_dose_mgy': round(dose_mgy, 6) if dose_mgy is not None else None,
            'entrance_dose_ugy': round(dose_mgy * 1000.0, 3) if dose_mgy is not None else None,
            'dap_mgy_cm2': round(dap, 3) if dap is not None else None,
            'last_qc_date': cfg.get('last_qc_date', ''),
            'last_stepphantom_date': cfg.get('last_stepphantom_date', ''),
            'last_airscan_date': cfg.get('last_airscan_date', ''),
            'last_service_date': cfg.get('last_service_date', ''),
            'last_flattening_date': cfg.get('last_flattening_date', ''),
            'spine_phantom_drift_pct': phantom_qc['spine_drift_pct'],
            'calibration_profile': cal_profile,
            'acf': float(cal['ACF']) if 'ACF' in cal else None,
            'bcf': float(cal['BCF']) if 'BCF' in cal else None,
        },
        'bmd_regions': bmd_regions,
        'body_composition': bca_regions,
        'abdominal_subregions': subregions,
        'abdominal_adipose': abdominal_adipose,
        'indices': indices,
        'roi_vertices': roi_pts,
    }

    json_path = scan_out / 'dexa_extracted.json'
    json_path.write_text(json.dumps(extracted, indent=2), encoding='utf-8')
    return extracted


def main() -> int:
    ap = argparse.ArgumentParser(
        description='DexaReader CLI — Extract high-res PNGs and JSON from Hologic .p0x/.r0x archives.'
    )
    ap.add_argument('inputs', nargs='+', type=Path, help='Archive folder(s) or .p0x / .r0x file path(s)')
    ap.add_argument('--out', '-o', type=Path, default=Path('./dexa_exports'), help='Output directory (default: ./dexa_exports)')
    ap.add_argument('--no-images', action='store_true', help='Skip PNG generation (JSON only)')
    ap.add_argument('--anonymize', action='store_true', help='Redact personal identifiers from exported JSON')
    ap.add_argument('--diagnostics', action='store_true', help='Export ONLY anonymized tag-structure diagnostics JSON')
    args = ap.parse_args()

    pairs = discover_scan_pairs(args.inputs)
    if not pairs:
        print('No Hologic .p0x files found in the specified input(s).', file=sys.stderr)
        return 1

    print(f'Found {len(pairs)} Hologic scan(s) to process...')
    summaries = []
    for p_path, r_path in pairs:
        try:
            res = extract_scan(
                p_path,
                r_path,
                args.out,
                export_images=not args.no_images,
                anonymize=args.anonymize,
                diagnostics_only=args.diagnostics,
            )
            summaries.append(res)
            tag = f'+ {r_path.name}' if r_path else '(no .r0x)'
            print(f'  [OK] {p_path.name} {tag}')
        except Exception as exc:
            print(f'  [SKIP] {p_path.name}: {exc}', file=sys.stderr)

    if len(summaries) > 1 and not args.diagnostics:
        (args.out / 'all_scans_summary.json').write_text(json.dumps(summaries, indent=2), encoding='utf-8')
        print(f'Wrote combined summary for {len(summaries)} scans -> {args.out / "all_scans_summary.json"}')

    return 0 if summaries else 1


if __name__ == '__main__':
    raise SystemExit(main())
