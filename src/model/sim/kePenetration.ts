import {
  shapedChargeOuterRadiusAt,
  solidLayerRadiusAt,
  toIntMm,
  type ComputedGeometry,
} from '../geometry';
import type { MassProperties } from '../mass';
import { VOID_MATERIAL_ID } from '../materials';
import type { AmmoDesign, Material } from '../types';
import type { VirtualKePenetrator } from './shapedCharge';

export const MAX_ARMOR_PLATES = 10;

export interface ArmorPlateInput {
  materialId: string;
  thicknessMm: number; // integer >= 1
  obliquityDeg: number; // integer 0..80
  gapAfterMm: number; // integer >= 0 (forced >= 1 if next plate has different angle)
}

export type ArmorEffectKind =
  | 'backed_brittle'
  | 'unbacked_brittle'
  | 'nera_sandwich'
  | 'spaced_gap'
  | 'hard_face';

export interface ArmorTrigramEffect {
  kind: ArmorEffectKind;
  intensity: number; // 0..1 normalized strength of effect
  strengthMul?: number; // multiplier on layer effective strength
  jetCoherenceMul?: number; // multiplier on HEAT jet coherence
  rodErosionBonus?: number; // extra long-rod disruption
  decapsAp?: boolean; // strips AP cap
}

export interface FormattedArmorLayer {
  index: number;
  sourcePlateIndex: number | null; // null for auto-inserted Void gap or sentinel
  isVoid: boolean;
  materialId: string;
  materialName: string;
  color: string;
  density: number; // g/cm^3
  strength: number; // MPa
  ductility: number; // %
  thicknessMm: number; // integer mm
  obliquityDeg: number; // integer 0..80
  trigramEffects: ArmorTrigramEffect[];
}

export interface FormattedArmorStack {
  layers: FormattedArmorLayer[];
  wedgeGapFixes: number[]; // 1-based plate indices whose gapAfterMm was bumped to 1 mm
}

export type PenetratorRegime = 'ap_full' | 'long_rod' | 'jet' | 'jpc' | 'efp';

export interface PenetratorSnapshot {
  regime: PenetratorRegime;
  lengthMm: number;
  diameterMm: number;
  massKg: number;
  velocityMs: number;
  densityGcm3: number;
  strengthMPa: number;
  ductilityPct: number;
  coherence: number; // 0..1 (1 for solid/EFP; degrades for HEAT/NERA)
  hasApCap: boolean;
  yawDeg: number;
}

export type PenetrationOutcome =
  | 'penetrated'
  | 'stopped'
  | 'ricochet'
  | 'shattered'
  | 'traversed_gap';

/** Tree node recording penetration through one formatted armor layer (branches reserved for shatter/spall). */
export interface PenetrationNode {
  id: string;
  layerIndex: number;
  isVoid: boolean;
  materialName: string;
  thicknessMm: number;
  obliquityDeg: number;
  normalizedAngleDeg: number;
  effectiveThicknessMm: number;
  depthPenetratedMm: number; // LOS depth reached in this layer
  outcome: PenetrationOutcome;
  activeEffects: ArmorTrigramEffect[];
  stateIn: PenetratorSnapshot;
  stateOut: PenetratorSnapshot | null;
  children: PenetrationNode[];
}

export interface KePenetrationResult {
  valid: boolean;
  errorCode?: string;
  sourceMode: 'kinetic' | 'heat_transposed';
  initialPenetrator: PenetratorSnapshot;
  stack: FormattedArmorStack;
  /** Root of the penetration event tree (null if empty stack) */
  root: PenetrationNode | null;
  /** Flattened primary path for tabular summary */
  primaryPath: PenetrationNode[];
  defeatedAll: boolean;
  finalOutcome: PenetrationOutcome;
  totalSolidPenetratedMm: number;
  residualVelocityMs: number;
  residualEnergyKJ: number;
  /** Reference benchmark only: single-plate RHA (Steel_RHA) penetration at 0° / 30° / 60° */
  rhaRef0Mm: number;
  rhaRef30Mm: number;
  rhaRef60Mm: number;
}

export interface KeSimConfig {
  sourceMode: 'kinetic' | 'heat_transposed';
  impactVelocityMs: number; // integer m/s (for kinetic mode)
  plates: ArmorPlateInput[];
}

