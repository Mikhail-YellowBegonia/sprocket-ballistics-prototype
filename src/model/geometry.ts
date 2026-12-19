import { VOID_MATERIAL_ID } from './materials';
import type {
  AmmoDesign,
  PropulsionStage,
  ShapedChargeLayer,
  SolidWarheadLayer,
  WarheadLayer,
} from './types';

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

export interface ComputedSolidLayer {
  kind: 'solid';
  layerIndex: number;
  layer: SolidWarheadLayer;
  profile: ProfilePoint[];
  isVoid: boolean;
}

export interface ComputedShapedChargeLayer {
  kind: 'shaped_charge';
  layerIndex: number;
  layer: ShapedChargeLayer;
  /** Explosive charge body (Tail + Body, flat front at zMouth) */
  chargeProfile: ProfilePoint[];
  /** Upper half of liner outer surface (zApex -> zMouth) */
  linerOuterCurve: ProfilePoint[];
  /** Upper half of liner inner surface (inner apex -> inner mouth), empty if solid plug */
  linerInnerCurve: ProfilePoint[];
  /** Closed upper-half profile of hollow interior cone for Void fill */
  linerVoidProfile: ProfilePoint[];
  zApex: number;
  zMouth: number;
  clampedDepth: number;
  clampedThickness: number;
}

export type ComputedWarheadLayer = ComputedSolidLayer | ComputedShapedChargeLayer;

export interface ComputedPropulsionStage {
  index: number;
  stage: PropulsionStage;
  zFront: number; // toward warhead (+z)
  zRear: number; // toward breech (-z)
  radius: number;
  renderMode: 'rocket' | 'bag_charge' | 'cased';
  casedProfile?: ProfilePoint[];
  shoulderAngleDeg?: number;
  neckLength?: number;
  shoulderLength?: number;
}

export interface ComputedGeometry {
  warheadLayers: ComputedWarheadLayer[];
  outerContour: ProfilePoint[];
  propulsionStages: ComputedPropulsionStage[];
  bounds: {
    zMin: number;
    zMax: number;
    rMax: number;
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

export interface BeltValidationResult {
  valid: boolean;
  diagnostics: DiagnosticMessage[];
  refWarheadMaxD: number;
  refPropMaxD: number;
  refPropLength: number;
}

export const MAX_WARHEAD_LAYERS = 10;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function toIntMm(value: number, min = 0): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.round(value));
}

export function toSignedIntMm(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value);
}

export function maxShapedChargeDepth(bodyLength: number): number {
  return Math.max(1, Math.round(toIntMm(bodyLength, 1) * 1.6));
}

/**
 * Strictly enforces all geometric invariants on a ShapedChargeLayer in-place:
 * - body.length >= 1, body.diameter >= 4
 * - 1 <= linerDepth <= round(1.6 * body.length) (truncated cleanly at charge rear if > body.length)
 * - 1 <= linerThickness <= max(1, min(20, floor(body.diameter / 4)))
 * - 0.4 <= linerShape <= 2.5
 */
export function enforceShapedChargeConstraints(layer: ShapedChargeLayer): void {
  layer.start = toSignedIntMm(layer.start);
  layer.tail.length = toIntMm(layer.tail.length, 0);
  layer.tail.shape = clamp(layer.tail.shape, 0.6, 1.0);
  layer.body.length = toIntMm(layer.body.length, 1);
  layer.body.diameter = toIntMm(layer.body.diameter, 4);

  layer.linerDepth = Math.round(clamp(layer.linerDepth, 1, maxShapedChargeDepth(layer.body.length)));
  const maxThick = Math.max(1, Math.min(20, Math.floor(layer.body.diameter / 4)));
  layer.linerThickness = Math.round(clamp(layer.linerThickness, 1, maxThick));
  layer.linerShape = clamp(layer.linerShape, 0.4, 2.5);
}

