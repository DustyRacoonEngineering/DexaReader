/**
 * DexaReader — 100% Synthetic Longitudinal Phantom Scan Generator
 * Generates 3 completely fictional whole-body DXA scans (2024, 2025, 2026)
 * mathematically from scratch so visitors can explore every viewer feature,
 * imaging layer, and multi-scan trend chart with zero real personal health data.
 */
(function (global) {
  'use strict';

  const LB_PER_KG = 2.20462262185;

  function sdCapsule(px, py, ax, ay, bx, by, r) {
    const pax = px - ax, pay = py - ay;
    const bax = bx - ax, bay = by - ay;
    const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay + 1e-9)));
    return Math.hypot(pax - bax * h, pay - bay * h) - r;
  }

  function sdEllipse(px, py, cx, cy, rx, ry) {
    return Math.hypot((px - cx) / rx, (py - cy) / ry) - 1.0;
  }

  function generateSyntheticScan(cfg) {
    const W = 350;
    const H = 334;
    const physW = 65.0;
    const physH = 195.0;
    const fatFactor = cfg.fatFactor; // e.g., 1.18 -> 1.00 -> 0.85

    const m72 = new Float32Array(W * H);
    const m74 = new Float32Array(W * H);
    const m76 = new Float32Array(W * H);

    for (let iy = 0; iy < H; iy++) {
      // Normalized physical coordinates: x in [-1, 1] (~65cm), y in [0, 3] (~195cm)
      const y = (iy / (H - 1)) * 3.0;
      for (let ix = 0; ix < W; ix++) {
        const x = (ix / (W - 1)) * 2.0 - 1.0;
        const ax = Math.abs(x);
        const idx = iy * W + ix;

        // Soft tissue silhouette (union of anatomical shapes)
        const waistW = 0.25 + 0.055 * fatFactor;
        const hipW = 0.29 + 0.04 * fatFactor;
        const thighR = 0.125 + 0.015 * fatFactor;
        const armR = 0.072 + 0.008 * fatFactor;

        const dHead = sdEllipse(x, y, 0, 0.28, 0.145, 0.165) * 0.15;
        const dNeck = sdCapsule(x, y, 0, 0.42, 0, 0.54, 0.085);
        const dChest = sdEllipse(x, y, 0, 0.78, 0.34, 0.26) * 0.28;
        const dAbdomen = sdEllipse(x, y, 0, 1.12, waistW, 0.27) * 0.25;
        const dPelvis = sdEllipse(x, y, 0, 1.38, hipW, 0.19) * 0.22;
        const dArmL = sdCapsule(x, y, -0.35, 0.62, -0.50, 1.48, armR);
        const dArmR = sdCapsule(x, y, 0.35, 0.62, 0.50, 1.48, armR);
        const dHandL = sdEllipse(x, y, -0.51, 1.56, 0.06, 0.09) * 0.07;
        const dHandR = sdEllipse(x, y, 0.51, 1.56, 0.06, 0.09) * 0.07;
        const dThighL = sdCapsule(x, y, -0.155, 1.45, -0.165, 2.15, thighR);
        const dThighR = sdCapsule(x, y, 0.155, 1.45, 0.165, 2.15, thighR);
        const dCalfL = sdCapsule(x, y, -0.165, 2.15, -0.155, 2.75, 0.092);
        const dCalfR = sdCapsule(x, y, 0.165, 2.15, 0.155, 2.75, 0.092);
        const dFootL = sdEllipse(x, y, -0.17, 2.83, 0.08, 0.07) * 0.07;
        const dFootR = sdEllipse(x, y, 0.17, 2.83, 0.08, 0.07) * 0.07;

        const dBody = Math.min(
          dHead, dNeck, dChest, dAbdomen, dPelvis,
          dArmL, dArmR, dHandL, dHandR,
          dThighL, dThighR, dCalfL, dCalfR, dFootL, dFootR
        );

        if (dBody > 0) {
          m72[idx] = 0;
          m74[idx] = 0;
          m76[idx] = 0;
          continue;
        }

        // Internal thickness proxy
        const depth = Math.min(1.0, -dBody / 0.14);

        // Lungs (lower soft-tissue attenuation inside upper chest)
        const dLungL = sdEllipse(x, y, -0.14, 0.77, 0.115, 0.165);
        const dLungR = sdEllipse(x, y, 0.14, 0.77, 0.115, 0.165);
        const inLung = dLungL < 0 || dLungR < 0;
        const lungDip = inLung ? Math.min(1, -Math.min(dLungL, dLungR) * 2.2) * 1.15 : 0;

        // Skeletal structures
        const dSkullRing = Math.abs(sdEllipse(x, y, 0, 0.27, 0.118, 0.135)) - 0.14;
        const inSkull = dSkullRing < 0;
        const dSpine = sdCapsule(x, y, 0, 0.45, 0, 1.33, 0.048);
        const dClavL = sdCapsule(x, y, -0.04, 0.56, -0.32, 0.58, 0.02);
        const dClavR = sdCapsule(x, y, 0.04, 0.56, 0.32, 0.58, 0.02);
        const dPelvisBone = Math.min(
          sdEllipse(x, y, -0.13, 1.36, 0.11, 0.085) * 0.09,
          sdEllipse(x, y, 0.13, 1.36, 0.11, 0.085) * 0.09,
          sdCapsule(x, y, -0.12, 1.42, 0.12, 1.42, 0.032)
        );
        const dHumL = sdCapsule(x, y, -0.34, 0.62, -0.42, 1.04, 0.024);
        const dHumR = sdCapsule(x, y, 0.34, 0.62, 0.42, 1.04, 0.024);
        const dForeL = sdCapsule(x, y, -0.42, 1.05, -0.49, 1.45, 0.019);
        const dForeR = sdCapsule(x, y, 0.42, 1.05, 0.49, 1.45, 0.019);
        const dFemL = sdCapsule(x, y, -0.155, 1.45, -0.165, 2.13, 0.033);
        const dFemR = sdCapsule(x, y, 0.155, 1.45, 0.165, 2.13, 0.033);
        const dTibL = sdCapsule(x, y, -0.165, 2.16, -0.155, 2.75, 0.026);
        const dTibR = sdCapsule(x, y, 0.165, 2.16, 0.155, 2.75, 0.026);

        // Ribs (periodic arcs across chest)
        let inRib = false;
        if (y > 0.61 && y < 1.02 && ax > 0.05 && ax < 0.27) {
          const ribWave = Math.sin((y - 0.61) * 82.0 - ax * 10.0);
          if (ribWave > 0.65) inRib = true;
        }

        const dBone = Math.min(
          dSpine, dClavL, dClavR, dPelvisBone,
          dHumL, dHumR, dForeL, dForeR,
          dFemL, dFemR, dTibL, dTibR
        );

        let boneStrength = 0;
        if (inSkull) boneStrength = Math.max(boneStrength, 0.92);
        if (dBone < 0) boneStrength = Math.max(boneStrength, Math.min(1.0, 0.55 + (-dBone / 0.035) * 0.45));
        if (inRib) boneStrength = Math.max(boneStrength, 0.38);

        // Vertebrae modulation along spine
        if (dSpine < 0) {
          boneStrength *= 0.84 + 0.16 * Math.cos(y * 78.0);
        }

        // Soft tissue attenuation (0x0174): ~1.8..4.3 inside body, lower in lungs
        const baseAtten = 1.65 + depth * 2.35 - lungDip;
        m74[idx] = Math.max(0.45, baseAtten + boneStrength * 0.55);

        // BMD Q-map (0x0176): ~10..175
        m76[idx] = Math.max(2, (baseAtten * 14.0) + boneStrength * 125.0);

        // Body composition map (0x0172): negative for bone, 0..85 for soft tissue %Fat
        if (boneStrength > 0.25) {
          m72[idx] = -(15.0 + boneStrength * 80.0);
        } else {
          // Outer rim has higher subcutaneous fat; abdomen/hips store more fat
          const rimFat = (1.0 - depth) * 32.0 * fatFactor;
          const abdZone = Math.exp(-Math.pow((y - 1.16) / 0.30, 2)) * 22.0 * fatFactor;
          const hipZone = Math.exp(-Math.pow((y - 1.46) / 0.24, 2)) * 14.0 * fatFactor;
          const basePct = 11.0 * fatFactor + rimFat + abdZone + hipZone;
          // Subtle deterministic texture
          const tex = Math.sin(ix * 0.43 + iy * 0.31) * 1.4;
          m72[idx] = Math.max(2.0, Math.min(82.0, basePct + tex));
        }
      }
    }

    // Synthetic classification mask (318 x 150)
    const maskW = 318, maskH = 150;
    const maskRaw = new Uint8Array(maskW * maskH);
    for (let my = 0; my < maskH; my++) {
      const sy = Math.min(H - 1, Math.floor((my / maskH) * H));
      for (let mx = 0; mx < maskW; mx++) {
        const sx = Math.min(W - 1, Math.floor((mx / maskW) * W));
        const i = sy * W + sx;
        if (m74[i] <= 0) maskRaw[my * maskW + mx] = 2; // Air
        else if (m72[i] < -15) maskRaw[my * maskW + mx] = 1; // Bone
        else if (m74[i] < 2.2) maskRaw[my * maskW + mx] = 3; // Pure soft tissue baseline
        else maskRaw[my * maskW + mx] = 0; // Near-bone soft tissue
      }
    }

    // Synthetic stitched raw 140/100 kVp detector views (derived from m76 & m74)
    const r04W = 350, r04H = 225;
    const r04Hi = new Uint8Array(r04W * r04H);
    const r04Lo = new Uint8Array(r04W * r04H);
    for (let ry = 0; ry < r04H; ry++) {
      const sy = Math.min(H - 1, Math.floor((ry / r04H) * H));
      for (let rx = 0; rx < r04W; rx++) {
        const i = sy * W + rx;
        const q = m76[i];
        const t = m74[i];
        r04Hi[ry * r04W + rx] = Math.max(0, Math.min(255, Math.round(q * 1.28 + t * 8)));
        r04Lo[ry * r04W + rx] = Math.max(0, Math.min(255, Math.round(q * 1.05 + t * 18)));
      }
    }

    const totalG = cfg.weightKg * 1000.0;
    const fatG = totalG * (cfg.pctFat / 100.0);
    const bmcG = cfg.bmcG;
    const leanG = totalG - fatG - bmcG;
    const hM = cfg.heightCm / 100.0;

    // Region splits (consistent sums)
    const headTot = 5150, headFat = 1120, headBmc = 560;
    const lArmFat = fatG * 0.058, rArmFat = fatG * 0.059;
    const lArmLean = leanG * 0.068, rArmLean = leanG * 0.070;
    const lArmBmc = bmcG * 0.064, rArmBmc = bmcG * 0.065;
    const lLegFat = fatG * 0.165, rLegFat = fatG * 0.166;
    const lLegLean = leanG * 0.168, rLegLean = leanG * 0.173;
    const lLegBmc = bmcG * 0.188, rLegBmc = bmcG * 0.191;

    const trunkFat = fatG - headFat - lArmFat - rArmFat - lLegFat - rLegFat;
    const trunkLean = leanG - (headTot - headFat - headBmc) - lArmLean - rArmLean - lLegLean - rLegLean;
    const trunkBmc = bmcG - headBmc - lArmBmc - rArmBmc - lLegBmc - rLegBmc;

    const mkBca = (f, l, b) => ({
      fat_g: f,
      lean_g: l,
      bmc_g: b,
      lean_plus_bmc_g: l + b,
      total_g: f + l + b,
      pct_fat: (100.0 * f) / (f + l + b),
    });

    const bcaRegions = {
      Head: mkBca(headFat, headTot - headFat - headBmc, headBmc),
      'L Arm': mkBca(lArmFat, lArmLean, lArmBmc),
      'R Arm': mkBca(rArmFat, rArmLean, rArmBmc),
      Trunk: mkBca(trunkFat, trunkLean, trunkBmc),
      'L Leg': mkBca(lLegFat, lLegLean, lLegBmc),
      'R Leg': mkBca(rLegFat, rLegLean, rLegBmc),
      Subtotal: mkBca(fatG - headFat, leanG - (headTot - headFat - headBmc), bmcG - headBmc),
      Total: mkBca(fatG, leanG, bmcG),
    };

    const totalArea = bmcG / cfg.totalBmd;
    const bmdRegions = {
      Head: { area_cm2: 245.2, bmc_g: headBmc, bmd_g_cm2: headBmc / 245.2 },
      'L Arm': { area_cm2: 221.4, bmc_g: lArmBmc, bmd_g_cm2: lArmBmc / 221.4 },
      'R Arm': { area_cm2: 223.8, bmc_g: rArmBmc, bmd_g_cm2: rArmBmc / 223.8 },
      'L Ribs': { area_cm2: 148.0, bmc_g: trunkBmc * 0.14, bmd_g_cm2: (trunkBmc * 0.14) / 148.0 },
      'R Ribs': { area_cm2: 149.5, bmc_g: trunkBmc * 0.145, bmd_g_cm2: (trunkBmc * 0.145) / 149.5 },
      'T Spine': { area_cm2: 142.0, bmc_g: trunkBmc * 0.19, bmd_g_cm2: (trunkBmc * 0.19) / 142.0 },
      'L Spine': { area_cm2: 68.5, bmc_g: trunkBmc * 0.115, bmd_g_cm2: (trunkBmc * 0.115) / 68.5 },
      Pelvis: { area_cm2: 268.0, bmc_g: trunkBmc * 0.41, bmd_g_cm2: (trunkBmc * 0.41) / 268.0 },
      'L Leg': { area_cm2: 412.0, bmc_g: lLegBmc, bmd_g_cm2: lLegBmc / 412.0 },
      'R Leg': { area_cm2: 415.5, bmc_g: rLegBmc, bmd_g_cm2: rLegBmc / 415.5 },
      Subtotal: { area_cm2: totalArea - 245.2, bmc_g: bmcG - headBmc, bmd_g_cm2: (bmcG - headBmc) / (totalArea - 245.2) },
      Total: { area_cm2: totalArea, bmc_g: bmcG, bmd_g_cm2: cfg.totalBmd },
    };

    const vatArea = cfg.vatArea;
    const satArea = cfg.satArea;
    const tatArea = vatArea + satArea;
    const vatMass = vatArea * 4.82;
    const satMass = satArea * 4.82;
    const tatMass = vatMass + satMass;

    const appenLeanKg = (lArmLean + rArmLean + lLegLean + rLegLean) / 1000.0;
    const appenLbKg = (lArmLean + rArmLean + lLegLean + rLegLean + lArmBmc + rArmBmc + lLegBmc + rLegBmc) / 1000.0;

    // 14 ROI vertices in 318 x 150 coordinate space aligned with our synthetic phantom
    const roiPts = [
      [111, 24], [142, 24], [176, 24], [207, 24],
      [142, 46], [176, 46],
      [113, 64], [142, 64], [176, 64], [205, 64],
      [159, 77], [78, 86], [159, 146], [240, 86],
    ];

    const symCalc = (lk, rk) => {
      const L = bcaRegions[lk], R = bcaRegions[rk];
      const bL = bmdRegions[lk], bR = bmdRegions[rk];
      return {
        left_lean_g: L.lean_g, right_lean_g: R.lean_g,
        lean_diff_r_minus_l_g: R.lean_g - L.lean_g,
        lean_diff_pct: (100.0 * (R.lean_g - L.lean_g)) / ((R.lean_g + L.lean_g) / 2.0),
        left_fat_g: L.fat_g, right_fat_g: R.fat_g,
        fat_diff_r_minus_l_g: R.fat_g - L.fat_g,
        left_pct_fat: L.pct_fat, right_pct_fat: R.pct_fat,
        left_bmd: bL.bmd_g_cm2, right_bmd: bR.bmd_g_cm2,
        bmd_diff_pct: (100.0 * (bR.bmd_g_cm2 - bL.bmd_g_cm2)) / ((bR.bmd_g_cm2 + bL.bmd_g_cm2) / 2.0),
      };
    };

    const meta = {
      source: {
        is_demo: true,
        p_filename: `SYNTHETIC_${cfg.dateIso}.p04`,
        r_filename: `SYNTHETIC_${cfg.dateIso}.r04`,
        has_raw_r0x: true,
        warnings: [],
      },
      patient: {
        first_name: 'Alex',
        last_name: 'Sample (Synthetic Demo)',
        dob: '1988-04-12',
        age_exact: cfg.ageExact,
        sex: 'Unspecified',
        ethnicity: 'Reference Phantom',
        height_cm: cfg.heightCm,
        height_in: Number((cfg.heightCm / 2.54).toFixed(2)),
        entered_weight_kg: cfg.enteredWeightKg,
        entered_weight_lb: Number((cfg.enteredWeightKg * LB_PER_KG).toFixed(2)),
        dxa_measured_weight_kg: Number(cfg.weightKg.toFixed(3)),
        dxa_measured_weight_lb: Number((cfg.weightKg * LB_PER_KG).toFixed(2)),
        referring_physician: 'Dr. Synthetic Demo',
        patient_key: 'DEMO-PHANTOM-001',
      },
      scan: {
        uid: `DEMO_${cfg.dateIso}`,
        scan_id_internal: `DEMO-${cfg.dateIso}`,
        baseline_scan_id: cfg.baselineId || '',
        scan_datetime: `${cfg.dateIso} 10:15:00`,
        scan_date_iso: cfg.dateIso,
        scan_timestamp_ms: new Date(`${cfg.dateIso}T10:15:00`).getTime(),
        analysis_datetime: `${cfg.dateIso} 10:21:00`,
        operator: 'DEMO',
        facility: 'DexaReader Synthetic Phantom Lab',
        model: 'Hologic Horizon (Synthetic Demo)',
        serial_number: 'DEMO-00000',
        hardware_version: '27',
        software_version: '13.6.1',
        apex_version: '5.6.1',
        udi: 'DEMO-PHANTOM',
        protocol: 'WB_SYNTHETIC.PRO',
        k_factor: 1.158,
        d0: 4.18,
        physical_width_cm: physW,
        physical_height_cm: physH,
        pixel_step_x_mm: 1.024,
        line_step_y_mm: 13.0,
        high_res_grid: [W, H],
        analysis_grid: [maskW, maskH],
        r04_stitched_grid: [r04W, r04H],
      },
      dose_and_qc: {
        tube_kvp: 140,
        tube_ma: 2.5,
        scan_duration_sec: 214.0,
        exposure_mas: 321.0,
        entrance_dose_mgy: 0.0016,
        entrance_dose_ugy: 1.6,
        dap_mgy_cm2: 20.4,
        last_qc_date: `${cfg.dateIso} 08:30:00`,
        last_stepphantom_date: cfg.dateIso,
        last_airscan_date: cfg.dateIso,
        last_service_date: '2024-01-10',
        last_flattening_date: '2024-01-10',
        spine_phantom_drift_pct: 0.28,
        calibration_profile: 'DEMO_PHANTOM',
        acf: 1.0125,
        bcf: 1.0084,
      },
      bmd_regions: bmdRegions,
      body_composition: bcaRegions,
      abdominal_subregions: {
        'Android + Gynoid Combined': { fat_g: fatG * 0.29, lean_plus_bmc_g: (leanG + bmcG) * 0.24, total_g: fatG * 0.29 + (leanG + bmcG) * 0.24, pct_fat: cfg.pctFat + 4.1 },
        'Android (A)': { fat_g: fatG * 0.11, lean_plus_bmc_g: (leanG + bmcG) * 0.08, total_g: fatG * 0.11 + (leanG + bmcG) * 0.08, pct_fat: cfg.pctFat + 5.6 },
        'Gynoid (G)': { fat_g: fatG * 0.18, lean_plus_bmc_g: (leanG + bmcG) * 0.16, total_g: fatG * 0.18 + (leanG + bmcG) * 0.16, pct_fat: cfg.pctFat + 2.5 },
        'L4-L5 Slice: Outer Skin (Total Abdomen)': { fat_g: tatMass * 0.62, lean_plus_bmc_g: 2350, total_g: tatMass * 0.62 + 2350, pct_fat: (100 * tatMass * 0.62) / (tatMass * 0.62 + 2350) },
        'L4-L5 Slice: Outer Abdominal Muscle Wall': { fat_g: tatMass * 0.54, lean_plus_bmc_g: 2210, total_g: tatMass * 0.54 + 2210, pct_fat: (100 * tatMass * 0.54) / (tatMass * 0.54 + 2210) },
        'L4-L5 Slice: Inner Abdominal Cavity': { fat_g: tatMass * 0.47, lean_plus_bmc_g: 2010, total_g: tatMass * 0.47 + 2010, pct_fat: (100 * tatMass * 0.47) / (tatMass * 0.47 + 2010) },
      },
      abdominal_adipose: {
        slice_thickness_cm: 5.2,
        vat_area_cm2: vatArea,
        vat_mass_g: vatMass,
        vat_volume_cm3: vatArea * 5.2,
        tat_area_cm2: tatArea,
        tat_mass_g: tatMass,
        tat_volume_cm3: tatArea * 5.2,
        sat_area_cm2: satArea,
        sat_mass_g: satMass,
        sat_volume_cm3: satArea * 5.2,
        vat_to_sat_ratio: vatArea / satArea,
        vat_pct_of_tat: (100.0 * vatArea) / tatArea,
        sat_pct_of_tat: (100.0 * satArea) / tatArea,
        stored_metric_9: 94.0 + 10.0 * fatFactor,
        stored_metric_10: 95.2 + 10.0 * fatFactor,
      },
      indices: {
        total_pct_fat: cfg.pctFat,
        bmi_entered_weight: cfg.enteredWeightKg / (hM * hM),
        bmi_dxa_measured_weight: cfg.weightKg / (hM * hM),
        android_gynoid_ratio: Number((1.05 + 0.12 * fatFactor).toFixed(2)),
        android_pct_fat: cfg.pctFat + 5.6,
        gynoid_pct_fat: cfg.pctFat + 2.5,
        pct_fat_trunk_to_legs: Number((1.08 + 0.08 * fatFactor).toFixed(2)),
        trunk_to_limb_fat_mass_ratio: Number((1.12 + 0.09 * fatFactor).toFixed(2)),
        fat_mass_index_kg_m2: (fatG / 1000.0) / (hM * hM),
        total_fat_mass_g: fatG,
        lean_plus_bmc_index_kg_m2: ((leanG + bmcG) / 1000.0) / (hM * hM),
        appen_lean_plus_bmc_index_kg_m2: appenLbKg / (hM * hM),
        total_lean_plus_bmc_g: leanG + bmcG,
        lean_mass_index_kg_m2: (leanG / 1000.0) / (hM * hM),
        appen_lean_mass_index_kg_m2: appenLeanKg / (hM * hM),
        total_lean_mass_g: leanG,
      },
      symmetry: {
        arms: symCalc('L Arm', 'R Arm'),
        legs: symCalc('L Leg', 'R Leg'),
        ribs: {
          left_area_cm2: bmdRegions['L Ribs'].area_cm2,
          right_area_cm2: bmdRegions['R Ribs'].area_cm2,
          left_bmc_g: bmdRegions['L Ribs'].bmc_g,
          right_bmc_g: bmdRegions['R Ribs'].bmc_g,
          left_bmd: bmdRegions['L Ribs'].bmd_g_cm2,
          right_bmd: bmdRegions['R Ribs'].bmd_g_cm2,
          bmd_diff_pct: (100.0 * (bmdRegions['R Ribs'].bmd_g_cm2 - bmdRegions['L Ribs'].bmd_g_cm2)) /
            ((bmdRegions['R Ribs'].bmd_g_cm2 + bmdRegions['L Ribs'].bmd_g_cm2) / 2.0),
        },
      },
      roi_vertices: roiPts,
    };

    return {
      meta,
      maps: {
        w: W, h: H, m72, m74, m76,
        lo76: 0, hi76: 165,
        maskW, maskH, maskRaw,
        r04W, r04H, r04Hi, r04Lo,
      },
      diagnostics: {
        dexareader_schema: '1.0',
        note: 'Synthetic demo phantom — no real scanner file loaded.',
        scanner_model: meta.scan.model,
        high_res_grid: [W, H],
        analysis_grid: [maskW, maskH],
        r04_stitched_grid: [r04W, r04H],
      },
    };
  }

  function createDemoSeries() {
    return [
      generateSyntheticScan({
        dateIso: '2024-06-15',
        ageExact: 36.18,
        heightCm: 178.0,
        weightKg: 91.2,
        enteredWeightKg: 91.5,
        pctFat: 27.4,
        bmcG: 2980,
        totalBmd: 1.242,
        vatArea: 148.0,
        satArea: 286.0,
        fatFactor: 1.18,
        baselineId: '',
      }),
      generateSyntheticScan({
        dateIso: '2025-06-18',
        ageExact: 37.19,
        heightCm: 178.0,
        weightKg: 85.4,
        enteredWeightKg: 88.0,
        pctFat: 23.1,
        bmcG: 2975,
        totalBmd: 1.246,
        vatArea: 112.5,
        satArea: 234.0,
        fatFactor: 0.98,
        baselineId: 'DEMO-2024-06-15',
      }),
      generateSyntheticScan({
        dateIso: '2026-06-20',
        ageExact: 38.20,
        heightCm: 178.0,
        weightKg: 84.1,
        enteredWeightKg: 84.5,
        pctFat: 19.6,
        bmcG: 2992,
        totalBmd: 1.254,
        vatArea: 86.4,
        satArea: 195.2,
        fatFactor: 0.82,
        baselineId: 'DEMO-2025-06-18',
      }),
    ];
  }

  global.DexaDemo = { createDemoSeries };
})(window);