export interface ArmorPreset {
  id: string;
  labelKey: string;
  plates: ArmorPlateInput[];
}

export const ARMOR_PRESETS: ArmorPreset[] = [
  {
    id: 'rha_100_30',
    labelKey: 'ke_preset_rha',
    plates: [{ materialId: 'Steel_RHA', thicknessMm: 100, obliquityDeg: 30, gapAfterMm: 0 }],
  },
  {
    id: 'spaced_30_120_80',
    labelKey: 'ke_preset_spaced',
    plates: [
      { materialId: 'Steel_RHA', thicknessMm: 30, obliquityDeg: 30, gapAfterMm: 120 },
      { materialId: 'Steel_RHA', thicknessMm: 80, obliquityDeg: 30, gapAfterMm: 0 },
    ],
  },
  {
    id: 'ceramic_comp',
    labelKey: 'ke_preset_ceramic',
    plates: [
      { materialId: 'Steel_RHA', thicknessMm: 35, obliquityDeg: 45, gapAfterMm: 0 },
      { materialId: 'Ceramic_Al2O3', thicknessMm: 60, obliquityDeg: 45, gapAfterMm: 0 },
      { materialId: 'Steel_RHA', thicknessMm: 40, obliquityDeg: 45, gapAfterMm: 0 },
    ],
  },
  {
    id: 'nera_array',
    labelKey: 'ke_preset_nera',
    plates: [
      { materialId: 'Steel_RHA', thicknessMm: 20, obliquityDeg: 55, gapAfterMm: 0 },
      { materialId: 'Polymer_Plastic', thicknessMm: 15, obliquityDeg: 55, gapAfterMm: 0 },
      { materialId: 'Steel_RHA', thicknessMm: 15, obliquityDeg: 55, gapAfterMm: 30 },
      { materialId: 'Steel_RHA', thicknessMm: 20, obliquityDeg: 55, gapAfterMm: 0 },
      { materialId: 'Polymer_Plastic', thicknessMm: 15, obliquityDeg: 55, gapAfterMm: 0 },
      { materialId: 'Steel_RHA', thicknessMm: 60, obliquityDeg: 55, gapAfterMm: 0 },
    ],
  },
];

function makeVoidSentinel(index: number): FormattedArmorLayer {
  return {
    index,
    sourcePlateIndex: null,
    isVoid: true,
    materialId: VOID_MATERIAL_ID,
    materialName: 'Void (Air)',
    color: '#eef4f5',
    density: 0,
    strength: 0,
    ductility: 0,
    thicknessMm: 0,
    obliquityDeg: 0,
    trigramEffects: [],
  };
}

/**
 * Safe boundary accessor: returns Void sentinel for layer[-1] (outside air)
 * and layer[n] (inside cabin air) to support rear-spall & trigram convolution.
 */
export function getFormattedLayerAt(
  layers: FormattedArmorLayer[],
  index: number,
): FormattedArmorLayer {
  if (index < 0 || index >= layers.length) return makeVoidSentinel(index);
  return layers[index];
}

/**
 * Formats user plates into a normalized armor stack:
 * 1. Integer mm & integer deg clamping.
 * 2. Wedge compliance: enforces gapAfterMm >= 1 if adjacent plates have different angles.
 * 3. Automatically inserts Void layers for every non-zero gap.
 * 4. Runs N=1 Trigram convolution (prev, cur, next) purely on physical properties (no hardcoded IDs except isVoid).
 */
