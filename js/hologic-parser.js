/**
 * DexaReader — Client-Side Hologic Horizon / Discovery TLV Binary Parser
 * Zero external dependencies. Runs 100% locally in the browser (no data leaves the device).
 *
 * Parses Hologic .p0x (processed/analysis TLV) and optional .r0x (raw fan-beam detector TLV).
 */
(function (global) {
  'use strict';

  const LB_PER_KG = 2.20462262185;
  const G_PER_LB = 453.59237;

  function parseTLV(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    const recs = new Map();
    let pos = 0;
    const total = arrayBuffer.byteLength;

    while (pos + 6 <= total) {
      const tag = view.getUint16(pos, true);
      const length = view.getUint32(pos + 2, true);
      if (length < 6 || pos + length > total) break;
      const payloadStart = pos + 6;
      const payloadLen = length - 6;
      recs.set(tag, {
        tag,
        offset: payloadStart,
        length: payloadLen,
        bytes: bytes.subarray(payloadStart, payloadStart + payloadLen),
        view: new DataView(arrayBuffer, payloadStart, payloadLen),
      });
      pos += length;
    }
    return recs;
  }

  function decodeAscii(rec) {
    if (!rec) return '';
    const b = rec.bytes;
    let out = '';
    for (let i = 0; i < b.length; i++) {
      const c = b[i];
      if (c === 0) break;
      out += c < 128 ? String.fromCharCode(c) : ' ';
    }
    return out.trim();
  }

  function decodeAsciiFull(rec) {
    if (!rec) return '';
    const b = rec.bytes;
    const parts = [];
    let cur = '';
    for (let i = 0; i < b.length; i++) {
      const c = b[i];
      if (c === 0) {
        if (cur) { parts.push(cur); cur = ''; }
      } else {
        cur += c < 128 ? String.fromCharCode(c) : ' ';
      }
    }
    if (cur) parts.push(cur);
    return parts;
  }

  function decodeUtf16LE(rec) {
    if (!rec || rec.length < 2) return '';
    const v = rec.view;
    let out = '';
    for (let i = 0; i + 1 < rec.length; i += 2) {
      const code = v.getUint16(i, true);
      if (code === 0) break;
      out += String.fromCharCode(code);
    }
    return out.trim();
  }

  function readF64(rec, off = 0) {
    if (!rec || off + 8 > rec.length) return null;
    const val = rec.view.getFloat64(off, true);
    return Number.isFinite(val) ? val : null;
  }

  function readU32(rec, off = 0) {
    if (!rec || off + 4 > rec.length) return null;
    return rec.view.getUint32(off, true);
  }

  function readU16(rec, off = 0) {
    if (!rec || off + 2 > rec.length) return null;
    return rec.view.getUint16(off, true);
  }

  function decodeRleMask(rec, maxPixels) {
    if (!rec || rec.length <= 19) return null;
    const b = rec.bytes;
    const out = new Uint8Array(maxPixels);
    let pos = 19;
    let outPos = 0;
    while (pos < b.length && outPos < maxPixels) {
      const ctrl = b[pos++];
      if (ctrl & 0x80) {
        const cnt = (ctrl & 0x7f) + 1;
        for (let i = 0; i < cnt && pos < b.length && outPos < maxPixels; i++) {
          out[outPos++] = b[pos++];
        }
      } else {
        const val = pos < b.length ? b[pos++] : 0;
        const cnt = ctrl + 1;
        for (let i = 0; i < cnt && outPos < maxPixels; i++) {
          out[outPos++] = val;
        }
      }
    }
    return out.subarray(0, outPos);
  }

  function percentileRange(arr, loFrac, hiFrac) {
    // Sample up to ~50k points for fast percentile estimation
    const step = Math.max(1, Math.floor(arr.length / 50000));
    const sample = [];
    for (let i = 0; i < arr.length; i += step) {
      const v = arr[i];
      if (Number.isFinite(v)) sample.push(v);
    }
    if (!sample.length) return [0, 1];
    sample.sort((a, b) => a - b);
    const lo = sample[Math.min(sample.length - 1, Math.floor(sample.length * loFrac))];
    const hi = sample[Math.min(sample.length - 1, Math.floor(sample.length * hiFrac))];
    return [lo, hi > lo ? hi : lo + 1];
  }

  function stitchR0xChannel(rRecs, ch) {
    const recDe = rRecs.get(0x00de);
    const rec7e = rRecs.get(0x007e);
    const recFb = rRecs.get(0x00fb);
    if (!recDe || !rec7e || !recFb) return null;

    const h7eLen = Math.floor(rec7e.length / 2);
    if (h7eLen < 6) return null;
    const h7e = new Uint16Array(h7eLen);
    for (let i = 0; i < h7eLen; i++) h7e[i] = rec7e.view.getUint16(i * 2, true);

    const nPasses = h7e[1];
    if (nPasses < 1 || 2 + nPasses * 4 > h7eLen) return null;

    const passes = [];
    for (let i = 0; i < nPasses; i++) {
      passes.push([h7e[2 + i * 4], h7e[2 + i * 4 + 1], h7e[2 + i * 4 + 2]]);
    }
    const nLines = readU16(recFb, 0);
    if (!nLines || nLines < 1) return null;

    const totalU16 = Math.floor(recDe.length / 2);
    const totalRows = nPasses * nLines;
    if (totalRows <= 0 || totalU16 < totalRows) return null;

    // Derive row stride dynamically (e.g., 780 = 6 channels x 130 detectors)
    const rowStride = Math.floor(totalU16 / totalRows);
    const chStride = Math.floor(rowStride / 6);
    if (chStride < passes[0][0]) return null;

    const offsets = [0];
    for (let i = 0; i < nPasses - 1; i++) {
      const [dets, , ov] = passes[i];
      offsets.push(offsets[offsets.length - 1] + dets - ov);
    }
    const totalW = offsets[offsets.length - 1] + passes[nPasses - 1][0];
    if (totalW <= 0) return null;

    const acc = new Float32Array(nLines * totalW);
    const wgt = new Float32Array(nLines * totalW);
    const deView = recDe.view;

    for (let pIdx = 0; pIdx < nPasses; pIdx++) {
      const [dets, direction, ovRight] = passes[pIdx];
      const ovLeft = pIdx > 0 ? passes[pIdx - 1][2] : 0;
      const x0 = offsets[pIdx];
      for (let line = 0; line < nLines; line++) {
        const rIdx = pIdx * nLines + (direction ? nLines - 1 - line : line);
        const baseU16 = rIdx * rowStride + ch * chStride;
        const rowOff = line * totalW + x0;
        for (let d = 0; d < dets; d++) {
          let w = 1.0;
          if (ovLeft > 0 && d < ovLeft) w = (d + 0.5) / ovLeft;
          if (ovRight > 0 && d >= dets - ovRight) {
            const wr = (dets - d - 0.5) / ovRight;
            if (wr < w) w = wr;
          }
          const bytePos = (baseU16 + d) * 2;
          if (bytePos + 2 <= recDe.length) {
            acc[rowOff + d] += deView.getUint16(bytePos, true) * w;
            wgt[rowOff + d] += w;
          }
        }
      }
    }

    const stitched = new Float32Array(nLines * totalW);
    for (let i = 0; i < stitched.length; i++) {
      stitched[i] = wgt[i] > 0 ? acc[i] / wgt[i] : 0;
    }

    const [lo, hi] = percentileRange(stitched, 0.01, 0.996);
    const scale = 255.0 / Math.max(1.0, hi - lo);
    const u8 = new Uint8Array(stitched.length);
    for (let i = 0; i < stitched.length; i++) {
      const c = Math.round((stitched[i] - lo) * scale);
      u8[i] = c < 0 ? 0 : c > 255 ? 255 : c;
    }

    return { width: totalW, height: nLines, data: u8 };
  }

  function parsePhantomQC(text) {
    const result = {
      model: null,
      calibrationProfile: null,
      spineDriftPct: null,
    };
    if (!text) return result;

    const calMatch = text.match(/Baseline Step Phantom Attenuations\s*\(([^)]+)\)/i);
    if (calMatch) result.calibrationProfile = calMatch[1].trim();

    const modelMatch = text.match(/Baseline Spine Attenuations\s*\(([^:)]+)/i);
    if (modelMatch) {
      const rawModel = modelMatch[1].trim();
      result.model = rawModel.toLowerCase().startsWith('hologic') ? rawModel : `Hologic ${rawModel}`;
    }

    const baseMatch = text.match(/Baseline Spine Attenuations[^\n]*\n\s*([0-9.\s]+)/i);
    const curMatch = text.match(/Current Spine Attenuations[^\n]*\n\s*([0-9.\s]+)/i);
    if (baseMatch && curMatch) {
      const baseNums = baseMatch[1].trim().split(/\s+/).map(Number).filter(Number.isFinite);
      const curNums = curMatch[1].trim().split(/\s+/).map(Number).filter(Number.isFinite);
      if (baseNums.length > 0 && curNums.length > 0 && baseNums[0] > 0) {
        result.spineDriftPct = ((curNums[0] - baseNums[0]) / baseNums[0]) * 100.0;
      }
    }
    return result;
  }

  function parseScanDate(str) {
    if (!str) return null;
    // Hologic dates are often "YYYY-MM-DD HH:MM:SS" or "MM/DD/YYYY HH:MM:SS"
    const iso = str.match(/(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (iso) {
      return new Date(
        Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]),
        Number(iso[4] || 0), Number(iso[5] || 0), Number(iso[6] || 0)
      );
    }
    const us = str.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (us) {
      return new Date(
        Number(us[3]), Number(us[1]) - 1, Number(us[2]),
        Number(us[4] || 0), Number(us[5] || 0), Number(us[6] || 0)
      );
    }
    const d = new Date(str);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function formatISODate(dateObj, fallbackStr) {
    if (dateObj && !Number.isNaN(dateObj.getTime())) {
      const y = dateObj.getFullYear();
      const m = String(dateObj.getMonth() + 1).padStart(2, '0');
      const d = String(dateObj.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    return (fallbackStr || 'Unknown').split(' ')[0];
  }

  function parseHologicScan(pBuffer, rBuffer, fileInfo = {}) {
    const warnings = [];
    const p = parseTLV(pBuffer);
    if (p.size < 5) {
      throw new Error(`"${fileInfo.pName || 'file'}" does not appear to be a valid Hologic TLV archive.`);
    }
    const r = rBuffer ? parseTLV(rBuffer) : null;

    const protocol = decodeAscii(p.get(0x0150));

    // Verify Whole-Body high-res imaging maps exist
    const rec172 = p.get(0x0172);
    const rec174 = p.get(0x0174);
    const rec176 = p.get(0x0176);
    if (!rec172 || !rec174 || !rec176) {
      throw new Error(
        `File "${fileInfo.pName || 'scan'}" (protocol: ${protocol || 'unknown'}) does not contain Whole Body composition maps (tags 0x0172/0x0174/0x0176). Spine, Hip, or Forearm scans are not supported yet.`
      );
    }

    // --- 1. Scanner Config & Calibration ---
    const cfg = {};
    for (const line of decodeAsciiFull(p.get(0x0145))) {
      const idx = line.indexOf('=');
      if (idx > 0) cfg[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }

    const cal = {};
    const calText = decodeAscii(p.get(0x015d));
    for (const line of calText.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) cal[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }

    const qcText = decodeAscii(p.get(0x046b));
    const phantomInfo = parsePhantomQC(qcText);
    const calProfileTag = decodeAscii(p.get(0x0158));

    // --- 2. High-Res Maps (0x0172, 0x0174, 0x0176) ---
    const H = readU32(rec172, 0);
    const W = readU32(rec172, 4);
    const pixelCount = W * H;
    if (!W || !H || rec172.length < 40 + pixelCount * 8) {
      throw new Error(`Unexpected imaging matrix dimensions (${W}x${H}) in tag 0x0172.`);
    }

    const m72 = new Float32Array(pixelCount);
    const m74 = new Float32Array(pixelCount);
    const m76 = new Float32Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      const off = 40 + i * 8;
      m72[i] = rec172.view.getFloat64(off, true);
      m74[i] = rec174.view.getFloat64(off, true);
      m76[i] = rec176.view.getFloat64(off, true);
    }

    const [lo76, hi76] = percentileRange(m76, 0.005, 0.996);

    // --- 3. Classification Mask (0x0454) & Preview Header (0x0046) ---
    let maskW = 318;
    let previewH = 750;
    const rec46 = p.get(0x0046);
    if (rec46 && rec46.length >= 6) {
      const pw = readU16(rec46, 0);
      const ph = readU16(rec46, 2);
      if (pw >= 64 && pw <= 2048) maskW = pw;
      if (ph >= 64 && ph <= 4096) previewH = ph;
    }

    let rawCols = r ? readU16(r.get(0x003a), 0) : null;
    let rawRows = r ? readU16(r.get(0x003b), 0) : null;

    let maskH = rawRows || Math.round(previewH / 5) || 150;
    let maskRaw = null;
    const rec454 = p.get(0x0454);
    if (rec454) {
      const decoded = decodeRleMask(rec454, maskW * Math.max(maskH, 512));
      if (decoded && decoded.length >= maskW) {
        if (!rawRows && decoded.length % maskW === 0) {
          maskH = decoded.length / maskW;
        }
        maskRaw = decoded.subarray(0, maskW * maskH);
      } else {
        warnings.push('Could not decode tissue classification mask (tag 0x0454).');
      }
    } else {
      warnings.push('Tag 0x0454 (tissue classification mask) not present in this scan.');
    }

    if (!rawCols) rawCols = maskW * 2;
    if (!rawRows) rawRows = maskH;

    // Physical Geometry
    const stepXmm = parseFloat(decodeAscii(p.get(0x0038))) || 1.024217;
    const stepYmm = parseFloat(decodeAscii(p.get(0x0039))) || 13.0305;
    const physWcm = (rawCols * stepXmm) / 10.0;
    const physHcm = (rawRows * stepYmm) / 10.0;

    // --- 4. Optional Raw .r0x Stitched Channels ---
    let r04Hi = null;
    let r04Lo = null;
    let r04W = 0;
    let r04H = 0;
    if (r) {
      const hiRes = stitchR0xChannel(r, 0);
      const loRes = stitchR0xChannel(r, 1);
      if (hiRes && loRes) {
        r04Hi = hiRes.data;
        r04Lo = loRes.data;
        r04W = hiRes.width;
        r04H = hiRes.height;
      } else {
        warnings.push('Paired .r0x file could not be stitched (unexpected fan-beam header).');
      }
    }

    // --- 5. Patient & Exposure Metadata ---
    const weightKgEntered = readF64(p.get(0x0403), 0);
    const heightCm = readF64(p.get(0x0404), 0);
    const ageExact = readF64(p.get(0x0406), 0);
    const kFactor = readF64(p.get(0x0434), 0);
    const d0Val = readF64(p.get(0x0435), 0);

    const sexCode = readU32(p.get(0x03f1), 0);
    const sex = sexCode === 77 ? 'Male' : sexCode === 70 ? 'Female' : 'Unspecified';

    const dapMgyCm2 = readF64(p.get(0x048c), 0);
    const doseMgy = readF64(p.get(0x0490), 0);
    const scanTimeRaw = readU32(p.get(0x0491), 0);
    const scanTimeS = scanTimeRaw !== null ? scanTimeRaw / 100.0 : null;
    const kvp = readF64(p.get(0x0492), 0);
    const ma = readF64(p.get(0x0493), 0);
    const masRaw = readU32(p.get(0x0494), 0);
    const mas = masRaw !== null ? masRaw / 100.0 : null;

    // --- 6. Structured Clinical Tables ---
    const bmdNames = [
      'Total', 'Subtotal', 'Head', 'L Arm', 'R Arm', 'L Ribs', 'R Ribs',
      'T Spine', 'L Spine', 'Pelvis', 'L Leg', 'R Leg',
    ];
    const bmdRegions = {};
    const rec4b6 = p.get(0x04b6);
    if (rec4b6 && rec4b6.length >= 456 + bmdNames.length * 82) {
      for (let i = 0; i < bmdNames.length; i++) {
        const base = 456 + i * 82 + 42;
        bmdRegions[bmdNames[i]] = {
          area_cm2: readF64(rec4b6, base) || 0,
          bmc_g: readF64(rec4b6, base + 8) || 0,
          bmd_g_cm2: readF64(rec4b6, base + 16) || 0,
        };
      }
    } else {
      warnings.push('Tag 0x04b6 (BMD regions) missing or unexpected length.');
    }

    const bcaNames = ['Total', 'Head', 'L Arm', 'R Arm', 'Trunk', 'L Leg', 'R Leg', 'Subtotal'];
    const bcaRegions = {};
    const rec4b7 = p.get(0x04b7);
    if (rec4b7 && rec4b7.length >= 492 + bcaNames.length * 74) {
      for (let i = 0; i < bcaNames.length; i++) {
        const name = bcaNames[i];
        const base = 492 + i * 74 + 42;
        const fat = readF64(rec4b7, base) || 0;
        const lb = readF64(rec4b7, base + 8) || 0;
        const tot = readF64(rec4b7, base + 16) || 0;
        const pfat = readF64(rec4b7, base + 24) || 0;
        let bmc = 0;
        if (bmdRegions[name]) {
          bmc = bmdRegions[name].bmc_g;
        } else if (name === 'Trunk' && bmdRegions['Pelvis']) {
          bmc =
            (bmdRegions['L Ribs']?.bmc_g || 0) +
            (bmdRegions['R Ribs']?.bmc_g || 0) +
            (bmdRegions['T Spine']?.bmc_g || 0) +
            (bmdRegions['L Spine']?.bmc_g || 0) +
            (bmdRegions['Pelvis']?.bmc_g || 0);
        }
        bcaRegions[name] = {
          fat_g: fat,
          lean_g: lb - bmc,
          bmc_g: bmc,
          lean_plus_bmc_g: lb,
          total_g: tot,
          pct_fat: pfat,
        };
      }
    } else {
      warnings.push('Tag 0x04b7 (Body composition regions) missing or unexpected length.');
    }

    // 0x04bc: Android/Gynoid/InnerCore + VAT/TAT/SAT
    const subNames = [
      'Android + Gynoid Combined',
      'Android (A)',
      'Gynoid (G)',
      'L4-L5 Slice: Outer Skin (Total Abdomen)',
      'L4-L5 Slice: Outer Abdominal Muscle Wall',
      'L4-L5 Slice: Inner Abdominal Cavity',
    ];
    const subregions = {};
    let abdominalAdipose = null;
    const rec4bc = p.get(0x04bc);
    if (rec4bc && rec4bc.length >= 492 + subNames.length * 74) {
      for (let i = 0; i < subNames.length; i++) {
        const base = 492 + i * 74 + 42;
        subregions[subNames[i]] = {
          fat_g: readF64(rec4bc, base) || 0,
          lean_plus_bmc_g: readF64(rec4bc, base + 8) || 0,
          total_g: readF64(rec4bc, base + 16) || 0,
          pct_fat: readF64(rec4bc, base + 24) || 0,
        };
      }
      if (rec4bc.length >= 936 + 11 * 8) {
        const tail = [];
        for (let i = 0; i < 12; i++) tail.push(readF64(rec4bc, 936 + i * 8) || 0);
        const vatArea = tail[0], tatArea = tail[3], satArea = tail[6];
        if (tatArea > 0 && satArea > 0) {
          abdominalAdipose = {
            slice_thickness_cm: (4 * stepYmm) / 10.0,
            vat_area_cm2: vatArea,
            vat_mass_g: tail[1],
            vat_volume_cm3: tail[2],
            tat_area_cm2: tatArea,
            tat_mass_g: tail[4],
            tat_volume_cm3: tail[5],
            sat_area_cm2: satArea,
            sat_mass_g: tail[7],
            sat_volume_cm3: tail[8],
            vat_to_sat_ratio: vatArea / satArea,
            vat_pct_of_tat: (100.0 * vatArea) / tatArea,
            sat_pct_of_tat: (100.0 * satArea) / tatArea,
            stored_metric_9: tail[9],
            stored_metric_10: tail[10],
          };
        }
      }
    } else {
      warnings.push('Tag 0x04bc (InnerCore VAT/SAT/TAT) not present in this scan.');
    }

    // 0x04bd: Adipose & Lean Indices
    const dxaMassKg = bcaRegions.Total ? bcaRegions.Total.total_g / 1000.0 : null;
    const hM = heightCm && heightCm > 0 ? heightCm / 100.0 : null;
    let indices = null;
    const rec4bd = p.get(0x04bd);
    if (rec4bd && rec4bd.length >= 492 + 15 * 8) {
      const iv = [];
      for (let i = 0; i < 15; i++) iv.push(readF64(rec4bd, 492 + i * 8) || 0);
      indices = {
        total_pct_fat: iv[0],
        bmi_entered_weight: iv[1],
        bmi_dxa_measured_weight: dxaMassKg && hM ? dxaMassKg / (hM * hM) : null,
        android_gynoid_ratio: iv[2],
        android_pct_fat: iv[3],
        gynoid_pct_fat: iv[4],
        pct_fat_trunk_to_legs: iv[5],
        trunk_to_limb_fat_mass_ratio: iv[6],
        fat_mass_index_kg_m2: iv[7],
        total_fat_mass_g: iv[8],
        lean_plus_bmc_index_kg_m2: iv[9],
        appen_lean_plus_bmc_index_kg_m2: iv[10],
        total_lean_plus_bmc_g: iv[11],
        lean_mass_index_kg_m2: iv[12],
        appen_lean_mass_index_kg_m2: iv[13],
        total_lean_mass_g: iv[14],
      };
    } else if (bcaRegions.Total) {
      warnings.push('Tag 0x04bd (indices) not present; deriving basic indices from totals.');
      const totG = bcaRegions.Total.total_g;
      indices = {
        total_pct_fat: bcaRegions.Total.pct_fat,
        bmi_entered_weight: weightKgEntered && hM ? weightKgEntered / (hM * hM) : null,
        bmi_dxa_measured_weight: dxaMassKg && hM ? dxaMassKg / (hM * hM) : null,
        android_gynoid_ratio: null,
        android_pct_fat: null,
        gynoid_pct_fat: null,
        pct_fat_trunk_to_legs: null,
        trunk_to_limb_fat_mass_ratio: null,
        fat_mass_index_kg_m2: hM ? (bcaRegions.Total.fat_g / 1000.0) / (hM * hM) : null,
        total_fat_mass_g: bcaRegions.Total.fat_g,
        lean_plus_bmc_index_kg_m2: hM ? (bcaRegions.Total.lean_plus_bmc_g / 1000.0) / (hM * hM) : null,
        appen_lean_plus_bmc_index_kg_m2: null,
        total_lean_plus_bmc_g: bcaRegions.Total.lean_plus_bmc_g,
        lean_mass_index_kg_m2: hM ? (bcaRegions.Total.lean_g / 1000.0) / (hM * hM) : null,
        appen_lean_mass_index_kg_m2:
          hM && bcaRegions['L Arm'] && bcaRegions['R Arm'] && bcaRegions['L Leg'] && bcaRegions['R Leg']
            ? ((bcaRegions['L Arm'].lean_g + bcaRegions['R Arm'].lean_g + bcaRegions['L Leg'].lean_g + bcaRegions['R Leg'].lean_g) / 1000.0) / (hM * hM)
            : null,
        total_lean_mass_g: bcaRegions.Total.lean_g,
        total_mass_g: totG,
      };
    }

    // ROI Vertices (0x0144)
    let roiPts = null;
    const rec144 = p.get(0x0144);
    if (rec144 && rec144.length >= 256) {
      roiPts = [];
      for (let i = 0; i < 14; i++) {
        roiPts.push([
          readU16(rec144, (21 + i * 2) * 2) || 0,
          readU16(rec144, (21 + i * 2 + 1) * 2) || 0,
        ]);
      }
    }

    // Left vs Right Symmetry
    function symEntry(lKey, rKey, isBca) {
      if (isBca) {
        const L = bcaRegions[lKey], R = bcaRegions[rKey];
        const bL = bmdRegions[lKey], bR = bmdRegions[rKey];
        if (!L || !R) return null;
        const avgLean = (R.lean_g + L.lean_g) / 2.0;
        const avgBmd = bL && bR ? (bR.bmd_g_cm2 + bL.bmd_g_cm2) / 2.0 : 0;
        return {
          left_lean_g: L.lean_g,
          right_lean_g: R.lean_g,
          lean_diff_r_minus_l_g: R.lean_g - L.lean_g,
          lean_diff_pct: avgLean > 0 ? (100.0 * (R.lean_g - L.lean_g)) / avgLean : 0,
          left_fat_g: L.fat_g,
          right_fat_g: R.fat_g,
          fat_diff_r_minus_l_g: R.fat_g - L.fat_g,
          left_pct_fat: L.pct_fat,
          right_pct_fat: R.pct_fat,
          left_bmd: bL ? bL.bmd_g_cm2 : null,
          right_bmd: bR ? bR.bmd_g_cm2 : null,
          bmd_diff_pct: avgBmd > 0 ? (100.0 * (bR.bmd_g_cm2 - bL.bmd_g_cm2)) / avgBmd : 0,
        };
      } else {
        const L = bmdRegions[lKey], R = bmdRegions[rKey];
        if (!L || !R) return null;
        const avgBmd = (R.bmd_g_cm2 + L.bmd_g_cm2) / 2.0;
        return {
          left_area_cm2: L.area_cm2,
          right_area_cm2: R.area_cm2,
          left_bmc_g: L.bmc_g,
          right_bmc_g: R.bmc_g,
          left_bmd: L.bmd_g_cm2,
          right_bmd: R.bmd_g_cm2,
          bmd_diff_pct: avgBmd > 0 ? (100.0 * (R.bmd_g_cm2 - L.bmd_g_cm2)) / avgBmd : 0,
        };
      }
    }

    const symmetry = {
      arms: symEntry('L Arm', 'R Arm', true),
      legs: symEntry('L Leg', 'R Leg', true),
      ribs: symEntry('L Ribs', 'R Ribs', false),
    };

    const scanDatetimeStr = decodeAscii(p.get(0x041f));
    const scanDateObj = parseScanDate(scanDatetimeStr);
    const scanDateIso = formatISODate(scanDateObj, scanDatetimeStr);
    const scanIdInternal = decodeUtf16LE(p.get(0x041b));

    const meta = {
      source: {
        is_demo: false,
        p_filename: fileInfo.pName || 'scan.p04',
        r_filename: fileInfo.rName || null,
        has_raw_r0x: Boolean(r04Hi && r04Lo),
        warnings,
      },
      patient: {
        last_name: decodeUtf16LE(p.get(0x03ea)),
        first_name: decodeUtf16LE(p.get(0x03eb)),
        dob: decodeAscii(p.get(0x03f0)).split(' ')[0] || '',
        age_exact: ageExact !== null ? Number(ageExact.toFixed(4)) : null,
        sex,
        ethnicity: decodeAscii(p.get(0x03f2)),
        height_cm: heightCm,
        height_in: heightCm !== null ? Number((heightCm / 2.54).toFixed(2)) : null,
        entered_weight_kg: weightKgEntered !== null ? Number(weightKgEntered.toFixed(4)) : null,
        entered_weight_lb: weightKgEntered !== null ? Number((weightKgEntered * LB_PER_KG).toFixed(2)) : null,
        dxa_measured_weight_kg: dxaMassKg !== null ? Number(dxaMassKg.toFixed(4)) : null,
        dxa_measured_weight_lb: dxaMassKg !== null ? Number((dxaMassKg * LB_PER_KG).toFixed(2)) : null,
        referring_physician: decodeUtf16LE(p.get(0x03f3)),
        patient_key: decodeUtf16LE(p.get(0x03e9)),
      },
      scan: {
        uid: scanIdInternal || `${fileInfo.pName || 'scan'}_${scanDatetimeStr}`,
        scan_id_internal: scanIdInternal,
        baseline_scan_id: decodeUtf16LE(p.get(0x0424)),
        scan_datetime: scanDatetimeStr,
        scan_date_iso: scanDateIso,
        scan_timestamp_ms: scanDateObj ? scanDateObj.getTime() : 0,
        analysis_datetime: decodeAscii(p.get(0x041d)),
        operator: decodeUtf16LE(p.get(0x042d)),
        facility: cfg.customer || '',
        model: phantomInfo.model || 'Hologic DXA Scanner',
        serial_number: decodeUtf16LE(p.get(0x041c)) || cfg.serial_number || '',
        hardware_version: cfg.hardware_version || '',
        software_version: cfg.software_version || '',
        apex_version: cfg.apex_version || '',
        udi: cfg.UDI || '',
        protocol,
        k_factor: kFactor,
        d0: d0Val,
        physical_width_cm: Number(physWcm.toFixed(3)),
        physical_height_cm: Number(physHcm.toFixed(3)),
        pixel_step_x_mm: stepXmm,
        line_step_y_mm: stepYmm,
        high_res_grid: [W, H],
        analysis_grid: [maskW, maskH],
        r04_stitched_grid: r04Hi ? [r04W, r04H] : null,
      },
      dose_and_qc: {
        tube_kvp: kvp,
        tube_ma: ma,
        scan_duration_sec: scanTimeS,
        exposure_mas: mas,
        entrance_dose_mgy: doseMgy !== null ? Number(doseMgy.toFixed(6)) : null,
        entrance_dose_ugy: doseMgy !== null ? Number((doseMgy * 1000.0).toFixed(3)) : null,
        dap_mgy_cm2: dapMgyCm2 !== null ? Number(dapMgyCm2.toFixed(3)) : null,
        last_qc_date: cfg.last_qc_date || '',
        last_stepphantom_date: cfg.last_stepphantom_date || '',
        last_airscan_date: cfg.last_airscan_date || '',
        last_service_date: cfg.last_service_date || '',
        last_flattening_date: cfg.last_flattening_date || '',
        spine_phantom_drift_pct:
          phantomInfo.spineDriftPct !== null ? Number(phantomInfo.spineDriftPct.toFixed(3)) : null,
        calibration_profile: phantomInfo.calibrationProfile || calProfileTag || '',
        acf: cal.ACF ? parseFloat(cal.ACF) : null,
        bcf: cal.BCF ? parseFloat(cal.BCF) : null,
      },
      bmd_regions: bmdRegions,
      body_composition: bcaRegions,
      abdominal_subregions: subregions,
      abdominal_adipose: abdominalAdipose,
      indices,
      symmetry,
      roi_vertices: roiPts,
    };

    // Anonymized structural schema for diagnostic bug reports (zero PII!)
    const tagSummaryP = [];
    for (const [tag, rec] of p.entries()) {
      tagSummaryP.push({ tag: `0x${tag.toString(16).padStart(4, '0')}`, bytes: rec.length });
    }
    tagSummaryP.sort((a, b) => a.tag.localeCompare(b.tag));

    const tagSummaryR = [];
    if (r) {
      for (const [tag, rec] of r.entries()) {
        tagSummaryR.push({ tag: `0x${tag.toString(16).padStart(4, '0')}`, bytes: rec.length });
      }
      tagSummaryR.sort((a, b) => a.tag.localeCompare(b.tag));
    }

    return {
      meta,
      maps: {
        w: W,
        h: H,
        m72,
        m74,
        m76,
        lo76,
        hi76,
        maskW,
        maskH,
        maskRaw,
        r04W,
        r04H,
        r04Hi,
        r04Lo,
      },
      diagnostics: {
        dexareader_schema: '1.0',
        note: 'Anonymized structural diagnostics — contains NO patient data, NO names, NO scan IDs, and NO pixel images.',
        scanner_model: meta.scan.model,
        apex_version: meta.scan.apex_version,
        software_version: meta.scan.software_version,
        hardware_version: meta.scan.hardware_version,
        protocol_basename: protocol ? protocol.split(/[\\/]/).pop() : '',
        high_res_grid: meta.scan.high_res_grid,
        analysis_grid: meta.scan.analysis_grid,
        r04_stitched_grid: meta.scan.r04_stitched_grid,
        physical_cm: [meta.scan.physical_width_cm, meta.scan.physical_height_cm],
        has_raw_r0x: meta.source.has_raw_r0x,
        has_vat_sat: Boolean(abdominalAdipose),
        has_indices_04bd: Boolean(p.get(0x04bd)),
        has_roi_0144: Boolean(roiPts),
        warnings,
        p_file_tags: tagSummaryP,
        r_file_tags: tagSummaryR,
      },
    };
  }

  /**
   * Pairs Hologic .pXX and .rXX files from a flat or nested archive selection.
   * @param {Array<{file: File, path: string}>} entries
   */
  function matchArchiveFiles(entries) {
    const pMap = new Map();
    const rMap = new Map();
    let ignoredCount = 0;

    for (const entry of entries) {
      const name = entry.file.name;
      const pathNorm = (entry.path || name).replace(/\\/g, '/');
      const dir = pathNorm.includes('/') ? pathNorm.slice(0, pathNorm.lastIndexOf('/')) : '';

      const pm = name.match(/^(.+)\.p(\d{2})$/i);
      const rm = name.match(/^(.+)\.r(\d{2})$/i);

      if (pm) {
        const stem = `${pm[1].toUpperCase()}_${pm[2]}`;
        const key = `${dir.toLowerCase()}::${stem}`;
        pMap.set(key, { entry, stem, dir });
      } else if (rm) {
        const stem = `${rm[1].toUpperCase()}_${rm[2]}`;
        const key = `${dir.toLowerCase()}::${stem}`;
        rMap.set(key, { entry, stem, dir });
      } else {
        ignoredCount++;
      }
    }

    // Secondary lookup by stem alone (in case user selected .p04 and .r04 individually)
    const rByStem = new Map();
    for (const [k, v] of rMap.entries()) {
      if (!rByStem.has(v.stem)) rByStem.set(v.stem, k);
    }

    const usedR = new Set();
    const pairs = [];
    for (const [pKey, pItem] of pMap.entries()) {
      let matchedR = null;
      if (rMap.has(pKey)) {
        matchedR = rMap.get(pKey).entry;
        usedR.add(pKey);
      } else if (rByStem.has(pItem.stem)) {
        const rk = rByStem.get(pItem.stem);
        if (!usedR.has(rk)) {
          matchedR = rMap.get(rk).entry;
          usedR.add(rk);
        }
      }
      pairs.push({
        pFile: pItem.entry.file,
        rFile: matchedR ? matchedR.file : null,
      });
    }

    const rawOnlyCount = rMap.size - usedR.size;
    return { pairs, ignoredCount, rawOnlyCount };
  }

  /**
   * Produces a clean, optionally redacted JSON export object (without raw pixel arrays).
   */
  function buildExportJSON(scan, redactPII = false) {
    const copy = JSON.parse(JSON.stringify(scan.meta));
    if (redactPII) {
      copy.patient.first_name = 'REDACTED';
      copy.patient.last_name = 'PATIENT';
      copy.patient.dob = 'REDACTED';
      copy.patient.patient_key = 'REDACTED';
      copy.patient.referring_physician = 'REDACTED';
      copy.scan.facility = 'REDACTED';
      copy.scan.operator = 'REDACTED';
      copy.scan.serial_number = 'REDACTED';
      copy.scan.scan_id_internal = 'REDACTED';
      copy.scan.baseline_scan_id = 'REDACTED';
      copy.source.p_filename = 'REDACTED.p0x';
      if (copy.source.r_filename) copy.source.r_filename = 'REDACTED.r0x';
    }
    return copy;
  }

  global.DexaParser = {
    parseTLV,
    parseHologicScan,
    matchArchiveFiles,
    buildExportJSON,
    parseScanDate,
    LB_PER_KG,
    G_PER_LB,
  };
})(window);
