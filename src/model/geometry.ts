import type { AmmoDesign, PropulsionStage, WarheadLayer } from './types';

export interface ProfilePoint {
  z: number; // mm, +z toward tip, -z toward breech
  r: number; // mm, >= 0
}

export type DiagnosticSeverity = 'error' | 'warning';

export interface DiagnosticMessage {
  severity: DiagnosticSeverity;
  code: string;
  params?: Record<string, string | number>;
}

export interface ComputedPropulsionStage {
  index: number;
  stage: PropulsionStage;
  zFront: number; // toward warhead (+z)
  zRear: number; // toward breech (-z)
  radius: number;
  renderMode: 'rocket' | 'bag_charge' | 'cased';
  /** Only populated when renderMode === 'cased' */
  casedProfile?: ProfilePoint[];
  shoulderAngleDeg?: number;
  neckLength?: number;
  shoulderLength?: number;
}

export interface ComputedGeometry {
  warheadProfiles: {
    shell: ProfilePoint[];
    core: ProfilePoint[];
    filling: ProfilePoint[];
    outerContour: ProfilePoint[];
  };
  propulsionStages: ComputedPropulsionStage[];
  bounds: {
    zMin: number; // rearmost point (breech)
    zMax: number; // frontmost point (tip)
    rMax: number; // max radius across entire round
  };
  summary: {
    totalLength: number;
    warheadLength: number;
    propulsionLength: number;
    warheadMaxDiameter: number;
    propulsionMaxDiameter: number;
    warheadRefDiameter: number;
  };
  diagnostics: DiagnosticMessage[];
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function safeNonNeg(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

/**
 * Maps UI shape s in [0, 1] to power exponent p in [1, 50].
 * s = 0 -> p = 1 (straight cone)
 * s = 0.45 -> p ~ 1.79 (ogive)
 * s = 1 -> p = 50 (near-flat blunt)
 * Always safe against division by zero.
 */
export function headShapeToPower(shape: number): number {
  const s = clamp(shape, 0, 1);
  return 1 / (1 - 0.98 * s);
}

export function layerEndZ(layer: WarheadLayer): number {
  return (
    (Number.isFinite(layer.start) ? layer.start : 0) +
    safeNonNeg(layer.tail.length) +
    safeNonNeg(layer.body.length) +
    safeNonNeg(layer.head.length)
  );
}

export function layerRadiusAt(layer: WarheadLayer, z: number): number {
  if (!layer.enabled) return 0;
  const R = safeNonNeg(layer.body.diameter) / 2;
  if (R <= 0) return 0;

  const z0 = Number.isFinite(layer.start) ? layer.start : 0;
  const tailL = safeNonNeg(layer.tail.length);
  const bodyL = safeNonNeg(layer.body.length);
  const headL = safeNonNeg(layer.head.length);

  const z1 = z0 + tailL;
  const z2 = z1 + bodyL;
  const z3 = z2 + headL;

  if (z < z0 || z > z3) return 0;

  if (tailL > 0 && z < z1) {
    const k = clamp(layer.tail.shape, 0.6, 1.0);
    const t = clamp((z - z0) / tailL, 0, 1);
    return R * (k + (1 - k) * t);
  }

  if (z <= z2) {
    return R;
  }

  if (headL > 0 && z <= z3) {
    const p = headShapeToPower(layer.head.shape);
    const u = clamp((z - z2) / headL, 0, 1);
    return R * (1 - Math.pow(u, p));
  }

  return 0;
}

export function sampleLayerProfile(layer: WarheadLayer, headSteps = 40): ProfilePoint[] {
  if (!layer.enabled) return [];
  const R = safeNonNeg(layer.body.diameter) / 2;
  const z0 = Number.isFinite(layer.start) ? layer.start : 0;
  const tailL = safeNonNeg(layer.tail.length);
  const bodyL = safeNonNeg(layer.body.length);
  const headL = safeNonNeg(layer.head.length);

  if (R <= 0 || tailL + bodyL + headL <= 0) return [];

  const points: ProfilePoint[] = [];
  const z1 = z0 + tailL;
  const z2 = z1 + bodyL;
  const z3 = z2 + headL;

  // Rear face on centerline
  points.push({ z: z0, r: 0 });

  if (tailL > 0) {
    const k = clamp(layer.tail.shape, 0.6, 1.0);
    points.push({ z: z0, r: R * k });
    points.push({ z: z1, r: R });
  } else {
    points.push({ z: z0, r: R });
  }

  if (bodyL > 0) {
    points.push({ z: z2, r: R });
  }

  if (headL > 0) {
    const p = headShapeToPower(layer.head.shape);
    for (let i = 1; i <= headSteps; i++) {
      const u = i / headSteps;
      const z = z2 + u * headL;
      const r = i === headSteps ? 0 : R * (1 - Math.pow(u, p));
      points.push({ z, r });
    }
  } else {
    // Flat front face
    points.push({ z: z3, r: 0 });
  }

  return points;
}

function sampleOuterContour(
  layers: WarheadLayer[],
  zMin: number,
  zMax: number,
  samples = 160,
): ProfilePoint[] {
  if (zMax <= zMin) return [];
  const enabled = layers.filter((l) => l.enabled && safeNonNeg(l.body.diameter) > 0);
  if (enabled.length === 0) return [];

  // Collect critical z values so sharp corners are preserved
  const zSet = new Set<number>();
  for (let i = 0; i <= samples; i++) {
    zSet.add(zMin + ((zMax - zMin) * i) / samples);
  }
  const eps = 1e-4;
  for (const l of enabled) {
    const z0 = Number.isFinite(l.start) ? l.start : 0;
    const z1 = z0 + safeNonNeg(l.tail.length);
    const z2 = z1 + safeNonNeg(l.body.length);
    const z3 = z2 + safeNonNeg(l.head.length);
    for (const z of [z0 - eps, z0, z0 + eps, z1, z2, z3 - eps, z3, z3 + eps]) {
      if (z >= zMin && z <= zMax) zSet.add(z);
    }
  }

  const zs = Array.from(zSet).sort((a, b) => a - b);
  return zs.map((z) => {
    let r = 0;
    for (const l of enabled) {
      r = Math.max(r, layerRadiusAt(l, z));
    }
    return { z, r };
  });
}

export function computeGeometry(design: AmmoDesign): ComputedGeometry {
  const diagnostics: DiagnosticMessage[] = [];
  const { shell, core, filling } = design.warhead;
  const allLayers = [shell, core, filling];

  const shellProfile = sampleLayerProfile(shell);
  const coreProfile = sampleLayerProfile(core);
  const fillingProfile = sampleLayerProfile(filling);

  const enabledLayers = allLayers.filter((l) => l.enabled && safeNonNeg(l.body.diameter) > 0);
  if (enabledLayers.length === 0) {
    diagnostics.push({ severity: 'warning', code: 'warn_no_warhead_layer' });
  }

  let warheadMinZ = 0;
  let warheadMaxZ = 0;
  let warheadMaxDiameter = 0;

  if (enabledLayers.length > 0) {
    warheadMinZ = Math.min(...enabledLayers.map((l) => (Number.isFinite(l.start) ? l.start : 0)));
    warheadMaxZ = Math.max(...enabledLayers.map((l) => layerEndZ(l)));
    warheadMaxDiameter = Math.max(...enabledLayers.map((l) => safeNonNeg(l.body.diameter)));
  }

  const warheadRefDiameter =
    shell.enabled && safeNonNeg(shell.body.diameter) > 0
      ? safeNonNeg(shell.body.diameter)
      : warheadMaxDiameter;

  // Warhead layer overlap diagnostics (non-blocking)
  if (shell.enabled && safeNonNeg(shell.body.diameter) > 0) {
    const sStart = Number.isFinite(shell.start) ? shell.start : 0;
    const sEnd = layerEndZ(shell);
    for (const [name, layer] of [
      ['Core', core],
      ['Filling', filling],
    ] as const) {
      if (!layer.enabled || safeNonNeg(layer.body.diameter) <= 0) continue;
      const lStart = Number.isFinite(layer.start) ? layer.start : 0;
      const lEnd = layerEndZ(layer);
      if (lEnd <= sStart || lStart >= sEnd) {
        diagnostics.push({
          severity: 'warning',
          code: 'warn_floating_layer',
          params: { layer: name },
        });
      }
    }
  }

  const outerContour = sampleOuterContour(allLayers, warheadMinZ, warheadMaxZ);

  // Propulsion validation
  const stages = design.propulsion;
  let rocketCount = 0;
  let propellantCount = 0;
  let seenPropellant = false;
  let orderViolated = false;

  for (const st of stages) {
    if (st.type === 'rocket') {
      rocketCount++;
      if (seenPropellant) orderViolated = true;
    } else {
      propellantCount++;
      seenPropellant = true;
    }
  }

  if (propellantCount < 1) {
    diagnostics.push({ severity: 'error', code: 'err_need_propellant' });
  }
  if (rocketCount > 2) {
    diagnostics.push({ severity: 'error', code: 'err_max_rockets' });
  }
  if (orderViolated) {
    diagnostics.push({ severity: 'error', code: 'err_rocket_order' });
  }

  const seatingDepth = safeNonNeg(design.seatingDepth);
  if (design.seatingDepth < 0) {
    diagnostics.push({ severity: 'warning', code: 'warn_negative_seating' });
  }

  const computedStages: ComputedPropulsionStage[] = [];
  let cursorZ = seatingDepth;
  let propulsionMaxDiameter = 0;
  let totalPropulsionLength = 0;

  for (let i = 0; i < stages.length; i++) {
    const st = stages[i];
    const D = safeNonNeg(st.diameter);
    const L = safeNonNeg(st.length);
    if (D <= 0 || L <= 0) {
      diagnostics.push({
        severity: 'error',
        code: 'err_invalid_stage_dim',
        params: { index: i + 1 },
      });
    }

    if (i === 0 && seatingDepth > L * 0.5 && L > 0) {
      diagnostics.push({ severity: 'warning', code: 'warn_deep_seating' });
    }

    const zFront = cursorZ;
    const zRear = zFront - L;
    cursorZ = zRear;

    propulsionMaxDiameter = Math.max(propulsionMaxDiameter, D);
    totalPropulsionLength += L;

    const R = D / 2;

    if (st.type === 'rocket') {
      computedStages.push({
        index: i,
        stage: st,
        zFront,
        zRear,
        radius: R,
        renderMode: 'rocket',
      });
    } else if (propellantCount >= 2) {
      // Separate-loading bag charges: rounded rectangles, no metallic shoulder
      computedStages.push({
        index: i,
        stage: st,
        zFront,
        zRear,
        radius: R,
        renderMode: 'bag_charge',
      });
    } else {
      // Single propellant stage (cased): compute neck & shoulder toward front neighbor
      const prevStage = i > 0 ? stages[i - 1] : null;
      const targetD = prevStage ? safeNonNeg(prevStage.diameter) : warheadRefDiameter;
      const targetR = targetD / 2;

      const casedProfile: ProfilePoint[] = [];
      let shoulderAngleDeg = 0;
      let neckLength = 0;
      let shoulderLength = 0;

      if (D > targetD && targetD > 0 && L > 0) {
        const deltaR = (D - targetD) / 2;
        const maxTransitionL = L * 0.3;
        const rawNeckL = prevStage
          ? Math.min(targetD * 0.1, L * 0.12)
          : Math.max(seatingDepth, targetD * 0.14);
        neckLength = clamp(rawNeckL, 0, L * 0.15);

        const maxShoulderL = Math.max(0, maxTransitionL - neckLength);

        // Adaptive preferred angle 15° ~ 45° based on diameter ratio
        const ratio = clamp(((D - targetD) / D) * 2.5, 0, 1);
        const prefDeg = 15 + 30 * ratio;
        const prefShoulderL = deltaR / Math.tan((prefDeg * Math.PI) / 180);
        const minShoulderLAt60 = deltaR / Math.tan((60 * Math.PI) / 180);

        if (prefShoulderL <= maxShoulderL) {
          shoulderLength = prefShoulderL;
          shoulderAngleDeg = prefDeg;
        } else if (minShoulderLAt60 <= maxShoulderL) {
          shoulderLength = maxShoulderL;
          shoulderAngleDeg = (Math.atan(deltaR / shoulderLength) * 180) / Math.PI;
        } else {
          // Cannot satisfy <= 30% transition length AND <= 60° angle
          shoulderLength = maxShoulderL;
          shoulderAngleDeg =
            shoulderLength > 1e-6 ? (Math.atan(deltaR / shoulderLength) * 180) / Math.PI : 90;
          diagnostics.push({
            severity: 'error',
            code: 'err_shoulder_impossible',
            params: {
              angle: Math.round(shoulderAngleDeg),
            },
          });
        }

        const zNeckEnd = zFront - neckLength;
        const zShoulderEnd = zNeckEnd - shoulderLength;

        casedProfile.push({ z: zRear, r: 0 });
        casedProfile.push({ z: zRear, r: R });
        casedProfile.push({ z: zShoulderEnd, r: R });
        casedProfile.push({ z: zNeckEnd, r: targetR });
        casedProfile.push({ z: zFront, r: targetR });
        casedProfile.push({ z: zFront, r: 0 });
      } else {
        if (D < targetD && D > 0 && targetD > 0) {
          diagnostics.push({
            severity: 'warning',
            code: 'warn_case_narrower',
            params: { caseD: D, targetD },
          });
        }
        // Straight cylinder fail-safe
        casedProfile.push({ z: zRear, r: 0 });
        casedProfile.push({ z: zRear, r: R });
        casedProfile.push({ z: zFront, r: R });
        casedProfile.push({ z: zFront, r: 0 });
      }

      computedStages.push({
        index: i,
        stage: st,
        zFront,
        zRear,
        radius: R,
        renderMode: 'cased',
        casedProfile,
        shoulderAngleDeg,
        neckLength,
        shoulderLength,
      });
    }
  }

  const zMin = Math.min(warheadMinZ, ...computedStages.map((s) => s.zRear), 0);
  const zMax = Math.max(warheadMaxZ, ...computedStages.map((s) => s.zFront), 10);
  const rMax = Math.max(warheadMaxDiameter / 2, propulsionMaxDiameter / 2, 10);

  return {
    warheadProfiles: {
      shell: shellProfile,
      core: coreProfile,
      filling: fillingProfile,
      outerContour,
    },
    propulsionStages: computedStages,
    bounds: { zMin, zMax, rMax },
    summary: {
      totalLength: Math.max(0, zMax - zMin),
      warheadLength: Math.max(0, warheadMaxZ - warheadMinZ),
      propulsionLength: totalPropulsionLength,
      warheadMaxDiameter,
      propulsionMaxDiameter,
      warheadRefDiameter,
    },
    diagnostics,
  };
}