export function formatAndConvolveArmorStack(
  rawPlates: ArmorPlateInput[],
  materialMap: Map<string, Material>,
): FormattedArmorStack {
  const clamped = rawPlates.slice(0, MAX_ARMOR_PLATES).map((p) => ({
    materialId: p.materialId,
    thicknessMm: toIntMm(p.thicknessMm, 1),
    obliquityDeg: Math.max(0, Math.min(80, Math.round(p.obliquityDeg || 0))),
    gapAfterMm: toIntMm(p.gapAfterMm, 0),
  }));

  const wedgeGapFixes: number[] = [];
  for (let i = 0; i < clamped.length - 1; i++) {
    if (clamped[i].obliquityDeg !== clamped[i + 1].obliquityDeg && clamped[i].gapAfterMm < 1) {
      clamped[i].gapAfterMm = 1;
      wedgeGapFixes.push(i + 1);
    }
  }
  if (clamped.length > 0) {
    clamped[clamped.length - 1].gapAfterMm = 0;
  }

  const layers: FormattedArmorLayer[] = [];
  for (let i = 0; i < clamped.length; i++) {
    const p = clamped[i];
    const mat = materialMap.get(p.materialId);
    const isVoid = !mat || mat.isVoid === true || mat.id === VOID_MATERIAL_ID || mat.density <= 0;
    layers.push({
      index: layers.length,
      sourcePlateIndex: i,
      isVoid,
      materialId: mat?.id ?? VOID_MATERIAL_ID,
      materialName: mat?.name ?? 'Void',
      color: mat?.color ?? '#cccccc',
      density: isVoid ? 0 : mat!.density,
      strength: isVoid ? 0 : mat!.strength,
      ductility: isVoid ? 0 : mat!.ductility,
      thicknessMm: p.thicknessMm,
      obliquityDeg: p.obliquityDeg,
      trigramEffects: [],
    });

    if (i < clamped.length - 1 && p.gapAfterMm > 0) {
      layers.push({
        index: layers.length,
        sourcePlateIndex: null,
        isVoid: true,
        materialId: VOID_MATERIAL_ID,
        materialName: 'Air Gap (Void)',
        color: '#eef4f5',
        density: 0,
        strength: 0,
        ductility: 0,
        thicknessMm: p.gapAfterMm,
        obliquityDeg: 0,
        trigramEffects: [],
      });
    }
  }

  // Precompute N=1 Trigram Convolution (prev, cur, next) purely via physical properties
  for (let i = 0; i < layers.length; i++) {
    const prev = getFormattedLayerAt(layers, i - 1);
    const cur = layers[i];
    const next = getFormattedLayerAt(layers, i + 1);
    const effects: ArmorTrigramEffect[] = [];

    if (cur.isVoid) {
      // Spaced air gap: minimum gate >= 20 mm preceded by solid plate
      if (!prev.isVoid && cur.thicknessMm >= 20) {
        const intensity = Math.min(1, cur.thicknessMm / 150);
        effects.push({
          kind: 'spaced_gap',
          intensity,
          decapsAp: prev.strength >= 400 && prev.thicknessMm >= 8,
        });
      }
    } else {
      const isBrittleHard = cur.strength >= 1400 && cur.ductility <= 5;
      const isSoftElastic = cur.density <= 2.2 && cur.ductility >= 18 && cur.strength <= 150;

      // 1. Backed vs Unbacked Brittle Ceramic Confinement
      if (isBrittleHard) {
        if (!next.isVoid && next.strength >= 200 && next.ductility >= 8) {
          const backRatio = next.thicknessMm / Math.max(1, cur.thicknessMm);
          if (backRatio >= 0.15 && next.thicknessMm >= 8) {
            const intensity = Math.min(1, backRatio / 0.6);
            effects.push({
              kind: 'backed_brittle',
              intensity,
              strengthMul: 1.0 + 0.24 * intensity,
            });
          }
        } else if (next.isVoid) {
          // Unsupported brittle layer (air gap or inner cabin air layer[n]) shatters in rear tension
          effects.push({
            kind: 'unbacked_brittle',
            intensity: 1.0,
            strengthMul: 0.48,
          });
        }
      }

      // 2. NERA Bulging Sandwich: (stiff metal, low-density elastic layer, stiff metal) at slope >= 20 deg
      if (
        isSoftElastic &&
        !prev.isVoid &&
        !next.isVoid &&
        prev.strength >= 250 &&
        next.strength >= 250 &&
        cur.obliquityDeg >= 20
      ) {
        const sinT = Math.sin((cur.obliquityDeg * Math.PI) / 180);
        const thickFactor = Math.min(1, cur.thicknessMm / 12);
        const plateFactor = Math.min(1, Math.min(prev.thicknessMm, next.thicknessMm) / 8);
        const intensity = sinT * thickFactor * plateFactor;
        if (intensity >= 0.25) {
          effects.push({
            kind: 'nera_sandwich',
            intensity,
            jetCoherenceMul: Math.max(0.45, 1 - 0.42 * intensity),
            rodErosionBonus: 0.18 * intensity,
          });
        }
      }

      // 3. Hard Face over Softer Backing
      if (
        !next.isVoid &&
        cur.strength >= 1000 &&
        cur.strength >= next.strength * 1.55 &&
        cur.thicknessMm >= 10 &&
        !isBrittleHard
      ) {
        const intensity = Math.min(1, (cur.strength / Math.max(1, next.strength) - 1.5) / 1.5);
        if (intensity >= 0.2) {
          effects.push({
            kind: 'hard_face',
            intensity,
            strengthMul: 1.0 + 0.1 * intensity,
          });
        }
      }
    }

    cur.trigramEffects = effects;
  }

  return { layers, wedgeGapFixes };
}