export function headShapeToPower(shape: number): number {
  const s = clamp(shape, 0, 1);
  return 1 / (1 - 0.98 * s);
}

export function layerBoundsZ(layer: WarheadLayer): { start: number; end: number; maxD: number } {
  const start = toSignedIntMm(layer.start);
  if (layer.kind === 'shaped_charge') {
    const len = toIntMm(layer.tail.length, 0) + toIntMm(layer.body.length, 1);
    const maxD = toIntMm(layer.body.diameter, 4);
    return { start, end: start + len, maxD };
  }
  const len =
    toIntMm(layer.tail.length, 0) +
    toIntMm(layer.body.length, 0) +
    toIntMm(layer.head.length, 0);
  const maxD = toIntMm(layer.body.diameter, 0);
  return { start, end: start + len, maxD };
}

export function solidLayerRadiusAt(layer: SolidWarheadLayer, z: number): number {
  if (!layer.enabled) return 0;
  const R = toIntMm(layer.body.diameter, 0) / 2;
  if (R <= 0) return 0;

  const z0 = toSignedIntMm(layer.start);
  const tailL = toIntMm(layer.tail.length, 0);
  const bodyL = toIntMm(layer.body.length, 0);
  const headL = toIntMm(layer.head.length, 0);

  const z1 = z0 + tailL;
  const z2 = z1 + bodyL;
  const z3 = z2 + headL;

  if (z < z0 || z > z3) return 0;

  if (tailL > 0 && z < z1) {
    const k = clamp(layer.tail.shape, 0.6, 1.0);
    const t = clamp((z - z0) / tailL, 0, 1);
    return R * (k + (1 - k) * t);
  }
  if (z <= z2) return R;
  if (headL > 0 && z <= z3) {
    const p = headShapeToPower(layer.head.shape);
    const u = clamp((z - z2) / headL, 0, 1);
    return R * (1 - Math.pow(u, p));
  }
  return 0;
}

export function shapedChargeOuterRadiusAt(layer: ShapedChargeLayer, z: number): number {
  if (!layer.enabled) return 0;
  const R = toIntMm(layer.body.diameter, 4) / 2;
  const z0 = toSignedIntMm(layer.start);
  const tailL = toIntMm(layer.tail.length, 0);
  const bodyL = toIntMm(layer.body.length, 1);
  const z1 = z0 + tailL;
  const z2 = z1 + bodyL;

  if (z < z0 || z > z2) return 0;
  if (tailL > 0 && z < z1) {
    const k = clamp(layer.tail.shape, 0.6, 1.0);
    const t = clamp((z - z0) / tailL, 0, 1);
    return R * (k + (1 - k) * t);
  }
  return R;
}

export function sampleSolidProfile(layer: SolidWarheadLayer, headSteps = 40): ProfilePoint[] {
  if (!layer.enabled) return [];
  const R = toIntMm(layer.body.diameter, 0) / 2;
  const z0 = toSignedIntMm(layer.start);
  const tailL = toIntMm(layer.tail.length, 0);
  const bodyL = toIntMm(layer.body.length, 0);
  const headL = toIntMm(layer.head.length, 0);

  if (R <= 0 || tailL + bodyL + headL <= 0) return [];

  const points: ProfilePoint[] = [];
  const z1 = z0 + tailL;
  const z2 = z1 + bodyL;
  const z3 = z2 + headL;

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
    points.push({ z: z3, r: 0 });
  }

  return points;
}

/**
 * Samples the charge body (Tail + Body, flat front at zMouth) and the coupled
 * superellipse liner whose mouth sits at zMouth and apex sits at zMouth - depth.
 */
