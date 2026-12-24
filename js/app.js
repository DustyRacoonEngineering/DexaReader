/**
 * DexaReader — Multi-Scan Interactive DXA Workstation Application
 * Handles recursive archive folder / multi-file drag-and-drop, scan switching,
 * 7 imaging layers, pixel probe, cross-section slice profiler, ruler, privacy mode,
 * dynamic multi-scan longitudinal trends, and anonymized diagnostics.
 */
(function () {
  'use strict';

  const G_PER_LB = 453.59237;
  const G_PER_KG = 1000.0;

  // --- Application State ---
  const state = {
    scans: [],            // Sorted chronologically (oldest -> newest)
    activeIndex: 0,
    compareIndex: 0,      // Baseline scan index for Trends comparison
    isDemoMode: false,
    privacyMode: false,
    unitMode: 'lb',       // 'lb' | 'kg' | 'g'
    currentLayer: 'comp', // 'comp' | 'xray' | 'tissue' | 'fatmap' | 'mask' | 'r04_hi' | 'r04_lo'
    contrast: 1.0,
    brightness: 0,
    invertGray: false,
    showRoi: true,
    showVat: true,
    showGrid: false,
    showSliceLine: true,
    toolMode: 'probe',    // 'probe' | 'ruler'
    zoom: 1.0,
    panX: 0,
    panY: 0,
    isDragging: false,
    dragStart: null,
    rulerPts: null,
    sliceYNorm: 0.36,
    sliceLocked: false,
    drawRect: { x: 0, y: 0, w: 100, h: 300 },
  };

  // --- DOM Elements ---
  const el = {
    inputFiles: document.getElementById('inputFiles'),
    inputFolder: document.getElementById('inputFolder'),
    globalDropOverlay: document.getElementById('globalDropOverlay'),
    landingView: document.getElementById('landingView'),
    landingDropzone: document.getElementById('landingDropzone'),
    workspaceView: document.getElementById('workspaceView'),
    headerStrip: document.getElementById('headerStrip'),
    hdrName: document.getElementById('hdrName'),
    hdrSub: document.getElementById('hdrSub'),
    hdrMeta: document.getElementById('hdrMeta'),
    scanSwitcher: document.getElementById('scanSwitcher'),
    selScan: document.getElementById('selScan'),
    btnPrevScan: document.getElementById('btnPrevScan'),
    btnNextScan: document.getElementById('btnNextScan'),
    btnAddFolder: document.getElementById('btnAddFolder'),
    btnAddFiles: document.getElementById('btnAddFiles'),
    btnLandingFolder: document.getElementById('btnLandingFolder'),
    btnLandingFiles: document.getElementById('btnLandingFiles'),
    btnLoadDemo: document.getElementById('btnLoadDemo'),
    btnPrivacy: document.getElementById('btnPrivacy'),
    btnDiagnostics: document.getElementById('btnDiagnostics'),
    btnUnload: document.getElementById('btnUnload'),
    btnLayerMask: document.getElementById('btnLayerMask'),
    btnLayerRHi: document.getElementById('btnLayerRHi'),
    btnLayerRLo: document.getElementById('btnLayerRLo'),
    canvasWrap: document.getElementById('canvasWrap'),
    scanCanvas: document.getElementById('scanCanvas'),
    sliceCanvas: document.getElementById('sliceCanvas'),
    probeHud: document.getElementById('probeHud'),
    rulerHud: document.getElementById('rulerHud'),
    legendBox: document.getElementById('legendBox'),
    sliceLabel: document.getElementById('sliceLabel'),
    sliceWidthTxt: document.getElementById('sliceWidthTxt'),
    tabBtnTrends: document.getElementById('tabBtnTrends'),
    tabHidden: document.getElementById('tab-hidden'),
    tabRegions: document.getElementById('tab-regions'),
    tabTrends: document.getElementById('tab-trends'),
    tabQc: document.getElementById('tab-qc'),
    diagModal: document.getElementById('diagModal'),
    diagPre: document.getElementById('diagPre'),
    toastContainer: document.getElementById('toastContainer'),
  };

  const ctx = el.scanCanvas.getContext('2d');
  const sCtx = el.sliceCanvas.getContext('2d');
  const offCanvas = document.createElement('canvas');
  const offCtx = offCanvas.getContext('2d');

  // --- Helpers ---
  function activeScan() {
    return state.scans[state.activeIndex] || null;
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg, type = 'info', durationMs = 4500) {
    const div = document.createElement('div');
    div.className = `toast ${type}`;
    div.textContent = msg;
    el.toastContainer.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transition = 'opacity 0.25s';
      setTimeout(() => div.remove(), 260);
    }, durationMs);
  }

  function fmtMass(grams, unit = state.unitMode) {
    if (grams === null || grams === undefined || !Number.isFinite(grams)) return '—';
    if (unit === 'lb') return (grams / G_PER_LB).toFixed(2);
    if (unit === 'kg') return (grams / G_PER_KG).toFixed(2);
    return grams.toFixed(1);
  }

  function fmtNum(val, decimals = 2, suffix = '') {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    return `${val.toFixed(decimals)}${suffix}`;
  }

  function fmtSigned(val, decimals = 2, suffix = '') {
    if (val === null || val === undefined || !Number.isFinite(val)) return '—';
    return `${val >= 0 ? '+' : ''}${val.toFixed(decimals)}${suffix}`;
  }

  // --- Recursive Directory & File Intake ---
  async function readAllDirectoryEntries(dirReader) {
    const all = [];
    while (true) {
      const batch = await new Promise((resolve, reject) => dirReader.readEntries(resolve, reject));
      if (!batch.length) break;
      all.push(...batch);
    }
    return all;
  }

  async function collectEntryFiles(entry, prefix = '') {
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      return [{ file, path: prefix ? `${prefix}/${file.name}` : file.name }];
    }
    if (entry.isDirectory) {
      const dirReader = entry.createReader();
      const children = await readAllDirectoryEntries(dirReader);
      const out = [];
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      for (const child of children) {
        const sub = await collectEntryFiles(child, nextPrefix);
        out.push(...sub);
      }
      return out;
    }
    return [];
  }

  async function extractDroppedEntries(dataTransfer) {
    const items = Array.from(dataTransfer.items || []);
    if (items.length && typeof items[0].webkitGetAsEntry === 'function') {
      const collected = [];
      for (const item of items) {
        if (item.kind !== 'file') continue;
        const entry = item.webkitGetAsEntry();
        if (entry) {
          const files = await collectEntryFiles(entry, '');
          collected.push(...files);
        }
      }
      if (collected.length) return collected;
    }
    return Array.from(dataTransfer.files || []).map((file) => ({
      file,
      path: file.webkitRelativePath || file.name,
    }));
  }

  async function ingestFileEntries(entries) {
    if (!entries || !entries.length) return;
    const { pairs, ignoredCount, rawOnlyCount } = window.DexaParser.matchArchiveFiles(entries);

    if (!pairs.length) {
      if (rawOnlyCount > 0) {
        showToast(
          `Found ${rawOnlyCount} raw .r0x file(s) without matching .p0x processed file(s). Please include the .p0x file(s) from your Hologic archive.`,
          'warn',
          6500
        );
      } else {
        showToast(
          `No Hologic .p0x scan files found among ${ignoredCount} file(s). Drop your APEX Archive folder or select .p0x / .r0x files.`,
          'warn',
          6000
        );
      }
      return;
    }

    // If user currently has synthetic demo loaded, clear demo before loading real scans
    if (state.isDemoMode) {
      state.scans = [];
      state.isDemoMode = false;
    }

    let added = 0;
    let skipped = 0;
    let duplicates = 0;
    const errors = [];

    for (const pair of pairs) {
      try {
        const pBuf = await pair.pFile.arrayBuffer();
        const rBuf = pair.rFile ? await pair.rFile.arrayBuffer() : null;
        const parsed = window.DexaParser.parseHologicScan(pBuf, rBuf, {
          pName: pair.pFile.name,
          rName: pair.rFile ? pair.rFile.name : null,
        });

        const existingIdx = state.scans.findIndex((s) => s.meta.scan.uid === parsed.meta.scan.uid);
        if (existingIdx >= 0) {
          // If the new upload includes a paired .r0x and the previous didn't, upgrade it
          if (parsed.meta.source.has_raw_r0x && !state.scans[existingIdx].meta.source.has_raw_r0x) {
            state.scans[existingIdx] = parsed;
            added++;
          } else {
            duplicates++;
          }
        } else {
          state.scans.push(parsed);
          added++;
        }
      } catch (err) {
        skipped++;
        errors.push(err.message || String(err));
      }
    }

    if (added > 0) {
      sortAndSelectLatest();
      const rawCount = state.scans.filter((s) => s.meta.source.has_raw_r0x).length;
      showToast(
        `Loaded ${added} scan${added > 1 ? 's' : ''} (${state.scans.length} total, ${rawCount} with raw .r0x detector data).`,
        'good',
        4500
      );
    }
    if (duplicates > 0) {
      showToast(`Skipped ${duplicates} duplicate scan${duplicates > 1 ? 's' : ''} already loaded.`, 'info');
    }
    if (skipped > 0) {
      showToast(`Skipped ${skipped} unsupported file(s): ${errors[0]}`, 'warn', 7000);
    }
  }

  function sortAndSelectLatest() {
    state.scans.sort((a, b) => (a.meta.scan.scan_timestamp_ms || 0) - (b.meta.scan.scan_timestamp_ms || 0));
    state.activeIndex = state.scans.length - 1;
    state.compareIndex = Math.max(0, state.scans.length - 2);
    enterWorkspace();
  }

  function loadSyntheticDemo(silent = false) {
    state.scans = window.DexaDemo.createDemoSeries();
    state.isDemoMode = true;
    state.privacyMode = false;
    updatePrivacyButton();
    sortAndSelectLatest();
    if (!silent) {
      showToast('Loaded 3-scan synthetic phantom series (2024–2026) — 100% fictional demo data.', 'info', 5000);
    }
  }

  function unloadAll() {
    state.scans = [];
    state.activeIndex = 0;
    state.compareIndex = 0;
    state.isDemoMode = false;
    el.workspaceView.classList.add('hidden');
    el.headerStrip.classList.add('hidden');
    el.landingView.classList.remove('hidden');
    el.scanSwitcher.style.display = 'none';
    el.btnPrivacy.style.display = 'none';
    el.btnDiagnostics.style.display = 'none';
    el.btnUnload.style.display = 'none';
    el.hdrName.textContent = 'Local Hologic DXA Workstation';
    el.hdrSub.textContent = '100% client-side • Your scan files never leave your computer';
  }

  function enterWorkspace() {
    el.landingView.classList.add('hidden');
    el.workspaceView.classList.remove('hidden');
    el.headerStrip.classList.remove('hidden');
    el.scanSwitcher.style.display = 'flex';
    el.btnPrivacy.style.display = 'inline-flex';
    el.btnDiagnostics.style.display = 'inline-flex';
    el.btnUnload.style.display = 'inline-flex';
    renderScanSwitcher();
    activateCurrentScan();
  }

  function renderScanSwitcher() {
    const sel = el.selScan;
    sel.innerHTML = '';
    state.scans.forEach((scan, i) => {
      const m = scan.meta;
      const wt = m.patient.dxa_measured_weight_lb !== null ? `${m.patient.dxa_measured_weight_lb.toFixed(1)} lb` : '';
      const pf = m.indices ? `${m.indices.total_pct_fat.toFixed(1)}% fat` : '';
      const rawTag = m.source.has_raw_r0x ? ' +r0x' : '';
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = `${m.scan.scan_date_iso}${wt ? ' • ' + wt : ''}${pf ? ' • ' + pf : ''}${rawTag}`;
      if (i === state.activeIndex) opt.selected = true;
      sel.appendChild(opt);
    });
    el.btnPrevScan.disabled = state.activeIndex <= 0;
    el.btnNextScan.disabled = state.activeIndex >= state.scans.length - 1;
    el.tabBtnTrends.textContent = state.scans.length > 1 ? `Trends (${state.scans.length})` : 'Trends';
  }

  function updatePrivacyButton() {
    if (state.privacyMode) {
      el.btnPrivacy.textContent = 'Hide PII: ON';
      el.btnPrivacy.classList.add('privacy-on');
    } else {
      el.btnPrivacy.textContent = 'Hide PII: OFF';
      el.btnPrivacy.classList.remove('privacy-on');
    }
  }

  function activateCurrentScan() {
    const scan = activeScan();
    if (!scan) return;

    // Update layer button availability
    const hasMask = Boolean(scan.maps.maskRaw);
    const hasRaw = Boolean(scan.maps.r04Hi && scan.maps.r04Lo);
    el.btnLayerMask.disabled = !hasMask;
    el.btnLayerRHi.disabled = !hasRaw;
    el.btnLayerRLo.disabled = !hasRaw;
    el.btnLayerRHi.querySelector('.desc').textContent = hasRaw
      ? `${scan.maps.r04W}×${scan.maps.r04H} stitched passes, high-energy`
      : 'Requires paired .r0x file';
    el.btnLayerRLo.querySelector('.desc').textContent = hasRaw
      ? `${scan.maps.r04W}×${scan.maps.r04H} stitched passes, low-energy`
      : 'Requires paired .r0x file';

    if ((state.currentLayer === 'r04_hi' || state.currentLayer === 'r04_lo') && !hasRaw) {
      setLayer('comp');
    } else if (state.currentLayer === 'mask' && !hasMask) {
      setLayer('comp');
    }

    renderHeader();
    rebuildOffscreen();
    renderMain();
    renderSlice();
    renderAllTabs();
  }

  function setLayer(layer) {
    state.currentLayer = layer;
    document.querySelectorAll('.layer-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.layer === layer);
    });
    rebuildOffscreen();
    renderMain();
  }

  function renderHeader() {
    const scan = activeScan();
    if (!scan) return;
    const M = scan.meta;
    const hide = state.privacyMode;

    const fullName = hide
      ? 'Anonymous Patient'
      : `${M.patient.first_name || ''} ${M.patient.last_name || ''}`.trim() || 'Whole Body DXA Scan';
    const facility = hide ? 'Facility Redacted' : M.scan.facility || 'Local Archive';
    const serial = hide ? 'Redacted' : M.scan.serial_number || '—';

    el.hdrName.textContent = `${fullName} — Whole Body DXA`;
    el.hdrSub.textContent = `${facility} • ${M.scan.model} (S/N ${serial}) • ${M.scan.scan_datetime || M.scan.scan_date_iso}`;

    const wtStr =
      M.patient.dxa_measured_weight_lb !== null
        ? `<strong>${M.patient.dxa_measured_weight_lb.toFixed(2)} lb</strong> (${M.patient.dxa_measured_weight_kg.toFixed(1)} kg)`
        : '—';
    const fatStr = M.indices ? `<strong>${M.indices.total_pct_fat.toFixed(2)}%</strong>` : '—';
    const bmdStr = M.bmd_regions.Total ? `<strong>${M.bmd_regions.Total.bmd_g_cm2.toFixed(3)} g/cm²</strong>` : '—';
    const vatStr = M.abdominal_adipose
      ? `<strong>${M.abdominal_adipose.vat_area_cm2.toFixed(1)} / ${M.abdominal_adipose.sat_area_cm2.toFixed(1)} cm²</strong>`
      : 'N/A';

    el.hdrMeta.innerHTML = `
      <div>DXA Weight: ${wtStr}</div>
      <div>Body Fat: ${fatStr}</div>
      <div>Total BMD: ${bmdStr}</div>
      <div>VAT / SAT: ${vatStr}</div>
      <div>Grid: <strong>${scan.maps.w}&times;${scan.maps.h}</strong></div>
    `;
  }

  // --- Imaging Colormaps & Offscreen Rendering ---
  function hologicRGB(v, isBody) {
    if (!isBody) return [0, 0, 0];
    if (v >= 0) {
      const t = Math.min(1, v / 85);
      return [255, Math.round(255 * Math.pow(t, 0.85)), 0];
    }
    const t = Math.min(1, -v / 100);
    if (t < 0.30) {
      const u = t / 0.30;
      return [Math.round(255 * (1 - 0.55 * u)), 0, Math.round(255 * u)];
    }
    if (t < 0.65) {
      const u = (t - 0.30) / 0.35;
      return [Math.round(115 * (1 - u)), Math.round(45 * u), 255];
    }
    const u = (t - 0.65) / 0.35;
    return [0, Math.round(45 + 210 * u), 255];
  }

  function fatHeatRGB(v, isBody) {
    if (!isBody) return [8, 10, 14];
    if (v < 0) {
      const t = Math.min(1, -v / 100);
      return [Math.round(28 + 30 * t), Math.round(48 + 55 * t), Math.round(85 + 95 * t)];
    }
    const t = Math.min(1, v / 80);
    if (t < 0.25) { const u = t / 0.25; return [Math.round(15 + 15 * u), Math.round(80 + 100 * u), Math.round(120 - 20 * u)]; }
    if (t < 0.55) { const u = (t - 0.25) / 0.30; return [Math.round(30 + 215 * u), Math.round(180 + 20 * u), Math.round(100 - 80 * u)]; }
    if (t < 0.82) { const u = (t - 0.55) / 0.27; return [255, Math.round(200 - 110 * u), Math.round(20 - 15 * u)]; }
    const u = (t - 0.82) / 0.18;
    return [255, Math.round(90 + 165 * u), Math.round(5 + 190 * u)];
  }

  function adjGray(v) {
    let x = (v - 128) * state.contrast + 128 + state.brightness;
    if (x < 0) x = 0;
    else if (x > 255) x = 255;
    return state.invertGray ? 255 - x : x;
  }

  function rebuildOffscreen() {
    const scan = activeScan();
    if (!scan) return;
    const { w: W, h: H, m72, m74, m76, lo76, hi76, maskW, maskH, maskRaw, r04W, r04H, r04Hi, r04Lo } = scan.maps;
    const layer = state.currentLayer;

    if (layer === 'comp' || layer === 'xray' || layer === 'tissue' || layer === 'fatmap') {
      offCanvas.width = W;
      offCanvas.height = H;
      const img = offCtx.createImageData(W, H);
      const d = img.data;

      if (layer === 'comp' || layer === 'fatmap') {
        const fn = layer === 'comp' ? hologicRGB : fatHeatRGB;
        for (let i = 0; i < W * H; i++) {
          const isBody = m74[i] > 0;
          const [r, g, b] = fn(m72[i], isBody);
          const p = i * 4;
          if (!isBody) {
            d[p] = r; d[p + 1] = g; d[p + 2] = b; d[p + 3] = 255;
            continue;
          }
          d[p] = Math.max(0, Math.min(255, Math.round((r - 128) * state.contrast + 128 + state.brightness)));
          d[p + 1] = Math.max(0, Math.min(255, Math.round((g - 128) * state.contrast + 128 + state.brightness)));
          d[p + 2] = Math.max(0, Math.min(255, Math.round((b - 128) * state.contrast + 128 + state.brightness)));
          d[p + 3] = 255;
        }
      } else if (layer === 'xray') {
        const lo = Math.max(0, lo76);
        const hi = Math.max(lo + 10, hi76);
        const sc = 255 / (hi - lo);
        for (let i = 0; i < W * H; i++) {
          const raw = Math.max(0, Math.min(255, (m76[i] - lo) * sc));
          const c = Math.round(adjGray(raw));
          const p = i * 4;
          d[p] = d[p + 1] = d[p + 2] = c; d[p + 3] = 255;
        }
      } else if (layer === 'tissue') {
        for (let i = 0; i < W * H; i++) {
          const v = m74[i];
          let raw = 0;
          if (v > 0) {
            const t = Math.max(0, Math.min(1, (v - 0.5) / 4.1));
            raw = 255 * Math.pow(t, 1.35);
          }
          const c = Math.round(adjGray(raw));
          const p = i * 4;
          d[p] = d[p + 1] = d[p + 2] = c; d[p + 3] = 255;
        }
      }
      offCtx.putImageData(img, 0, 0);
    } else if (layer === 'mask' && maskRaw) {
      offCanvas.width = maskW;
      offCanvas.height = maskH;
      const img = offCtx.createImageData(maskW, maskH);
      const d = img.data;
      const cols = { 0: [45, 165, 110], 1: [240, 248, 255], 2: [10, 12, 18], 3: [245, 110, 65] };
      for (let i = 0; i < maskW * maskH; i++) {
        const c = cols[maskRaw[i]] || [150, 0, 150];
        const p = i * 4;
        d[p] = c[0]; d[p + 1] = c[1]; d[p + 2] = c[2]; d[p + 3] = 255;
      }
      offCtx.putImageData(img, 0, 0);
    } else if ((layer === 'r04_hi' || layer === 'r04_lo') && r04Hi && r04Lo) {
      const arr = layer === 'r04_hi' ? r04Hi : r04Lo;
      offCanvas.width = r04W;
      offCanvas.height = r04H;
      const img = offCtx.createImageData(r04W, r04H);
      const d = img.data;
      for (let i = 0; i < r04W * r04H; i++) {
        const c = Math.round(adjGray(arr[i]));
        const p = i * 4;
        d[p] = d[p + 1] = d[p + 2] = c; d[p + 3] = 255;
      }
      offCtx.putImageData(img, 0, 0);
    }
    updateLegend();
  }

  function updateLegend() {
    const scan = activeScan();
    if (!scan) return;
    const layer = state.currentLayer;
    const rName = state.privacyMode ? 'raw.r0x' : (scan.meta.source.r_filename || '.r0x');
    if (layer === 'comp') {
      el.legendBox.innerHTML = `<div><strong>Hologic Color Scale</strong> (Tag 0x0172)</div>
        <div class="grad-bar" style="background:linear-gradient(90deg,#ffff00,#ff8800,#ff0000,#8800ff,#0055ff,#00ffff)"></div>
        <div class="grad-labels"><span>High Fat (+85%)</span><span>Lean (0%)</span><span>Dense Bone (-100)</span></div>`;
    } else if (layer === 'fatmap') {
      el.legendBox.innerHTML = `<div><strong>Soft-Tissue % Fat Heatmap</strong> (Bone muted blue)</div>
        <div class="grad-bar" style="background:linear-gradient(90deg,#0f5078,#1eb464,#f5c814,#ff5a05,#ffffc8)"></div>
        <div class="grad-labels"><span>0% Fat</span><span>25%</span><span>50%</span><span>80%+ Fat</span></div>`;
    } else if (layer === 'mask') {
      el.legendBox.innerHTML = `<div><strong>Scanner Classification Mask</strong> (Tag 0x0454)</div>
        <div style="display:flex;gap:10px;margin-top:4px;font-size:10.5px;">
          <span style="color:#f0f8ff;">&#9632; Bone</span>
          <span style="color:#2da56e;">&#9632; Near-Bone Soft</span>
          <span style="color:#f56e41;">&#9632; Pure Soft Baseline</span>
        </div>`;
    } else if (layer === 'xray') {
      el.legendBox.innerHTML = `<div><strong>Skeletal / BMD Q-Map</strong> (Tag 0x0176) &mdash; Adjust Contrast &amp; Level to inspect bone structure</div>`;
    } else if (layer === 'tissue') {
      el.legendBox.innerHTML = `<div><strong>Soft Tissue Attenuation</strong> (Tag 0x0174) &mdash; Lungs, heart silhouette &amp; body contour</div>`;
    } else {
      el.legendBox.innerHTML = `<div><strong>Raw Stitched Fan-Beam Detector</strong> (${escapeHtml(rName)}) &mdash; ${layer === 'r04_hi' ? '140 kVp High Energy' : '100 kVp Low Energy'}</div>`;
    }
  }

  // --- Main Canvas Rendering ---
  function computeDrawRect(physW, physH) {
    const cw = el.scanCanvas.width;
    const ch = el.scanCanvas.height;
    const pad = 20;
    const aspectHW = physH / physW;
    const baseH = Math.max(100, ch - pad * 2);
    const baseW = baseH / aspectHW;
    const w = baseW * state.zoom;
    const h = baseH * state.zoom;
    const x = (cw - w) / 2 + state.panX;
    const y = (ch - h) / 2 + state.panY;
    return { x, y, w, h };
  }

  function renderMain() {
    const scan = activeScan();
    if (!scan) return;
    const M = scan.meta;
    const physW = M.scan.physical_width_cm;
    const physH = M.scan.physical_height_cm;
    const [maskW, maskH] = M.scan.analysis_grid;

    el.scanCanvas.width = el.canvasWrap.clientWidth;
    el.scanCanvas.height = el.canvasWrap.clientHeight;
    ctx.fillStyle = '#05070b';
    ctx.fillRect(0, 0, el.scanCanvas.width, el.scanCanvas.height);

    const dr = computeDrawRect(physW, physH);
    state.drawRect = dr;
    ctx.imageSmoothingEnabled = state.currentLayer !== 'mask';
    ctx.drawImage(offCanvas, dr.x, dr.y, dr.w, dr.h);

    const sx = (nx) => dr.x + nx * dr.w;
    const sy = (ny) => dr.y + ny * dr.h;

    // Physical 10 cm Grid
    if (state.showGrid) {
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.lineWidth = 1;
      ctx.font = '10px ui-monospace, Consolas, monospace';
      ctx.fillStyle = 'rgba(56, 189, 248, 0.65)';
      for (let cm = 10; cm < physW; cm += 10) {
        const px = sx(cm / physW);
        ctx.beginPath(); ctx.moveTo(px, dr.y); ctx.lineTo(px, dr.y + dr.h); ctx.stroke();
      }
      for (let cm = 10; cm < physH; cm += 10) {
        const py = sy(cm / physH);
        ctx.beginPath(); ctx.moveTo(dr.x, py); ctx.lineTo(dr.x + dr.w, py); ctx.stroke();
        ctx.fillText(`${cm}cm`, dr.x + 4, py - 2);
      }
      ctx.restore();
    }

    // Android / Gynoid / L4-L5 VAT Boxes
    if (state.showVat && M.roi_vertices && M.roi_vertices.length >= 10) {
      const pts = M.roi_vertices;
      const yNeck = pts[0][1] / maskH;
      const yPelvis = pts[6][1] / maskH;
      const androidH = 0.20 * (yPelvis - yNeck);
      const yAndTop = yPelvis - androidH;
      const sliceCm = M.abdominal_adipose ? M.abdominal_adipose.slice_thickness_cm : 5.2;
      const vatH = sliceCm / physH;
      const yVatBot = yPelvis - 1.0 / physH;
      const yVatTop = yVatBot - vatH;
      const yGynTop = yPelvis + 1.5 * androidH;
      const yGynBot = yGynTop + 2.0 * androidH;

      const xL = sx(pts[6][0] / maskW);
      const xR = sx(pts[9][0] / maskW);
      ctx.save();
      ctx.fillStyle = 'rgba(251, 191, 36, 0.14)';
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)';
      ctx.lineWidth = 1.2;
      ctx.fillRect(xL, sy(yAndTop), xR - xL, sy(yPelvis) - sy(yAndTop));
      ctx.strokeRect(xL, sy(yAndTop), xR - xL, sy(yPelvis) - sy(yAndTop));

      ctx.fillStyle = 'rgba(239, 68, 68, 0.24)';
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.95)';
      ctx.lineWidth = 1.5;
      ctx.fillRect(xL, sy(yVatTop), xR - xL, sy(yVatBot) - sy(yVatTop));
      ctx.strokeRect(xL, sy(yVatTop), xR - xL, sy(yVatBot) - sy(yVatTop));

      ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.8)';
      ctx.lineWidth = 1.2;
      ctx.fillRect(xL - 8, sy(yGynTop), xR - xL + 16, sy(yGynBot) - sy(yGynTop));
      ctx.strokeRect(xL - 8, sy(yGynTop), xR - xL + 16, sy(yGynBot) - sy(yGynTop));

      const lblX = dr.x + dr.w + 10;
      const drawLabel = (text, color, boxRight, yPx) => {
        ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash([2, 2]);
        ctx.beginPath(); ctx.moveTo(boxRight, yPx); ctx.lineTo(lblX - 4, yPx); ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = 'bold 10.5px sans-serif';
        ctx.fillStyle = color;
        ctx.fillText(text, lblX, yPx + 3.5);
      };
      drawLabel('ANDROID', '#fbbf24', xR, sy(yAndTop) + 6);
      drawLabel(`VAT ${sliceCm.toFixed(1)}cm`, '#f87171', xR, sy((yVatTop + yVatBot) / 2));
      drawLabel('GYNOID', '#38bdf8', xR + 8, sy((yGynTop + yGynBot) / 2));
      ctx.restore();
    }

    // Hologic 14-vertex ROI Lines
    if (state.showRoi && M.roi_vertices && M.roi_vertices.length >= 14) {
      const p = M.roi_vertices.map(([x, y]) => [sx(x / maskW), sy(y / maskH)]);
      ctx.save();
      ctx.strokeStyle = 'rgba(250, 224, 90, 0.9)';
      ctx.lineWidth = 1.3;
      const line = (a, b) => { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); };
      ctx.beginPath(); ctx.moveTo(dr.x, p[0][1]); ctx.lineTo(dr.x + dr.w, p[0][1]); ctx.stroke();
      line(p[0], p[6]); line(p[6], p[11]);
      line(p[3], p[9]); line(p[9], p[13]);
      line(p[1], p[4]); line(p[4], p[7]);
      line(p[2], p[5]); line(p[5], p[8]);
      line(p[4], p[5]);
      line(p[6], p[9]);
      line(p[6], p[10]); line(p[9], p[10]);
      line(p[10], p[12]);
      ctx.restore();
    }

    // Horizontal Cross-Section Slice Indicator Line
    if (state.showSliceLine && state.sliceYNorm >= 0 && state.sliceYNorm <= 1) {
      const py = sy(state.sliceYNorm);
      ctx.save();
      ctx.strokeStyle = state.sliceLocked ? 'rgba(52, 211, 153, 0.9)' : 'rgba(255, 255, 255, 0.55)';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(dr.x, py); ctx.lineTo(dr.x + dr.w, py); ctx.stroke();
      ctx.restore();
    }

    // Ruler overlay
    if (state.rulerPts) {
      const [a, b] = state.rulerPts;
      const x1 = sx(a.nx), y1 = sy(a.ny), x2 = sx(b.nx), y2 = sy(b.ny);
      const dxCm = (b.nx - a.nx) * physW;
      const dyCm = (b.ny - a.ny) * physH;
      const distCm = Math.hypot(dxCm, dyCm);
      const distIn = distCm / 2.54;
      ctx.save();
      ctx.strokeStyle = '#34d399'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      for (const [cx, cy] of [[x1, y1], [x2, y2]]) {
        ctx.fillStyle = '#34d399';
        ctx.beginPath(); ctx.arc(cx, cy, 4, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      el.rulerHud.style.display = 'block';
      el.rulerHud.innerHTML = `Ruler: <span class="val">${distCm.toFixed(2)} cm</span> (<span class="val">${distIn.toFixed(2)} in</span>)<br><span style="color:#8b9bb8;font-size:11px;">&Delta;X ${Math.abs(dxCm).toFixed(1)} cm &bull; &Delta;Y ${Math.abs(dyCm).toFixed(1)} cm</span>`;
    }
  }

  // --- Horizontal Cross-Section Slice Chart ---
  function renderSlice() {
    const scan = activeScan();
    if (!scan) return;
    const { w: W, h: H, m72, m74, m76, hi76 } = scan.maps;
    const physW = scan.meta.scan.physical_width_cm;
    const physH = scan.meta.scan.physical_height_cm;

    el.sliceCanvas.width = el.sliceCanvas.clientWidth;
    el.sliceCanvas.height = el.sliceCanvas.clientHeight;
    const cw = el.sliceCanvas.width;
    const ch = el.sliceCanvas.height;
    sCtx.fillStyle = '#faf7fa';
    sCtx.fillRect(0, 0, cw, ch);

    const y = Math.max(0, Math.min(H - 1, Math.round(state.sliceYNorm * (H - 1))));
    const heightFromTopCm = (y / Math.max(1, H - 1)) * physH;
    el.sliceLabel.textContent = `Row ${y}/${H} (${heightFromTopCm.toFixed(1)} cm from top${state.sliceLocked ? ' — LOCKED, click to unlock' : ''})`;

    let xMin = W, xMax = -1;
    const rowOff = y * W;
    for (let x = 0; x < W; x++) {
      if (m74[rowOff + x] > 0.1) {
        if (x < xMin) xMin = x;
        if (x > xMax) xMax = x;
      }
    }
    const spanCm = xMax > xMin ? ((xMax - xMin) / W) * physW : 0;
    el.sliceWidthTxt.textContent = spanCm > 0 ? `Span: ${spanCm.toFixed(1)} cm (${(spanCm / 2.54).toFixed(1)} in)` : '';

    sCtx.strokeStyle = 'rgba(58, 28, 56, 0.09)';
    sCtx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75]) {
      const gy = ch * frac;
      sCtx.beginPath(); sCtx.moveTo(0, gy); sCtx.lineTo(cw, gy); sCtx.stroke();
    }

    const qMax = Math.max(120, hi76 || 180);
    sCtx.strokeStyle = '#6a3066';
    sCtx.lineWidth = 1.6;
    sCtx.beginPath();
    for (let px = 0; px < cw; px++) {
      const x = Math.min(W - 1, Math.floor((px / cw) * W));
      const v76 = Math.max(0, Math.min(qMax, m76[rowOff + x]));
      const py = ch - 6 - (v76 / qMax) * (ch - 14);
      if (px === 0) sCtx.moveTo(px, py); else sCtx.lineTo(px, py);
    }
    sCtx.stroke();

    sCtx.strokeStyle = '#c46d15';
    sCtx.lineWidth = 1.9;
    sCtx.beginPath();
    let started = false;
    for (let px = 0; px < cw; px++) {
      const x = Math.min(W - 1, Math.floor((px / cw) * W));
      const isBody = m74[rowOff + x] > 0;
      const v72 = m72[rowOff + x];
      if (isBody && v72 >= 0) {
        const py = ch - 6 - (Math.min(100, v72) / 100) * (ch - 14);
        if (!started) { sCtx.moveTo(px, py); started = true; } else sCtx.lineTo(px, py);
      } else {
        started = false;
      }
    }
    sCtx.stroke();
  }

  // --- Right Panel Tabs ---
  function renderAllTabs() {
    renderHiddenTab();
    renderRegionsTab();
    renderTrendsTab();
    renderQcTab();
  }

  function renderHiddenTab() {
    const scan = activeScan();
    if (!scan) return;
    const M = scan.meta;
    const ab = M.abdominal_adipose;
    const idx = M.indices;
    const pName = state.privacyMode ? 'scan.p0x' : M.source.p_filename;

    let html = '';

    if (ab) {
      html += `
        <div class="card">
          <h3>Abdominal Fat: VAT vs SAT vs TAT <span class="badge-new">Raw Tag 0x04bc</span></h3>
          <div class="note" style="margin-bottom:8px;">
            Standard clinic PDFs typically report only <strong>Visceral Fat (VAT)</strong>. Inside <code>${escapeHtml(pName)}</code>, Hologic stores the full <strong>${ab.slice_thickness_cm.toFixed(2)} cm L4&ndash;L5</strong> cross-section including <strong>Subcutaneous (SAT)</strong> and <strong>Total Abdominal Fat (TAT)</strong>:
          </div>
          <div class="kpi-grid">
            <div class="kpi">
              <div class="lbl">Visceral (VAT)</div>
              <div class="num" style="color:var(--bad);">${ab.vat_area_cm2.toFixed(1)} cm&sup2;</div>
              <div class="sub">${ab.vat_mass_g.toFixed(1)} g (${(ab.vat_mass_g / G_PER_LB).toFixed(2)} lb)<br>${ab.vat_volume_cm3.toFixed(0)} cm&sup3;</div>
            </div>
            <div class="kpi">
              <div class="lbl">Subcutaneous (SAT)</div>
              <div class="num" style="color:var(--accent);">${ab.sat_area_cm2.toFixed(1)} cm&sup2;</div>
              <div class="sub">${ab.sat_mass_g.toFixed(1)} g (${(ab.sat_mass_g / G_PER_LB).toFixed(2)} lb)<br>${ab.sat_volume_cm3.toFixed(0)} cm&sup3;</div>
            </div>
            <div class="kpi">
              <div class="lbl">Total Abd. (TAT)</div>
              <div class="num">${ab.tat_area_cm2.toFixed(1)} cm&sup2;</div>
              <div class="sub">${ab.tat_mass_g.toFixed(1)} g (${(ab.tat_mass_g / G_PER_LB).toFixed(2)} lb)<br>${ab.tat_volume_cm3.toFixed(0)} cm&sup3;</div>
            </div>
          </div>
          <div class="stacked-bar">
            <div class="bar-vat" style="width:${ab.vat_pct_of_tat.toFixed(1)}%" title="VAT ${ab.vat_pct_of_tat.toFixed(1)}%"></div>
            <div class="bar-sat" style="width:${ab.sat_pct_of_tat.toFixed(1)}%" title="SAT ${ab.sat_pct_of_tat.toFixed(1)}%"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);">
            <span><strong style="color:var(--bad);">${ab.vat_pct_of_tat.toFixed(1)}%</strong> Visceral</span>
            <span>VAT / SAT Ratio: <strong style="color:var(--text);">${ab.vat_to_sat_ratio.toFixed(3)}</strong></span>
            <span><strong style="color:var(--accent);">${ab.sat_pct_of_tat.toFixed(1)}%</strong> Subcutaneous</span>
          </div>
        </div>
      `;

      const shellKeys = [
        'L4-L5 Slice: Outer Skin (Total Abdomen)',
        'L4-L5 Slice: Outer Abdominal Muscle Wall',
        'L4-L5 Slice: Inner Abdominal Cavity',
        'Android + Gynoid Combined',
      ].filter((k) => M.abdominal_subregions && M.abdominal_subregions[k]);

      if (shellKeys.length) {
        html += `
          <div class="card">
            <h3>InnerCore&trade; Concentric Abdominal Layers <span class="badge-new">Raw Tag 0x04bc</span></h3>
            <div class="note" style="margin-bottom:8px;">Concentric tissue shells measured in the ${ab.slice_thickness_cm.toFixed(2)} cm L4&ndash;L5 slice (stepping inward from outer skin to abdominal cavity):</div>
            <table class="data-tbl">
              <thead><tr><th>Abdominal Shell</th><th>Fat (g)</th><th>Lean+BMC (g)</th><th>Total (g)</th><th>% Fat</th></tr></thead>
              <tbody>
                ${shellKeys.map((k) => {
                  const s = M.abdominal_subregions[k];
                  return `<tr><td>${k.replace('L4-L5 Slice: ', '')}</td><td>${s.fat_g.toFixed(1)}</td><td>${s.lean_plus_bmc_g.toFixed(1)}</td><td>${s.total_g.toFixed(1)}</td><td>${s.pct_fat.toFixed(2)}%</td></tr>`;
                }).join('')}
              </tbody>
            </table>
            ${ab.stored_metric_9 > 0 && ab.stored_metric_10 > 0 ? `
              <div class="note" style="margin-top:8px;">
                Stored contour/circumference-scale metrics in <code>0x04bc</code>: <strong>${ab.stored_metric_9.toFixed(2)} cm</strong> (${(ab.stored_metric_9 / 2.54).toFixed(1)} in) and <strong>${ab.stored_metric_10.toFixed(2)} cm</strong> (${(ab.stored_metric_10 / 2.54).toFixed(1)} in).
              </div>` : ''}
          </div>
        `;
      }
    } else {
      html += `
        <div class="card">
          <h3>Abdominal Fat (VAT / SAT / TAT)</h3>
          <div class="note">InnerCore abdominal adipose data (tag <code>0x04bc</code>) was not present in this scan file. Some older APEX configurations or non-InnerCore protocols omit this record.</div>
        </div>
      `;
    }

    if (idx) {
      const entLb = M.patient.entered_weight_lb;
      const dxaLb = M.patient.dxa_measured_weight_lb;
      const wtDiffLb = entLb !== null && dxaLb !== null ? entLb - dxaLb : null;
      const hasDiscrepancy = wtDiffLb !== null && Math.abs(wtDiffLb) >= 2.0;
      const bmiDiff =
        idx.bmi_entered_weight !== null && idx.bmi_dxa_measured_weight !== null
          ? idx.bmi_dxa_measured_weight - idx.bmi_entered_weight
          : null;

      html += `
        <div class="card">
          <h3>Entered vs. DXA-Measured BMI &amp; Extra Indices
            <span class="${hasDiscrepancy ? 'badge-warn' : 'badge-new'}">${hasDiscrepancy ? 'Weight Mismatch' : 'Weights Aligned'}</span>
          </h3>
          <div class="kpi-grid-2">
            <div class="kpi">
              <div class="lbl">Entered Weight BMI (${entLb !== null ? entLb.toFixed(1) + ' lb' : '—'})</div>
              <div class="num" style="color:${hasDiscrepancy ? 'var(--warn)' : 'var(--text)'};">${fmtNum(idx.bmi_entered_weight, 2)}</div>
              <div class="sub">Profile weight entered at clinic</div>
            </div>
            <div class="kpi">
              <div class="lbl">DXA-Measured BMI (${dxaLb !== null ? dxaLb.toFixed(1) + ' lb' : '—'})</div>
              <div class="num" style="color:var(--good);">${fmtNum(idx.bmi_dxa_measured_weight, 2)}</div>
              <div class="sub">${bmiDiff !== null ? `${fmtSigned(bmiDiff, 2)} BMI (${fmtSigned(-wtDiffLb, 1)} lb vs entered)` : 'Calculated from total scan mass'}</div>
            </div>
          </div>
          <div class="kv-row"><span>(Lean + BMC) / Height&sup2;</span><span>${fmtNum(idx.lean_plus_bmc_index_kg_m2, 3, ' kg/m²')}</span></div>
          <div class="kv-row"><span>Appendicular (Lean + BMC) / Height&sup2;</span><span>${fmtNum(idx.appen_lean_plus_bmc_index_kg_m2, 3, ' kg/m²')}</span></div>
          <div class="kv-row"><span>Lean Mass Index (LMI)</span><span>${fmtNum(idx.lean_mass_index_kg_m2, 3, ' kg/m²')}</span></div>
          <div class="kv-row"><span>Appendicular LMI (ALMI)</span><span>${fmtNum(idx.appen_lean_mass_index_kg_m2, 3, ' kg/m²')}</span></div>
          <div class="kv-row"><span>Fat Mass Index (FMI)</span><span>${fmtNum(idx.fat_mass_index_kg_m2, 3, ' kg/m²')}</span></div>
          <div class="kv-row"><span>Android / Gynoid Ratio</span><span>${fmtNum(idx.android_gynoid_ratio, 3)}</span></div>
          <div class="kv-row"><span>Exact Decimal Age at Scan</span><span>${fmtNum(M.patient.age_exact, 2, ' yrs')}</span></div>
        </div>
      `;
    }

    if (M.source.warnings && M.source.warnings.length) {
      html += `
        <div class="card">
          <h3>Parser Notes <span class="badge-info">${M.source.warnings.length}</span></h3>
          <div class="note">${M.source.warnings.map((w) => `&bull; ${escapeHtml(w)}`).join('<br>')}</div>
        </div>
      `;
    }

    el.tabHidden.innerHTML = html;
  }

  function renderRegionsTab() {
    const scan = activeScan();
    if (!scan) return;
    const M = scan.meta;
    const u = state.unitMode;
    const sym = M.symmetry;

    const symBar = (title, lVal, rVal, unit, diffPct) => {
      if (lVal === null || rVal === null || !Number.isFinite(diffPct)) return '';
      const clamped = Math.max(-15, Math.min(15, diffPct));
      const leftPct = clamped >= 0 ? 50 : 50 + (clamped / 15) * 50;
      const widthPct = (Math.abs(clamped) / 15) * 50;
      const side = diffPct > 0.3 ? `R +${diffPct.toFixed(1)}%` : diffPct < -0.3 ? `L +${Math.abs(diffPct).toFixed(1)}%` : 'Balanced';
      return `<div class="sym-row">
        <div class="sym-hdr"><span><strong>${title}</strong> (L: ${lVal} &bull; R: ${rVal} ${unit})</span><span style="color:var(--accent);font-family:monospace;">${side}</span></div>
        <div class="sym-track"><div class="sym-mid"></div><div class="sym-fill" style="left:${leftPct}%;width:${widthPct}%;"></div></div>
      </div>`;
    };

    let symNote = '';
    if (sym.legs && sym.arms) {
      const legSide = sym.legs.lean_diff_r_minus_l_g >= 0 ? 'right' : 'left';
      const legOther = legSide === 'right' ? 'left' : 'right';
      const legDiffMass = fmtMass(Math.abs(sym.legs.lean_diff_r_minus_l_g), u);
      const legDiffPct = Math.abs(sym.legs.lean_diff_pct).toFixed(1);
      const armDiffPct = Math.abs(sym.arms.lean_diff_pct).toFixed(1);
      symNote = `Your ${legSide} leg has <strong>+${legDiffMass} ${u} (+${legDiffPct}%)</strong> more lean mass than your ${legOther} leg; arms are within <strong>${armDiffPct}%</strong> of each other.`;
    }

    const bcaOrder = ['L Arm', 'R Arm', 'Trunk', 'L Leg', 'R Leg', 'Subtotal', 'Head', 'Total'].filter(
      (k) => M.body_composition && M.body_composition[k]
    );
    const bmdOrder = ['L Arm', 'R Arm', 'L Ribs', 'R Ribs', 'T Spine', 'L Spine', 'Pelvis', 'L Leg', 'R Leg', 'Subtotal', 'Head', 'Total'].filter(
      (k) => M.bmd_regions && M.bmd_regions[k]
    );

    el.tabRegions.innerHTML = `
      <div class="card">
        <h3>Left vs Right Symmetry</h3>
        ${sym.arms ? symBar('Arm Lean Mass', fmtMass(sym.arms.left_lean_g), fmtMass(sym.arms.right_lean_g), u, sym.arms.lean_diff_pct) : ''}
        ${sym.legs ? symBar('Leg Lean Mass', fmtMass(sym.legs.left_lean_g), fmtMass(sym.legs.right_lean_g), u, sym.legs.lean_diff_pct) : ''}
        ${sym.arms && sym.arms.left_bmd !== null ? symBar('Arm BMD', sym.arms.left_bmd.toFixed(3), sym.arms.right_bmd.toFixed(3), 'g/cm²', sym.arms.bmd_diff_pct) : ''}
        ${sym.legs && sym.legs.left_bmd !== null ? symBar('Leg BMD', sym.legs.left_bmd.toFixed(3), sym.legs.right_bmd.toFixed(3), 'g/cm²', sym.legs.bmd_diff_pct) : ''}
        ${sym.ribs ? symBar('Ribs BMD', sym.ribs.left_bmd.toFixed(3), sym.ribs.right_bmd.toFixed(3), 'g/cm²', sym.ribs.bmd_diff_pct) : ''}
        ${symNote ? `<div class="note">${symNote}</div>` : ''}
      </div>

      <div class="card">
        <h3>Body Composition (Tag 0x04b7)
          <span class="unit-toggle">
            <button data-u="lb" class="${u === 'lb' ? 'active' : ''}">lb</button>
            <button data-u="kg" class="${u === 'kg' ? 'active' : ''}">kg</button>
            <button data-u="g" class="${u === 'g' ? 'active' : ''}">g</button>
          </span>
        </h3>
        <table class="data-tbl">
          <thead><tr><th>Region</th><th>Fat (${u})</th><th>Lean (${u})</th><th>BMC (${u})</th><th>Total (${u})</th><th>%Fat</th></tr></thead>
          <tbody>
            ${bcaOrder.map((k) => {
              const r = M.body_composition[k];
              return `<tr class="${k === 'Total' ? 'total-row' : ''}">
                <td>${k}</td><td>${fmtMass(r.fat_g)}</td><td>${fmtMass(r.lean_g)}</td><td>${fmtMass(r.bmc_g)}</td><td>${fmtMass(r.total_g)}</td><td>${r.pct_fat.toFixed(2)}%</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>

      <div class="card">
        <h3>Bone Mineral Density (Tag 0x04b6)</h3>
        <table class="data-tbl">
          <thead><tr><th>Region</th><th>Area (cm&sup2;)</th><th>BMC (g)</th><th>BMD (g/cm&sup2;)</th></tr></thead>
          <tbody>
            ${bmdOrder.map((k) => {
              const r = M.bmd_regions[k];
              return `<tr class="${k === 'Total' ? 'total-row' : ''}">
                <td>${k}</td><td>${r.area_cm2.toFixed(2)}</td><td>${r.bmc_g.toFixed(2)}</td><td>${r.bmd_g_cm2.toFixed(4)}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;

    el.tabRegions.querySelectorAll('.unit-toggle button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.unitMode = btn.dataset.u;
        renderRegionsTab();
        renderTrendsTab();
      });
    });
  }

  function renderTrendsTab() {
    if (state.scans.length < 2) {
      el.tabTrends.innerHTML = `
        <div class="card">
          <div class="empty-state">
            <h4>Multi-Scan Trends &amp; Comparison</h4>
            <p>
              Currently viewing <strong>1 scan</strong>. Drop or select additional <code>.p0x</code> scans from your
              Hologic APEX Archive to automatically generate longitudinal trend charts and scan-to-scan body recomposition diffs.
            </p>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
              <button class="hdr-btn primary" id="btnTrendAddFolder">+ Add Archive Folder</button>
              <button class="hdr-btn" id="btnTrendAddFiles">+ Add Scan Files</button>
            </div>
          </div>
        </div>
      `;
      const b1 = document.getElementById('btnTrendAddFolder');
      const b2 = document.getElementById('btnTrendAddFiles');
      if (b1) b1.onclick = () => el.inputFolder.click();
      if (b2) b2.onclick = () => el.inputFiles.click();
      return;
    }

    const scans = state.scans;
    const u = state.unitMode === 'g' ? 'kg' : state.unitMode;
    const divG = u === 'lb' ? G_PER_LB : G_PER_KG;

    const first = scans[0].meta;
    const latest = scans[scans.length - 1].meta;
    const active = activeScan().meta;

    // Ensure valid compareIndex
    if (state.compareIndex >= scans.length || state.compareIndex === state.activeIndex) {
      state.compareIndex = state.activeIndex > 0 ? state.activeIndex - 1 : 0;
    }
    const base = scans[state.compareIndex].meta;

    const getFat = (m) => (m.body_composition.Total ? m.body_composition.Total.fat_g / divG : null);
    const getLean = (m) => (m.body_composition.Total ? m.body_composition.Total.lean_g / divG : null);
    const getTot = (m) => (m.body_composition.Total ? m.body_composition.Total.total_g / divG : null);
    const getPct = (m) => (m.indices ? m.indices.total_pct_fat : m.body_composition.Total ? m.body_composition.Total.pct_fat : null);
    const getVat = (m) => (m.abdominal_adipose ? m.abdominal_adipose.vat_area_cm2 : null);
    const getSat = (m) => (m.abdominal_adipose ? m.abdominal_adipose.sat_area_cm2 : null);
    const getBmd = (m) => (m.bmd_regions.Total ? m.bmd_regions.Total.bmd_g_cm2 : null);
    const getAlmi = (m) => (m.indices ? m.indices.appen_lean_mass_index_kg_m2 : null);

    // Overall summary (First -> Latest)
    const dFatAll = getFat(latest) !== null && getFat(first) !== null ? getFat(latest) - getFat(first) : null;
    const dLeanAll = getLean(latest) !== null && getLean(first) !== null ? getLean(latest) - getLean(first) : null;
    const dPctAll = getPct(latest) !== null && getPct(first) !== null ? getPct(latest) - getPct(first) : null;

    // Comparison table helper (active vs base)
    function cmpRow(label, vBase, vCur, dec, unitStr, invertGood = false) {
      if (vBase === null || vCur === null) return '';
      const diff = vCur - vBase;
      const cls = Math.abs(diff) < Math.pow(10, -dec) ? 'delta-neutral' : (invertGood ? (diff < 0 ? 'delta-pos' : 'delta-neg') : (diff > 0 ? 'delta-pos' : 'delta-neg'));
      return `<tr>
        <td>${label}</td>
        <td>${vBase.toFixed(dec)}${unitStr}</td>
        <td>${vCur.toFixed(dec)}${unitStr}</td>
        <td class="${cls}">${fmtSigned(diff, dec, unitStr)}</td>
      </tr>`;
    }

    // Dynamic SVG trend chart for N >= 2 points
    function makeTrendSvg(title, getter, unitStr, color, decimals = 1) {
      const pts = scans
        .map((s) => ({ date: s.meta.scan.scan_date_iso, ts: s.meta.scan.scan_timestamp_ms, val: getter(s.meta) }))
        .filter((p) => p.val !== null && Number.isFinite(p.val));
      if (pts.length < 2) return '';

      const vals = pts.map((p) => p.val);
      const mn = Math.min(...vals);
      const mx = Math.max(...vals);
      const pad = Math.max((mx - mn) * 0.25, 0.2);
      const lo = mn - pad;
      const hi = mx + pad;

      const xMin = 38, xMax = 332;
      const tsMin = pts[0].ts, tsMax = pts[pts.length - 1].ts;
      const useTimeScale = tsMax > tsMin;
      const xs = pts.map((p, i) =>
        useTimeScale
          ? xMin + ((p.ts - tsMin) / (tsMax - tsMin)) * (xMax - xMin)
          : xMin + (i / (pts.length - 1)) * (xMax - xMin)
      );
      const ys = pts.map((p) => 70 - ((p.val - lo) / (hi - lo)) * 50);

      const dTotal = pts[pts.length - 1].val - pts[0].val;
      const dLast = pts[pts.length - 1].val - pts[pts.length - 2].val;

      return `<div class="card">
        <h3>${title}
          <span style="font-size:10.5px;font-family:monospace;color:${color};">
            Prev: ${fmtSigned(dLast, decimals, unitStr)} &bull; All: ${fmtSigned(dTotal, decimals, unitStr)}
          </span>
        </h3>
        <svg viewBox="0 0 370 92" style="width:100%;height:92px;display:block;">
          <polyline fill="none" stroke="${color}" stroke-width="2.5" points="${xs.map((x, i) => `${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ')}" />
          ${xs.map((x, i) => `
            <circle cx="${x.toFixed(1)}" cy="${ys[i].toFixed(1)}" r="4.2" fill="${color}" stroke="#ffffff" stroke-width="1.5" />
            <text x="${x.toFixed(1)}" y="${(ys[i] - 9).toFixed(1)}" text-anchor="middle" fill="#111827" font-size="11" font-weight="700" font-family="monospace">${pts[i].val.toFixed(decimals)}${unitStr}</text>
            <text x="${x.toFixed(1)}" y="88" text-anchor="middle" fill="#526071" font-size="10">${pts[i].date.slice(0, 7)}</text>
          `).join('')}
        </svg>
      </div>`;
    }

    el.tabTrends.innerHTML = `
      <div class="card" style="border-color:#a7dfc9;background:var(--good-soft);">
        <h3>Overall Span (${first.scan.scan_date_iso} &rarr; ${latest.scan.scan_date_iso}) <span class="badge-new">${scans.length} Scans</span></h3>
        <div class="note">
          Across ${scans.length} loaded scans: Fat mass changed by <strong>${fmtSigned(dFatAll, 2, ' ' + u)}</strong>,
          Lean mass by <strong>${fmtSigned(dLeanAll, 2, ' ' + u)}</strong>,
          and Body Fat % by <strong>${fmtSigned(dPctAll, 2, '%')}</strong>.
        </div>
      </div>

      <div class="card">
        <h3>Scan-to-Scan Comparison</h3>
        <div class="compare-bar">
          <span>Baseline:</span>
          <select id="selCompare">
            ${scans.map((s, i) => `<option value="${i}" ${i === state.compareIndex ? 'selected' : ''}>${s.meta.scan.scan_date_iso}</option>`).join('')}
          </select>
          <span>vs Active (<strong>${active.scan.scan_date_iso}</strong>)</span>
        </div>
        <table class="data-tbl">
          <thead><tr><th>Metric</th><th>${base.scan.scan_date_iso}</th><th>${active.scan.scan_date_iso}</th><th>Delta</th></tr></thead>
          <tbody>
            ${cmpRow('Total Mass', getTot(base), getTot(active), 2, ' ' + u, false)}
            ${cmpRow('Body % Fat', getPct(base), getPct(active), 2, '%', true)}
            ${cmpRow('Fat Mass', getFat(base), getFat(active), 2, ' ' + u, true)}
            ${cmpRow('Lean Mass', getLean(base), getLean(active), 2, ' ' + u, false)}
            ${cmpRow('VAT Area', getVat(base), getVat(active), 1, ' cm²', true)}
            ${cmpRow('SAT Area', getSat(base), getSat(active), 1, ' cm²', true)}
            ${cmpRow('Total BMD', getBmd(base), getBmd(active), 3, '', false)}
            ${cmpRow('ALMI', getAlmi(base), getAlmi(active), 2, '', false)}
          </tbody>
        </table>
      </div>

      ${makeTrendSvg('Total Body % Fat', getPct, '%', '#c46d15', 1)}
      ${makeTrendSvg(`Total Fat Mass (${u})`, getFat, ' ' + u, '#b8324c', 2)}
      ${makeTrendSvg(`Total Lean Mass (${u})`, getLean, ' ' + u, '#157355', 2)}
      ${makeTrendSvg('Visceral Fat Area (VAT)', getVat, ' cm²', '#8a346e', 1)}
      ${makeTrendSvg('Total Bone Density (BMD)', getBmd, '', '#6a3066', 3)}
      ${makeTrendSvg('Appendicular Lean Mass Index (ALMI)', getAlmi, '', '#3b738f', 2)}
    `;

    const selCmp = document.getElementById('selCompare');
    if (selCmp) {
      selCmp.addEventListener('change', () => {
        state.compareIndex = Number(selCmp.value);
        renderTrendsTab();
      });
    }
  }

  function renderQcTab() {
    const scan = activeScan();
    if (!scan) return;
    const M = scan.meta;
    const qc = M.dose_and_qc;
    const hide = state.privacyMode;

    const durStr =
      qc.scan_duration_sec !== null
        ? `${qc.scan_duration_sec.toFixed(2)} s (${Math.floor(qc.scan_duration_sec / 60)}m ${Math.round(qc.scan_duration_sec % 60)}s)`
        : '—';
    const driftColor =
      qc.spine_phantom_drift_pct !== null && Math.abs(qc.spine_phantom_drift_pct) <= 1.5
        ? 'var(--good)'
        : 'var(--warn)';

    el.tabQc.innerHTML = `
      <div class="card">
        <h3>Radiation Dose &amp; Exposure Audit <span class="badge-new">Raw Exposure Tags</span></h3>
        <div class="note" style="margin-bottom:8px;">
          Extracted from exposure records (<code>0x048c</code>&ndash;<code>0x0494</code>). Whole-body DXA uses an exceptionally low radiation dose (comparable to a few hours of natural background radiation).
        </div>
        <div class="kv-row"><span>X-Ray Tube Voltage (Peak / Dual)</span><span>${qc.tube_kvp !== null ? `${qc.tube_kvp.toFixed(0)} / 100 kVp` : '—'}</span></div>
        <div class="kv-row"><span>X-Ray Tube Current</span><span>${fmtNum(qc.tube_ma, 1, ' mA')}</span></div>
        <div class="kv-row"><span>Total Scan Duration</span><span>${durStr}</span></div>
        <div class="kv-row"><span>Total Exposure</span><span>${fmtNum(qc.exposure_mas, 2, ' mAs')}</span></div>
        <div class="kv-row"><span>Entrance Air Kerma / Dose</span><span>${qc.entrance_dose_ugy !== null ? `${qc.entrance_dose_ugy.toFixed(2)} µGy (${qc.entrance_dose_mgy} mGy)` : '—'}</span></div>
        <div class="kv-row"><span>Dose Area Product (DAP)</span><span>${fmtNum(qc.dap_mgy_cm2, 2, ' mGy·cm²')}</span></div>
      </div>

      <div class="card">
        <h3>Scanner Calibration &amp; QC Status <span class="badge-new">Tags 0x0145 / 0x046b</span></h3>
        <div class="kv-row"><span>Scanner Model / Serial</span><span>${escapeHtml(M.scan.model)} (${hide ? 'Redacted' : escapeHtml(M.scan.serial_number || '—')})</span></div>
        <div class="kv-row"><span>APEX / QDR Software</span><span>APEX ${escapeHtml(M.scan.apex_version || '—')} / SW ${escapeHtml(M.scan.software_version || '—')}</span></div>
        <div class="kv-row"><span>Hardware Revision / UDI</span><span>HW ${escapeHtml(M.scan.hardware_version || '—')} &bull; ${hide ? 'Redacted' : escapeHtml(M.scan.udi || '—')}</span></div>
        <div class="kv-row"><span>Last Spine Phantom QC</span><span style="color:var(--good);">${escapeHtml(qc.last_qc_date || '—')}</span></div>
        <div class="kv-row"><span>Spine Phantom Attenuation Drift</span><span style="color:${driftColor};">${qc.spine_phantom_drift_pct !== null ? fmtSigned(qc.spine_phantom_drift_pct, 2, '%') : '—'}</span></div>
        <div class="kv-row"><span>Calibration Profile</span><span>${escapeHtml(qc.calibration_profile || '—')}</span></div>
        <div class="kv-row"><span>Last Step Phantom</span><span>${escapeHtml(qc.last_stepphantom_date || '—')}</span></div>
        <div class="kv-row"><span>Last Air Scan</span><span>${escapeHtml(qc.last_airscan_date || '—')}</span></div>
        <div class="kv-row"><span>Last Service Calibration</span><span>${escapeHtml(qc.last_service_date || '—')}</span></div>
        <div class="kv-row"><span>Tissue k / d0</span><span>k = ${fmtNum(M.scan.k_factor, 4)}, d0 = ${fmtNum(M.scan.d0, 4)}</span></div>
        <div class="kv-row"><span>Calibration Factors (ACF / BCF)</span><span>${fmtNum(qc.acf, 6)} / ${fmtNum(qc.bcf, 6)}</span></div>
        <div class="kv-row"><span>Scan Field Geometry</span><span>${M.scan.physical_width_cm.toFixed(2)} &times; ${M.scan.physical_height_cm.toFixed(2)} cm</span></div>
        <div class="kv-row"><span>Linked Baseline Scan ID</span><span>${hide ? 'Redacted' : escapeHtml(M.scan.baseline_scan_id || 'None')}</span></div>
      </div>
    `;
  }

  // --- Mouse & Canvas Interactions ---
  function eventToNorm(e) {
    const rect = el.scanCanvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const dr = state.drawRect;
    return { nx: (cx - dr.x) / dr.w, ny: (cy - dr.y) / dr.h, cx, cy };
  }

  el.scanCanvas.addEventListener('mousemove', (e) => {
    const scan = activeScan();
    if (!scan) return;
    const { nx, ny, cx, cy } = eventToNorm(e);

    if (state.isDragging && state.toolMode === 'probe') {
      state.panX += cx - state.dragStart.cx;
      state.panY += cy - state.dragStart.cy;
      state.dragStart.cx = cx;
      state.dragStart.cy = cy;
      renderMain();
      return;
    }
    if (state.isDragging && state.toolMode === 'ruler' && state.rulerPts) {
      state.rulerPts[1] = { nx: Math.max(0, Math.min(1, nx)), ny: Math.max(0, Math.min(1, ny)) };
      renderMain();
      return;
    }

    if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
      const { w: W, h: H, m72, m74, m76 } = scan.maps;
      const physW = scan.meta.scan.physical_width_cm;
      const physH = scan.meta.scan.physical_height_cm;
      const x = Math.min(W - 1, Math.floor(nx * W));
      const y = Math.min(H - 1, Math.floor(ny * H));
      const idx = y * W + x;
      const v72 = m72[idx];
      const v74 = m74[idx];
      const v76 = m76[idx];

      let tissueType = 'Air';
      let compStr = '—';
      if (v74 > 0) {
        if (v72 < -15) { tissueType = 'Bone'; compStr = `Bone Index ${v72.toFixed(1)}`; }
        else if (v72 < 0) { tissueType = 'Bone Edge / Dense Lean'; compStr = `${v72.toFixed(1)}`; }
        else { tissueType = v72 > 35 ? 'Adipose (Fat-Rich)' : 'Lean / Soft Tissue'; compStr = `${v72.toFixed(1)}% Fat`; }
      }
      el.probeHud.innerHTML =
        `Pos: <span class="val">${(nx * physW).toFixed(1)}, ${(ny * physH).toFixed(1)} cm</span> &bull; <strong>${tissueType}</strong><br>` +
        `Comp (0x0172): <span class="val">${compStr}</span> &bull; Atten (0x0174): <span class="val">${v74.toFixed(3)}</span> &bull; BMD-Q (0x0176): <span class="val">${v76.toFixed(1)}</span>`;

      if (!state.sliceLocked) {
        state.sliceYNorm = ny;
        renderMain();
        renderSlice();
      }
    }
  });

  el.scanCanvas.addEventListener('mousedown', (e) => {
    const pt = eventToNorm(e);
    if (state.toolMode === 'ruler') {
      state.isDragging = true;
      const clamped = { nx: Math.max(0, Math.min(1, pt.nx)), ny: Math.max(0, Math.min(1, pt.ny)) };
      state.rulerPts = [clamped, clamped];
      renderMain();
    } else {
      state.isDragging = true;
      state.dragStart = { cx: pt.cx, cy: pt.cy, startX: pt.cx, startY: pt.cy };
    }
  });

  window.addEventListener('mouseup', (e) => {
    if (state.isDragging && state.toolMode === 'probe' && state.dragStart) {
      const rect = el.scanCanvas.getBoundingClientRect();
      const dist = Math.hypot((e.clientX - rect.left) - state.dragStart.startX, (e.clientY - rect.top) - state.dragStart.startY);
      if (dist < 4) {
        const pt = eventToNorm(e);
        if (pt.nx >= 0 && pt.nx <= 1 && pt.ny >= 0 && pt.ny <= 1) {
          state.sliceLocked = !state.sliceLocked;
          if (state.sliceLocked) state.sliceYNorm = pt.ny;
          renderMain();
          renderSlice();
        }
      }
    }
    state.isDragging = false;
  });

  el.scanCanvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const newZoom = Math.max(0.7, Math.min(8.0, state.zoom * factor));
    const rect = el.scanCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left - el.scanCanvas.width / 2;
    const my = e.clientY - rect.top - el.scanCanvas.height / 2;
    state.panX = mx - (mx - state.panX) * (newZoom / state.zoom);
    state.panY = my - (my - state.panY) * (newZoom / state.zoom);
    state.zoom = newZoom;
    renderMain();
  }, { passive: false });

  // --- Wire Controls ---
  document.querySelectorAll('.layer-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      setLayer(btn.dataset.layer);
    });
  });

  document.getElementById('rngContrast').addEventListener('input', (e) => {
    state.contrast = parseFloat(e.target.value);
    document.getElementById('lblContrast').textContent = state.contrast.toFixed(2) + '×';
    rebuildOffscreen(); renderMain();
  });
  document.getElementById('rngBright').addEventListener('input', (e) => {
    state.brightness = parseInt(e.target.value, 10);
    document.getElementById('lblBright').textContent = String(state.brightness);
    rebuildOffscreen(); renderMain();
  });
  document.getElementById('chkInvert').addEventListener('change', (e) => { state.invertGray = e.target.checked; rebuildOffscreen(); renderMain(); });
  document.getElementById('chkRoi').addEventListener('change', (e) => { state.showRoi = e.target.checked; renderMain(); });
  document.getElementById('chkVat').addEventListener('change', (e) => { state.showVat = e.target.checked; renderMain(); });
  document.getElementById('chkGrid').addEventListener('change', (e) => { state.showGrid = e.target.checked; renderMain(); });
  document.getElementById('chkSliceLine').addEventListener('change', (e) => { state.showSliceLine = e.target.checked; renderMain(); });

  document.getElementById('btnToolProbe').addEventListener('click', () => {
    state.toolMode = 'probe';
    document.getElementById('btnToolProbe').classList.add('active');
    document.getElementById('btnToolRuler').classList.remove('active');
  });
  document.getElementById('btnToolRuler').addEventListener('click', () => {
    state.toolMode = 'ruler';
    document.getElementById('btnToolRuler').classList.add('active');
    document.getElementById('btnToolProbe').classList.remove('active');
  });
  document.getElementById('btnZoomIn').addEventListener('click', () => { state.zoom = Math.min(8, state.zoom * 1.3); renderMain(); });
  document.getElementById('btnZoomOut').addEventListener('click', () => { state.zoom = Math.max(0.7, state.zoom / 1.3); renderMain(); });
  document.getElementById('btnReset').addEventListener('click', () => {
    state.zoom = 1; state.panX = 0; state.panY = 0;
    state.contrast = 1; state.brightness = 0; state.invertGray = false;
    state.rulerPts = null; state.sliceLocked = false;
    el.rulerHud.style.display = 'none';
    document.getElementById('rngContrast').value = '1';
    document.getElementById('rngBright').value = '0';
    document.getElementById('lblContrast').textContent = '1.00×';
    document.getElementById('lblBright').textContent = '0';
    document.getElementById('chkInvert').checked = false;
    rebuildOffscreen(); renderMain(); renderSlice();
  });

  document.getElementById('btnSavePng').addEventListener('click', () => {
    const scan = activeScan();
    if (!scan) return;
    const tag = state.privacyMode ? 'redacted' : scan.meta.scan.scan_date_iso;
    const a = document.createElement('a');
    a.download = `dexa_${state.currentLayer}_${tag}.png`;
    a.href = el.scanCanvas.toDataURL('image/png');
    a.click();
  });

  document.getElementById('btnExportJson').addEventListener('click', () => {
    const scan = activeScan();
    if (!scan) return;
    const payload = window.DexaParser.buildExportJSON(scan, state.privacyMode);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    const tag = state.privacyMode ? 'redacted' : scan.meta.scan.scan_date_iso;
    a.download = `dexa_metrics_${tag}.json`;
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });

  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  // Header Controls
  el.selScan.addEventListener('change', () => {
    state.activeIndex = Number(el.selScan.value);
    renderScanSwitcher();
    activateCurrentScan();
  });
  el.btnPrevScan.addEventListener('click', () => {
    if (state.activeIndex > 0) {
      state.activeIndex--;
      renderScanSwitcher();
      activateCurrentScan();
    }
  });
  el.btnNextScan.addEventListener('click', () => {
    if (state.activeIndex < state.scans.length - 1) {
      state.activeIndex++;
      renderScanSwitcher();
      activateCurrentScan();
    }
  });

  el.btnPrivacy.addEventListener('click', () => {
    state.privacyMode = !state.privacyMode;
    updatePrivacyButton();
    renderHeader();
    updateLegend();
    renderAllTabs();
  });

  el.btnUnload.addEventListener('click', unloadAll);

  // Diagnostics Modal
  el.btnDiagnostics.addEventListener('click', () => {
    const scan = activeScan();
    if (!scan) return;
    el.diagPre.textContent = JSON.stringify(scan.diagnostics, null, 2);
    el.diagModal.classList.add('open');
  });
  const closeDiag = () => el.diagModal.classList.remove('open');
  document.getElementById('btnCloseDiag').addEventListener('click', closeDiag);
  document.getElementById('btnCloseDiag2').addEventListener('click', closeDiag);
  el.diagModal.addEventListener('click', (e) => { if (e.target === el.diagModal) closeDiag(); });
  document.getElementById('btnCopyDiag').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(el.diagPre.textContent);
      showToast('Copied anonymized diagnostics JSON to clipboard.', 'good');
    } catch {
      showToast('Could not access clipboard — use Download JSON instead.', 'warn');
    }
  });
  document.getElementById('btnDownloadDiag').addEventListener('click', () => {
    const blob = new Blob([el.diagPre.textContent], { type: 'application/json' });
    const a = document.createElement('a');
    a.download = 'dexareader_anonymized_diagnostics.json';
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });

  // File / Folder Pickers & Demo Button
  el.btnAddFolder.addEventListener('click', () => el.inputFolder.click());
  el.btnLandingFolder.addEventListener('click', () => el.inputFolder.click());
  el.btnAddFiles.addEventListener('click', () => el.inputFiles.click());
  el.btnLandingFiles.addEventListener('click', () => el.inputFiles.click());
  el.btnLoadDemo.addEventListener('click', loadSyntheticDemo);

  const handleInputChange = async (input) => {
    const files = Array.from(input.files || []);
    if (!files.length) return;
    const entries = files.map((file) => ({ file, path: file.webkitRelativePath || file.name }));
    await ingestFileEntries(entries);
    input.value = '';
  };
  el.inputFiles.addEventListener('change', () => handleInputChange(el.inputFiles));
  el.inputFolder.addEventListener('change', () => handleInputChange(el.inputFolder));

  // Global & Landing Drag-and-Drop
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    if (state.scans.length) el.globalDropOverlay.classList.add('active');
    else el.landingDropzone.classList.add('drag-over');
  });
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      el.globalDropOverlay.classList.remove('active');
      el.landingDropzone.classList.remove('drag-over');
    }
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    el.globalDropOverlay.classList.remove('active');
    el.landingDropzone.classList.remove('drag-over');
    const entries = await extractDroppedEntries(e.dataTransfer);
    await ingestFileEntries(entries);
  });

  window.addEventListener('resize', () => {
    if (activeScan()) {
      renderMain();
      renderSlice();
    }
  });

  // Optional ?demo=1 query parameter to launch directly into the synthetic demo
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('demo') === '1') {
    loadSyntheticDemo(urlParams.get('quiet') === '1');
  }
})();