/**
 * Extracts a unified weighted equivalent kinetic penetrator from 1D axial slices
 * of the flying warhead (handles monolithic AP, APHE, APCR, APFSDS, and segmented rods
 * without discarding soft structural sleeves/spacers).
 */
export function extractKineticPenetrator(
  design: AmmoDesign,
  geom: ComputedGeometry,
  mass: MassProperties,
  materialMap: Map<string, Material>,
  impactVelocityMs: number,
): PenetratorSnapshot | null {
  if (mass.flightMassKg <= 1e-9 || mass.flightMaxDiameterMm <= 0) return null;

  let zStart = Infinity;
  let zEnd = -Infinity;
  for (const wl of geom.warheadLayers) {
    if (wl.layer.discarding) continue;
    const prof = wl.kind === 'solid' ? wl.profile : wl.chargeProfile;
    if (prof.length >= 2) {
      zStart = Math.min(zStart, prof[0].z);
      zEnd = Math.max(zEnd, prof[prof.length - 1].z);
    }
  }
  if (!Number.isFinite(zStart) || !Number.isFinite(zEnd) || zEnd <= zStart) return null;

  const SLICES = 120;
  const dz = (zEnd - zStart) / SLICES;

  let totalSolidMassKg = 0;
  let totalSolidVolMm3 = 0;
  let weightedStrength = 0;
  let weightedDuctility = 0;
  let activeLenMm = 0;
  // Density*strength weighted effective radius squared (focuses D_eff toward dense core on APCR)
  let rSqWeightSum = 0;
  let weightTotal = 0;

  for (let s = 0; s < SLICES; s++) {
    const z = zStart + (s + 0.5) * dz;
    const regions: { r: number; matId: string }[] = [];
    for (const wl of geom.warheadLayers) {
      if (wl.layer.discarding) continue;
      if (wl.kind === 'solid') {
        const r = solidLayerRadiusAt(wl.layer, z);
        if (r > 0) regions.push({ r, matId: wl.layer.material });
      } else {
        const r = shapedChargeOuterRadiusAt(wl.layer, z);
        if (r > 0) regions.push({ r, matId: wl.layer.chargeMaterial });
      }
    }
    if (regions.length === 0) continue;

    const radii = [0, ...regions.map((reg) => reg.r)].sort((a, b) => a - b);
    let sliceHasStructural = false;

    for (let k = 1; k < radii.length; k++) {
      const r0 = radii[k - 1];
      const r1 = radii[k];
      if (r1 - r0 <= 1e-5) continue;
      const rMid = (r0 + r1) * 0.5;
      let matId = VOID_MATERIAL_ID;
      for (let j = regions.length - 1; j >= 0; j--) {
        if (regions[j].r >= rMid) {
          matId = regions[j].matId;
          break;
        }
      }
      const mat = materialMap.get(matId);
      if (!mat || mat.isVoid || mat.density <= 0) continue;
      // Explosive cavities contribute partial inertia but not structural rod strength
      const isExplosive = mat.tntEquivalent > 0 && mat.strength <= 10;
      const dVol = Math.PI * (r1 * r1 - r0 * r0) * dz;
      const dMass = dVol * mat.density * 1e-6;
      const effShare = isExplosive ? 0.25 : 1.0;

      totalSolidMassKg += dMass * effShare;
      totalSolidVolMm3 += dVol * effShare;
      if (!isExplosive) {
        sliceHasStructural = true;
        weightedStrength += dMass * mat.strength;
        weightedDuctility += dMass * mat.ductility;
        const w = dMass * mat.density * Math.max(50, mat.strength);
        rSqWeightSum += w * (r1 * r1);
        weightTotal += w;
      }
    }
    if (sliceHasStructural) activeLenMm += dz;
  }

  if (totalSolidMassKg <= 1e-9 || totalSolidVolMm3 <= 1e-3) return null;

  const effDensity = (totalSolidMassKg / totalSolidVolMm3) * 1e6; // g/cm^3
  const effStrength = Math.max(40, weightedStrength / Math.max(1e-9, totalSolidMassKg));
  const effDuctility = Math.max(1, weightedDuctility / Math.max(1e-9, totalSolidMassKg));
  const effLengthMm = Math.max(10, activeLenMm * 0.88);
  const coreDiamMm =
    weightTotal > 0 ? 2 * Math.sqrt(rSqWeightSum / weightTotal) : mass.flightMaxDiameterMm;
  const volDiamMm = Math.sqrt((4 * totalSolidVolMm3) / (Math.PI * effLengthMm));
  const effDiamMm = Math.max(4, Math.min(mass.flightMaxDiameterMm, 0.55 * coreDiamMm + 0.45 * volDiamMm));

  const ld = effLengthMm / effDiamMm;
  const regime: PenetratorRegime = ld >= 6.5 ? 'long_rod' : 'ap_full';

  return {
    regime,
    lengthMm: effLengthMm,
    diameterMm: effDiamMm,
    massKg: totalSolidMassKg,
    velocityMs: Math.max(10, Math.round(impactVelocityMs)),
    densityGcm3: effDensity,
    strengthMPa: effStrength,
    ductilityPct: effDuctility,
    coherence: 1.0,
    hasApCap: design.traits.apCap,
    yawDeg: 0,
  };
}