export function sampleShapedCharge(
  layer: ShapedChargeLayer,
  steps = 48,
): Omit<ComputedShapedChargeLayer, 'kind' | 'layerIndex' | 'layer'> {
  const z0 = toSignedIntMm(layer.start);
  const tailL = toIntMm(layer.tail.length, 0);
  const bodyL = toIntMm(layer.body.length, 1);
  const diam = toIntMm(layer.body.diameter, 4);
  const R = diam / 2;

  const depth = Math.round(clamp(layer.linerDepth, 1, maxShapedChargeDepth(bodyL)));
  const maxThick = Math.max(1, Math.min(20, Math.floor(diam / 4)));
  const thickness = Math.round(clamp(layer.linerThickness, 1, maxThick));
  const n = clamp(layer.linerShape, 0.4, 2.5);

  const z1 = z0 + tailL;
  const zMouth = z1 + bodyL;
  const zApexVirtual = zMouth - depth;
  const zApex = Math.max(z1, zApexVirtual); // truncate cleanly at charge body rear if depth > bodyL

  // Charge profile (Tail + Body, flat front)
  const chargeProfile: ProfilePoint[] = [{ z: z0, r: 0 }];
  if (tailL > 0) {
    const k = clamp(layer.tail.shape, 0.6, 1.0);
    chargeProfile.push({ z: z0, r: R * k });
    chargeProfile.push({ z: z1, r: R });
  } else {
    chargeProfile.push({ z: z0, r: R });
  }
  chargeProfile.push({ z: zMouth, r: R });
  chargeProfile.push({ z: zMouth, r: 0 });

  // Superellipse outer liner curve: r(u) = R * (1 - (1 - u)^n)^(1/n), u in [0, 1]
  // Sampled along virtual [zApexVirtual, zMouth] and clipped cleanly to z >= zApex (truncated trumpet support)
  const rawOuter: ProfilePoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const z = zApexVirtual + u * depth;
    const r =
      i === 0 ? 0 : i === steps ? R : R * Math.pow(Math.max(0, 1 - Math.pow(1 - u, n)), 1 / n);
    rawOuter.push({ z, r });
  }

  const clipCurveMinZ = (pts: ProfilePoint[], minZ: number): ProfilePoint[] => {
    const out: ProfilePoint[] = [];
    for (let i = 0; i < pts.length; i++) {
      const curr = pts[i];
      if (i > 0) {
        const prev = pts[i - 1];
        if ((prev.z < minZ && curr.z >= minZ) || (prev.z >= minZ && curr.z < minZ)) {
          const denom = curr.z - prev.z;
          const frac = Math.abs(denom) > 1e-9 ? (minZ - prev.z) / denom : 0;
          out.push({ z: minZ, r: Math.max(0, prev.r + frac * (curr.r - prev.r)) });
        }
      }
      if (curr.z >= minZ) out.push(curr);
    }
    return out;
  };

  const linerOuterCurve = zApex > zApexVirtual ? clipCurveMinZ(rawOuter, zApex) : rawOuter;

  // Compute normal-offset inner points pointing into the cone (+z, -r)
  const rawInner: ProfilePoint[] = [];
  for (let i = 0; i < linerOuterCurve.length; i++) {
    const prev = linerOuterCurve[Math.max(0, i - 1)];
    const next = linerOuterCurve[Math.min(linerOuterCurve.length - 1, i + 1)];
    const dz = next.z - prev.z;
    const dr = next.r - prev.r;
    const len = Math.hypot(dz, dr);
    const nz = len > 1e-9 ? dr / len : 1;
    const nr = len > 1e-9 ? -dz / len : 0;
    rawInner.push({
      z: linerOuterCurve[i].z + thickness * nz,
      r: linerOuterCurve[i].r + thickness * nr,
    });
  }

  // Clip to { r >= 0 }
  const clippedR: ProfilePoint[] = [];
  for (let i = 0; i < rawInner.length; i++) {
    const curr = rawInner[i];
    if (i > 0) {
      const prev = rawInner[i - 1];
      if ((prev.r < 0 && curr.r >= 0) || (prev.r >= 0 && curr.r < 0)) {
        const denom = curr.r - prev.r;
        const frac = Math.abs(denom) > 1e-9 ? (0 - prev.r) / denom : 0;
        clippedR.push({ z: prev.z + frac * (curr.z - prev.z), r: 0 });
      }
    }
    if (curr.r >= 0) clippedR.push(curr);
  }

  // Clip to { z >= zApex } and { z <= zMouth }
  const clippedMinZ = clipCurveMinZ(clippedR, zApex);
  const linerInnerCurve: ProfilePoint[] = [];
  for (let i = 0; i < clippedMinZ.length; i++) {
    const curr = clippedMinZ[i];
    if (i > 0) {
      const prev = clippedMinZ[i - 1];
      if ((prev.z <= zMouth && curr.z > zMouth) || (prev.z > zMouth && curr.z <= zMouth)) {
        const denom = curr.z - prev.z;
        const frac = Math.abs(denom) > 1e-9 ? (zMouth - prev.z) / denom : 0;
        linerInnerCurve.push({
          z: zMouth,
          r: Math.max(0, prev.r + frac * (curr.r - prev.r)),
        });
      }
    }
    if (curr.z <= zMouth) linerInnerCurve.push(curr);
  }

  if (linerInnerCurve.length < 2) {
    return {
      chargeProfile,
      linerOuterCurve,
      linerInnerCurve: [],
      linerVoidProfile: [],
      zApex,
      zMouth,
      clampedDepth: depth,
      clampedThickness: thickness,
    };
  }

  if (linerInnerCurve[0].r > 0) {
    linerInnerCurve.unshift({ z: linerInnerCurve[0].z, r: 0 });
  }
  const last = linerInnerCurve[linerInnerCurve.length - 1];
  if (last.z < zMouth) {
    linerInnerCurve.push({ z: zMouth, r: Math.max(0, Math.min(R, last.r)) });
  }

  const mouthR = linerInnerCurve[linerInnerCurve.length - 1].r;
  if (mouthR <= 0.25) {
    return {
      chargeProfile,
      linerOuterCurve,
      linerInnerCurve: [],
      linerVoidProfile: [],
      zApex,
      zMouth,
      clampedDepth: depth,
      clampedThickness: thickness,
    };
  }

  const linerVoidProfile: ProfilePoint[] = [...linerInnerCurve, { z: zMouth, r: 0 }];

  return {
    chargeProfile,
    linerOuterCurve,
    linerInnerCurve,
    linerVoidProfile,
    zApex,
    zMouth,
    clampedDepth: depth,
    clampedThickness: thickness,
  };
}