/** Converts Spoke 3 VirtualKePenetrator into a PenetratorSnapshot for unified KE evaluation. */
export function penetratorFromHeat(p: VirtualKePenetrator): PenetratorSnapshot {
  return {
    regime: p.regime,
    lengthMm: p.lengthMm,
    diameterMm: p.diameterMm,
    massKg: p.massKg,
    velocityMs: p.velocityMs,
    densityGcm3: p.densityGcm3,
    strengthMPa: 350,
    ductilityPct: 35,
    coherence: p.coherence,
    hasApCap: false,
    yawDeg: 0,
  };
}

/**
 * Computes maximum penetration capacity P_cap (mm LOS) of a penetrator snapshot
 * against a single semi-infinite layer of given density & effective strength.
 */
function computeLayerCapacityMm(
  pen: PenetratorSnapshot,
  targetDensity: number,
  targetEffStrengthMPa: number,
  normalizedAngleDeg: number,
): number {
  const v = pen.velocityMs;
  const rhoP = Math.max(0.5, pen.densityGcm3);
  const rhoT = Math.max(0.5, targetDensity);
  const cosT = Math.max(0.15, Math.cos((normalizedAngleDeg * Math.PI) / 180));
  const yawPenalty = Math.max(0.45, Math.cos((pen.yawDeg * Math.PI) / 180));

  if (pen.regime === 'jet' || pen.regime === 'jpc') {
    // Hydrodynamic Birkhoff / Tate jet penetration with target strength threshold
    const vKms = v / 1000;
    const rtTerm = (2 * Math.max(100, targetEffStrengthMPa)) / (rhoT * 1000); // (km/s)^2
    const strengthFactor = Math.max(0.25, 1 - rtTerm / Math.max(0.5, vKms * vKms * 1.4));
    const hydro = pen.lengthMm * Math.sqrt(rhoP / rhoT) * strengthFactor;
    return Math.max(0, hydro * pen.coherence * yawPenalty);
  }

  if (pen.regime === 'long_rod' || pen.regime === 'efp') {
    // Simplified Lanz-Odermatt equation
    const vKms = v / 1000;
    const ld = Math.max(1.5, pen.lengthMm / Math.max(1, pen.diameterMm));
    const a = 0.921;
    const c0 = 22.1 + 0.0127 * Math.max(150, targetEffStrengthMPa);
    const sTerm = (c0 * 0.028 * Math.max(150, targetEffStrengthMPa)) / (rhoP * 1000);
    const expTerm = Math.exp(-sTerm / Math.max(0.08, vKms * vKms));
    const ldTerm = 1 + 0.28 * Math.tanh((ld - 4) / 12);
    // Long rods defeat sloped plates better than pure 1/cos (LOS * cos^0.25)
    const slopeBonus = Math.pow(cosT, -0.22);
    const pNorm = a * pen.lengthMm * Math.sqrt(rhoP / rhoT) * expTerm * ldTerm * slopeBonus;
    return Math.max(0, pNorm * pen.coherence * yawPenalty);
  }

  // Full-caliber AP / APC / APBC (De Marre / strength-scaled kinetic equation)
  const refV = 1000;
  const strengthRatio = Math.pow(900 / Math.max(120, targetEffStrengthMPa), 0.35);
  const densityRatio = Math.pow(7.85 / rhoT, 0.22);
  const penStrengthBonus = Math.pow(Math.min(1800, Math.max(200, pen.strengthMPa)) / 900, 0.15);
  const capBonus = pen.hasApCap ? 1.06 : 1.0;
  const deMarreMm =
    62 *
    Math.pow(pen.massKg, 0.52) *
    Math.pow(v / refV, 1.42) *
    Math.pow(Math.max(8, pen.diameterMm) / 75, -0.72) *
    strengthRatio *
    densityRatio *
    penStrengthBonus *
    capBonus;
  return Math.max(0, deMarreMm * yawPenalty);
}