function isLayerNonVoid(layer: WarheadLayer): boolean {
  if (!layer.enabled) return false;
  if (layer.kind === 'shaped_charge') {
    return (
      layer.chargeMaterial !== VOID_MATERIAL_ID || layer.linerMaterial !== VOID_MATERIAL_ID
    );
  }
  return layer.material !== VOID_MATERIAL_ID;
}

function sampleOuterContour(
  layers: WarheadLayer[],
  zMin: number,
  zMax: number,
  samples = 180,
): ProfilePoint[] {
  if (zMax <= zMin) return [];
  const active = layers.filter((l) => isLayerNonVoid(l) && layerBoundsZ(l).maxD > 0);
  if (active.length === 0) return [];

  const zSet = new Set<number>();
  for (let i = 0; i <= samples; i++) {
    zSet.add(zMin + ((zMax - zMin) * i) / samples);
  }
  const eps = 1e-4;
  for (const l of active) {
    const b = layerBoundsZ(l);
    const pts = [b.start - eps, b.start, b.start + eps, b.end - eps, b.end, b.end + eps];
    if (l.kind === 'solid') {
      const z1 = b.start + toIntMm(l.tail.length, 0);
      const z2 = z1 + toIntMm(l.body.length, 0);
      pts.push(z1, z2);
    } else {
      const z1 = b.start + toIntMm(l.tail.length, 0);
      pts.push(z1);
    }
    for (const z of pts) {
      if (z >= zMin && z <= zMax) zSet.add(z);
    }
  }

  const zs = Array.from(zSet).sort((a, b) => a - b);
  return zs.map((z) => {
    let r = 0;
    for (const l of active) {
      if (l.kind === 'solid') {
        r = Math.max(r, solidLayerRadiusAt(l, z));
      } else {
        r = Math.max(r, shapedChargeOuterRadiusAt(l, z));
      }
    }
    return { z, r };
  });
}

export function computeGeometry(design: AmmoDesign): ComputedGeometry {
  const diagnostics: DiagnosticMessage[] = [];
  const warheadLayers: ComputedWarheadLayer[] = [];

  if (design.layers.length > MAX_WARHEAD_LAYERS) {
    diagnostics.push({
      severity: 'warning',
      code: 'warn_max_layers',
      params: { max: MAX_WARHEAD_LAYERS },
    });
  }

  for (let i = 0; i < design.layers.length; i++) {
    const l = design.layers[i];
    if (!l.enabled) continue;

    if (l.kind === 'solid') {
      const profile = sampleSolidProfile(l);
      if (profile.length > 0) {
        warheadLayers.push({
          kind: 'solid',
          layerIndex: i,
          layer: l,
          profile,
          isVoid: l.material === VOID_MATERIAL_ID,
        });
      }
    } else {
      const sc = sampleShapedCharge(l);
      warheadLayers.push({
        kind: 'shaped_charge',
        layerIndex: i,
        layer: l,
        ...sc,
      });
    }
  }

  const nonVoidActive = design.layers.filter((l) => isLayerNonVoid(l) && layerBoundsZ(l).maxD > 0);

  if (nonVoidActive.length === 0) {
    diagnostics.push({ severity: 'warning', code: 'warn_no_warhead_layer' });
  }

  let warheadMinZ = 0;
  let warheadMaxZ = 0;
  let warheadMaxDiameter = 0;

  if (nonVoidActive.length > 0) {
    const boundsList = nonVoidActive.map(layerBoundsZ);
    warheadMinZ = Math.min(...boundsList.map((b) => b.start));
    warheadMaxZ = Math.max(...boundsList.map((b) => b.end));
    warheadMaxDiameter = Math.max(...boundsList.map((b) => b.maxD));
  }

  const firstRefLayer = nonVoidActive[0];
  const warheadRefDiameter = firstRefLayer ? layerBoundsZ(firstRefLayer).maxD : warheadMaxDiameter;

  if (firstRefLayer) {
    const baseB = layerBoundsZ(firstRefLayer);
    for (let i = 1; i < design.layers.length; i++) {
      const l = design.layers[i];
      if (!l.enabled) continue;
      const b = layerBoundsZ(l);
      if (b.maxD <= 0 || b.end <= b.start) continue;
      if (b.end <= baseB.start || b.start >= baseB.end) {
        diagnostics.push({
          severity: 'warning',
          code: 'warn_floating_layer',
          params: { layer: l.name || `#${i + 1}` },
        });
      }
    }
  }

  const outerContour = sampleOuterContour(design.layers, warheadMinZ, warheadMaxZ);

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

  if (stages.length < 1) {
    diagnostics.push({ severity: 'error', code: 'err_need_stage' });
  }
  if (rocketCount > 2) {
    diagnostics.push({ severity: 'error', code: 'err_max_rockets' });
  }
  if (orderViolated) {
    diagnostics.push({ severity: 'error', code: 'err_rocket_order' });
  }

  const seatingDepth = toIntMm(design.seatingDepth, 0);
  if (design.seatingDepth < 0) {
    diagnostics.push({ severity: 'warning', code: 'warn_negative_seating' });
  }

  const computedStages: ComputedPropulsionStage[] = [];
  let cursorZ = seatingDepth;
  let propulsionMaxDiameter = 0;
  let totalPropulsionLength = 0;

  for (let i = 0; i < stages.length; i++) {
    const st = stages[i];
    const D = toIntMm(st.diameter, 0);
    const L = toIntMm(st.length, 0);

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
      computedStages.push({
        index: i,
        stage: st,
        zFront,
        zRear,
        radius: R,
        renderMode: 'bag_charge',
      });
    } else {
      const prevStage = i > 0 ? stages[i - 1] : null;
      const targetD = prevStage ? toIntMm(prevStage.diameter, 0) : warheadRefDiameter;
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
          shoulderLength = maxShoulderL;
          shoulderAngleDeg =
            shoulderLength > 1e-6 ? (Math.atan(deltaR / shoulderLength) * 180) / Math.PI : 90;
          diagnostics.push({
            severity: 'error',
            code: 'err_shoulder_impossible',
            params: { angle: Math.round(shoulderAngleDeg) },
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
    warheadLayers,
    outerContour,
    propulsionStages: computedStages,
    bounds: { zMin, zMax, rMax },
    summary: {
      totalLength: Math.round(Math.max(0, zMax - zMin)),
      warheadLength: Math.round(Math.max(0, warheadMaxZ - warheadMinZ)),
      propulsionLength: Math.round(totalPropulsionLength),
      warheadMaxDiameter: Math.round(warheadMaxDiameter),
      propulsionMaxDiameter: Math.round(propulsionMaxDiameter),
      warheadRefDiameter: Math.round(warheadRefDiameter),
    },
    diagnostics,
  };
}

export function validateBelt(
  slotIds: string[],
  library: AmmoDesign[],
): BeltValidationResult {
  const diagnostics: DiagnosticMessage[] = [];
  if (slotIds.length < 3 || slotIds.length > 6) {
    diagnostics.push({ severity: 'error', code: 'err_belt_length' });
  }

  const byId = new Map(library.map((r) => [r.id, r]));
  const rounds: { slotIdx: number; round: AmmoDesign; geom: ComputedGeometry }[] = [];

  for (let i = 0; i < slotIds.length; i++) {
    const r = byId.get(slotIds[i]);
    if (!r) {
      diagnostics.push({
        severity: 'error',
        code: 'err_belt_missing_round',
        params: { slot: i + 1 },
      });
      continue;
    }
    rounds.push({ slotIdx: i, round: r, geom: computeGeometry(r) });
  }

  if (rounds.length === 0) {
    return {
      valid: false,
      diagnostics,
      refWarheadMaxD: 0,
      refPropMaxD: 0,
      refPropLength: 0,
    };
  }

  const ref = rounds[0].geom.summary;
  for (let i = 1; i < rounds.length; i++) {
    const cur = rounds[i].geom.summary;
    const slot = rounds[i].slotIdx + 1;
    const name = rounds[i].round.name;

    if (cur.warheadMaxDiameter !== ref.warheadMaxDiameter) {
      diagnostics.push({
        severity: 'error',
        code: 'err_belt_wh_d_mismatch',
        params: { slot, name, val: cur.warheadMaxDiameter, ref: ref.warheadMaxDiameter },
      });
    }
    if (cur.propulsionMaxDiameter !== ref.propulsionMaxDiameter) {
      diagnostics.push({
        severity: 'error',
        code: 'err_belt_prop_d_mismatch',
        params: { slot, name, val: cur.propulsionMaxDiameter, ref: ref.propulsionMaxDiameter },
      });
    }
    if (cur.propulsionLength !== ref.propulsionLength) {
      diagnostics.push({
        severity: 'error',
        code: 'err_belt_prop_l_mismatch',
        params: { slot, name, val: cur.propulsionLength, ref: ref.propulsionLength },
      });
    }
  }

  return {
    valid: diagnostics.every((d) => d.severity !== 'error'),
    diagnostics,
    refWarheadMaxD: ref.warheadMaxDiameter,
    refPropMaxD: ref.propulsionMaxDiameter,
    refPropLength: ref.propulsionLength,
  };
}