/** Evaluates single-plate RHA reference penetration at angleDeg (benchmark only). */
function computeRhaBenchmarkMm(pen: PenetratorSnapshot, angleDeg: number): number {
  const norm =
    pen.regime === 'ap_full'
      ? Math.max(0, angleDeg - (pen.hasApCap ? 6 : 4))
      : angleDeg;
  const capLos = computeLayerCapacityMm(pen, 7.85, 900, norm);
  return capLos * Math.cos((norm * Math.PI) / 180);
}

/**
 * Runs sequential penetration through the pre-convolved armor stack,
 * building a PenetrationNode tree (single primary branch in v1; children reserved for shatter/spall).
 */
export function simulateKePenetration(
  initialPen: PenetratorSnapshot,
  stack: FormattedArmorStack,
  sourceMode: 'kinetic' | 'heat_transposed',
): KePenetrationResult {
  const rhaRef0Mm = computeRhaBenchmarkMm(initialPen, 0);
  const rhaRef30Mm = computeRhaBenchmarkMm(initialPen, 30);
  const rhaRef60Mm = computeRhaBenchmarkMm(initialPen, 60);

  if (stack.layers.length === 0) {
    return {
      valid: true,
      sourceMode,
      initialPenetrator: initialPen,
      stack,
      root: null,
      primaryPath: [],
      defeatedAll: true,
      finalOutcome: 'penetrated',
      totalSolidPenetratedMm: 0,
      residualVelocityMs: initialPen.velocityMs,
      residualEnergyKJ: (0.5 * initialPen.massKg * initialPen.velocityMs * initialPen.velocityMs) / 1000,
      rhaRef0Mm,
      rhaRef30Mm,
      rhaRef60Mm,
    };
  }

  let curPen: PenetratorSnapshot = { ...initialPen };
  const primaryPath: PenetrationNode[] = [];
  let totalSolidPenetratedMm = 0;
  let defeatedAll = true;
  let finalOutcome: PenetrationOutcome = 'penetrated';

  for (const layer of stack.layers) {
    const stateIn: PenetratorSnapshot = { ...curPen };
    const effects = layer.trigramEffects;

    // --- Case A: Void Air Gap ---
    if (layer.isVoid) {
      const nextPen: PenetratorSnapshot = { ...curPen };
      for (const eff of effects) {
        if (eff.kind === 'spaced_gap') {
          if (eff.decapsAp) nextPen.hasApCap = false;
          if (nextPen.regime === 'jet' || nextPen.regime === 'jpc') {
            // Advancing through air gap degrades late-stage jet coherence
            const gapCD = layer.thicknessMm / Math.max(10, nextPen.diameterMm * 8);
            nextPen.coherence = Math.max(0.2, nextPen.coherence * Math.exp(-0.12 * gapCD));
          } else if (nextPen.regime === 'long_rod') {
            nextPen.yawDeg = Math.min(25, nextPen.yawDeg + 2.5 * eff.intensity);
          }
        }
      }

      const node: PenetrationNode = {
        id: `n_${layer.index}`,
        layerIndex: layer.index,
        isVoid: true,
        materialName: layer.materialName,
        thicknessMm: layer.thicknessMm,
        obliquityDeg: 0,
        normalizedAngleDeg: 0,
        effectiveThicknessMm: layer.thicknessMm,
        depthPenetratedMm: layer.thicknessMm,
        outcome: 'traversed_gap',
        activeEffects: effects,
        stateIn,
        stateOut: nextPen,
        children: [],
      };
      if (primaryPath.length > 0) primaryPath[primaryPath.length - 1].children.push(node);
      primaryPath.push(node);
      curPen = nextPen;
      continue;
    }

    // --- Case B: Solid Plate ---
    let strengthMul = 1.0;
    let jetCohMul = 1.0;
    let rodErosionBonus = 0;
    let hardFaceActive = false;

    for (const eff of effects) {
      if (eff.strengthMul !== undefined) strengthMul *= eff.strengthMul;
      if (eff.jetCoherenceMul !== undefined) jetCohMul *= eff.jetCoherenceMul;
      if (eff.rodErosionBonus !== undefined) rodErosionBonus += eff.rodErosionBonus;
      if (eff.kind === 'hard_face') hardFaceActive = true;
    }

    const effTargetStrength = Math.max(20, layer.strength * strengthMul);

    // 1. Normalization & Ricochet check
    const overmatch = curPen.diameterMm / Math.max(1, layer.thicknessMm);
    let normDeg = layer.obliquityDeg;
    if (curPen.regime === 'ap_full') {
      const baseNorm = curPen.hasApCap ? 6.5 : 4.0;
      const omBonus = overmatch > 1.3 ? Math.min(5, (overmatch - 1.3) * 3) : 0;
      normDeg = Math.max(0, layer.obliquityDeg - (baseNorm + omBonus));
    }

    const ricochetAngle =
      curPen.regime === 'jet' || curPen.regime === 'jpc'
        ? 80
        : curPen.regime === 'long_rod'
          ? 77
          : Math.min(76, (curPen.hasApCap ? 70 : 65) + (overmatch > 1.5 ? 5 : 0));

    const effLosThickness = layer.thicknessMm / Math.max(0.15, Math.cos((normDeg * Math.PI) / 180));

    if (layer.obliquityDeg >= ricochetAngle) {
      defeatedAll = false;
      finalOutcome = 'ricochet';
      const node: PenetrationNode = {
        id: `n_${layer.index}`,
        layerIndex: layer.index,
        isVoid: false,
        materialName: layer.materialName,
        thicknessMm: layer.thicknessMm,
        obliquityDeg: layer.obliquityDeg,
        normalizedAngleDeg: normDeg,
        effectiveThicknessMm: effLosThickness,
        depthPenetratedMm: 0,
        outcome: 'ricochet',
        activeEffects: effects,
        stateIn,
        stateOut: null,
        children: [],
      };
      if (primaryPath.length > 0) primaryPath[primaryPath.length - 1].children.push(node);
      primaryPath.push(node);
      break;
    }

    // 2. Uncapped AP shatter check against very hard face-hardened / ceramic plates
    if (
      curPen.regime === 'ap_full' &&
      !curPen.hasApCap &&
      effTargetStrength > curPen.strengthMPa * 1.9 &&
      (hardFaceActive || layer.ductility <= 5) &&
      curPen.velocityMs > 850
    ) {
      // Shatter severely cuts penetration capacity (by 40%)
      curPen.coherence *= 0.6;
    }

    // 3. Capacity vs Required LOS Thickness
    const capacityMm = computeLayerCapacityMm(curPen, layer.density, effTargetStrength, normDeg);
    const reqRatio = effLosThickness / Math.max(0.1, capacityMm);

    if (reqRatio >= 1.0) {
      // Stopped inside this plate
      const depth = Math.min(effLosThickness, capacityMm);
      totalSolidPenetratedMm += depth;
      defeatedAll = false;
      finalOutcome = curPen.coherence < 0.7 && curPen.regime === 'ap_full' ? 'shattered' : 'stopped';
      const node: PenetrationNode = {
        id: `n_${layer.index}`,
        layerIndex: layer.index,
        isVoid: false,
        materialName: layer.materialName,
        thicknessMm: layer.thicknessMm,
        obliquityDeg: layer.obliquityDeg,
        normalizedAngleDeg: normDeg,
        effectiveThicknessMm: effLosThickness,
        depthPenetratedMm: depth,
        outcome: finalOutcome,
        activeEffects: effects,
        stateIn,
        stateOut: null,
        children: [],
      };
      if (primaryPath.length > 0) primaryPath[primaryPath.length - 1].children.push(node);
      primaryPath.push(node);
      break;
    }

    // Penetrated! Compute residual velocity, eroded length, coherence & yaw
    totalSolidPenetratedMm += effLosThickness;
    const remFrac = Math.max(0.02, 1 - reqRatio);
    const nextPen: PenetratorSnapshot = { ...curPen };

    if (curPen.regime === 'jet' || curPen.regime === 'jpc') {
      // Hydrodynamic erosion consumes jet length while tip velocity drops mildly
      nextPen.lengthMm = Math.max(1, curPen.lengthMm * remFrac);
      nextPen.velocityMs = curPen.velocityMs * Math.pow(remFrac, 0.18);
      nextPen.coherence = Math.max(0.15, curPen.coherence * jetCohMul);
    } else if (curPen.regime === 'long_rod' || curPen.regime === 'efp') {
      const erosion = Math.min(0.95, reqRatio * (0.72 + rodErosionBonus));
      nextPen.lengthMm = Math.max(2, curPen.lengthMm * (1 - erosion));
      nextPen.massKg = Math.max(1e-4, curPen.massKg * (1 - erosion * 0.85));
      nextPen.velocityMs = curPen.velocityMs * Math.sqrt(remFrac);
      if (rodErosionBonus > 0) {
        nextPen.yawDeg = Math.min(28, curPen.yawDeg + 14 * rodErosionBonus);
      }
    } else {
      // Rigid-body AP slows down by residual energy
      nextPen.velocityMs = curPen.velocityMs * Math.sqrt(remFrac);
      nextPen.massKg = Math.max(1e-4, curPen.massKg * (1 - 0.08 * reqRatio));
      if (layer.thicknessMm >= 10 && layer.strength >= 500) {
        nextPen.hasApCap = false; // AP cap sacrificed on first hard plate
      }
    }

    const node: PenetrationNode = {
      id: `n_${layer.index}`,
      layerIndex: layer.index,
      isVoid: false,
      materialName: layer.materialName,
      thicknessMm: layer.thicknessMm,
      obliquityDeg: layer.obliquityDeg,
      normalizedAngleDeg: normDeg,
      effectiveThicknessMm: effLosThickness,
      depthPenetratedMm: effLosThickness,
      outcome: 'penetrated',
      activeEffects: effects,
      stateIn,
      stateOut: nextPen,
      children: [],
    };
    if (primaryPath.length > 0) primaryPath[primaryPath.length - 1].children.push(node);
    primaryPath.push(node);
    curPen = nextPen;
  }

  const lastNode = primaryPath[primaryPath.length - 1];
  const resVel = defeatedAll && lastNode?.stateOut ? lastNode.stateOut.velocityMs : 0;
  const resMass = defeatedAll && lastNode?.stateOut ? lastNode.stateOut.massKg : 0;
  const resEnergyKJ = (0.5 * resMass * resVel * resVel) / 1000;

  return {
    valid: true,
    sourceMode,
    initialPenetrator: initialPen,
    stack,
    root: primaryPath[0] ?? null,
    primaryPath,
    defeatedAll,
    finalOutcome,
    totalSolidPenetratedMm,
    residualVelocityMs: resVel,
    residualEnergyKJ: resEnergyKJ,
    rhaRef0Mm,
    rhaRef30Mm,
    rhaRef60Mm,
  };
}
