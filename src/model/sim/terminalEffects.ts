import type { ComputedGeometry } from '../geometry';
import type { MassProperties } from '../mass';
import type { AmmoDesign, Material } from '../types';
import {
  fragmentRhaPenMm,
  incidentOverpressureKPa,
  reflectedOverpressureKPa,
  simulateHeBlast,
  type FragmentGroup,
  type HeBlastResult,
} from './heBlast';
import {
  extractKineticPenetrator,
  formatAndConvolveArmorStack,
  getFormattedLayerAt,
  penetratorFromHeat,
  simulateKePenetration,
  type ArmorPlateInput,
  type FormattedArmorStack,
  type KePenetrationResult,
  type PenetrationNode,
  type PenetratorSnapshot,
} from './kePenetration';
import { simulateShapedCharge, type HeatConfig } from './shapedCharge';

export type TerminalFuzeMode = 'none' | 'impact' | 'base_delay';

export interface TerminalEffectsConfig {
  sourceMode: 'kinetic' | 'heat_transposed';
  fuzeMode: TerminalFuzeMode;
  /** Impact fuze detonation standoff in front of Plate 0 (m, 0 = contact) */
  impactStandoffM: number;
  impactVelocityMs: number;
  plates: ArmorPlateInput[];
}

export interface LayerSankeySlice {
  layerIndex: number;
  isVoid: boolean;
  mainInPhi: number;
  mainOutPhi: number;
  shatterInPhi: number;
  shatterOutPhi: number;
  spallInPhi: number;
  spallOutPhi: number;
  heInPhi: number;
  heOutPhi: number;
  depthFrac: number;
  outcome: PenetrationNode['outcome'];
  triggeredShatter: boolean;
  triggeredSpall: boolean;
}

export interface ExitFanSegment {
  kind: 'main' | 'shatter' | 'armor_spall' | 'he_heavy' | 'he_medium' | 'he_fine';
  halfAngleDeg: number;
  /** Visual radial reach in [0.22, 1.0] driven by total destructive potential (phiShare) */
  reachNorm: number;
  phiShare: number;
  label: string;
  rhaPenMm: number;
  count: number;
  meanMassG: number;
  velocityMs: number;
  sourceName: string;
}

export type FuzeDetonationLocation =
  | 'none'
  | 'front_air'
  | 'front_contact'
  | 'behind_armor'
  | 'inside_spalled_rear'
  | 'inside_vented_out';

export type StopSymbolKind =
  | 'none'
  | 'stopped'
  | 'shattered'
  | 'detonated_spall'
  | 'detonated_vent';

export interface TerminalEffectsResult {
  valid: boolean;
  errorCode?: string;
  sourceMode: 'kinetic' | 'heat_transposed';
  fuzeMode: TerminalFuzeMode;
  detonationLocation: FuzeDetonationLocation;
  stopSymbol: StopSymbolKind;
  impactStandoffM: number;
  frontReflectedKPa: number;
  stack: FormattedArmorStack;
  ke: KePenetrationResult;
  he: HeBlastResult | null;
  sankeySlices: LayerSankeySlice[];
  /** Unified fragment groups generated across shatter, armor spall, and HE casing */
  allFragments: FragmentGroup[];
  /** Behind-armor exit fans drawn in the right cabin zone */
  exitFans: ExitFanSegment[];
  /** Front-of-armor burst fans when Impact fuze detonates before Plate 0 */
  frontFans: ExitFanSegment[];
  defeatedArmor: boolean;
  hasCabinDamage: boolean;
  cabinOverpressureKPa: number;
}

/** Destructive potential index: geometric mean of KE and momentum = sqrt(Ek * p) ∝ m * v^1.5. */
export function penPhi(pen: PenetratorSnapshot | null): number {
  if (!pen || pen.velocityMs <= 1 || pen.massKg <= 1e-6) return 0;
  const ek = 0.5 * pen.massKg * pen.velocityMs * pen.velocityMs;
  const p = pen.massKg * pen.velocityMs;
  return Math.sqrt(Math.max(0, ek * p)) * Math.max(0.1, pen.coherence);
}

function fragGroupPhi(fg: FragmentGroup): number {
  const mKg = fg.totalMassKg;
  const v = fg.forwardVelMs;
  if (mKg <= 1e-6 || v <= 1) return 0;
  const ek = 0.5 * mKg * v * v;
  const p = mKg * v;
  return Math.sqrt(Math.max(0, ek * p));
}

function buildSpallGroup(
  plateName: string,
  materialId: string,
  density: number,
  strength: number,
  thicknessMm: number,
  impactVelMs: number,
  intensity: number,
): FragmentGroup {
  const spallMassKg = Math.max(0.04, Math.min(1.8, (thicknessMm / 40) * 0.28 * intensity));
  const meanMassG = Math.max(4, Math.min(45, thicknessMm * 0.45));
  const count = Math.max(4, Math.min(90, Math.round((spallMassKg * 1000) / meanMassG)));
  const vSpall = Math.max(180, Math.min(950, impactVelMs * 0.48 * Math.max(0.5, intensity)));
  const rhaPen0 = Math.max(1.5, Math.min(28, (vSpall / 650) * Math.pow(meanMassG / 15, 0.35) * 9));
  return {
    source: 'armor_spall',
    tier: 'medium',
    count,
    meanMassG,
    totalMassKg: spallMassKg,
    materialId,
    materialName: `${plateName} (Spall)`,
    densityGcm3: density,
    strengthMPa: strength,
    gurneyVelMs: vSpall * 0.6,
    sprayVelMs: vSpall,
    forwardVelMs: vSpall,
    sprayAngleDeg: 28,
    rhaPen0mMm: rhaPen0,
    rhaPen5mMm: rhaPen0 * 0.65,
  };
}

/**
 * Unified Terminal Effects simulation combining KE penetration (with Shatter & Spall),
 * HEAT/EFP transposition, and Impact / Base-Delay HE blast & fragmentation.
 */
export function simulateTerminalEffects(
  design: AmmoDesign,
  geom: ComputedGeometry,
  mass: MassProperties,
  materialMap: Map<string, Material>,
  cfg: TerminalEffectsConfig,
  heatCfg: HeatConfig,
): TerminalEffectsResult {
  const stack = formatAndConvolveArmorStack(cfg.plates, materialMap);

  // Enforce HEAT constraint: Base Delay is forbidden for shaped charges (auto-coerced to impact)
  const sanitizedFuze: TerminalFuzeMode =
    cfg.sourceMode === 'heat_transposed' && cfg.fuzeMode === 'base_delay'
      ? 'impact'
      : cfg.fuzeMode;
  const standoffM = Math.max(0, Math.min(10, Number(cfg.impactStandoffM) || 0));

  // 1. Obtain initial penetrator
  let initialPen: PenetratorSnapshot | null = null;
  let errorCode: string | undefined;

  if (cfg.sourceMode === 'heat_transposed') {
    // First evaluate base HEAT kinematics, then apply extra Impact Standoff as additional jet flight time dt
    const baseHeat = simulateShapedCharge(design, geom, mass, materialMap, heatCfg);
    if (!baseHeat.valid || !baseHeat.penetrator) {
      errorCode = baseHeat.errorCode ?? 'err_heat_none';
    } else if (sanitizedFuze === 'impact' && standoffM > 0.001) {
      const tipMmPerUs = Math.max(1.0, baseHeat.jetTipVelMs / 1000);
      const extraUs = (standoffM * 1000) / tipMmPerUs;
      const shiftedHeat = simulateShapedCharge(design, geom, mass, materialMap, {
        ...heatCfg,
        timeUs: Math.min(baseHeat.tMaxUs, heatCfg.timeUs + extraUs),
      });
      const activePen = shiftedHeat.valid && shiftedHeat.penetrator ? shiftedHeat.penetrator : baseHeat.penetrator;
      // If standoff pushes beyond tMaxUs, apply additional over-standoff dispersion decay
      const excessUs = Math.max(0, heatCfg.timeUs + extraUs - baseHeat.tMaxUs);
      const extraDecay =
        baseHeat.regime === 'efp' ? 1.0 : Math.max(0.15, Math.exp(-excessUs / 120));
      initialPen = penetratorFromHeat({
        ...activePen,
        coherence: activePen.coherence * extraDecay,
      });
    } else {
      initialPen = penetratorFromHeat(baseHeat.penetrator);
    }
  } else {
    initialPen = extractKineticPenetrator(design, geom, mass, materialMap, cfg.impactVelocityMs);
    if (!initialPen) errorCode = 'err_sim_l1_blocked';
  }

  if (!initialPen || errorCode) {
    const dummyPen: PenetratorSnapshot = {
      regime: 'ap_full',
      lengthMm: 10,
      diameterMm: 10,
      massKg: 0.1,
      velocityMs: 100,
      densityGcm3: 7.85,
      strengthMPa: 500,
      ductilityPct: 10,
      coherence: 1,
      hasApCap: false,
      yawDeg: 0,
    };
    const dummyKe = simulateKePenetration(dummyPen, stack, cfg.sourceMode);
    return {
      valid: false,
      errorCode: errorCode ?? 'err_sim_l1_blocked',
      sourceMode: cfg.sourceMode,
      fuzeMode: sanitizedFuze,
      detonationLocation: 'none',
      stopSymbol: 'none',
      impactStandoffM: standoffM,
      frontReflectedKPa: 0,
      stack,
      ke: dummyKe,
      he: null,
      sankeySlices: [],
      allFragments: [],
      exitFans: [],
      frontFans: [],
      defeatedArmor: false,
      hasCabinDamage: false,
      cabinOverpressureKPa: 0,
    };
  }

  const hasExplosive = mass.explosiveMassKg > 1e-6 && mass.tntEquivalentKg > 1e-6;
  const effectiveFuze: TerminalFuzeMode = hasExplosive ? sanitizedFuze : 'none';

  // Total metallic LOS thickness of armor stack (for contact HE breach/spall checks)
  const totalMetalThicknessMm = stack.layers
    .filter((l) => !l.isVoid && l.density >= 3.5)
    .reduce((sum, l) => sum + l.thicknessMm, 0);

  // 2. Impact Fuze on pure Kinetic HE round (detonates in front of Plate 0, no monolithic KE penetration)
  if (effectiveFuze === 'impact' && cfg.sourceMode === 'kinetic') {
    const heRes = simulateHeBlast(design, geom, mass, materialMap, {
      detonationVelocityMs: cfg.impactVelocityMs,
      maxRadiusM: 20,
    });
    const keDummy = simulateKePenetration(initialPen, stack, 'kinetic');
    const allFragments: FragmentGroup[] = [...heRes.fragments];
    const frontFans: ExitFanSegment[] = [];
    const exitFans: ExitFanSegment[] = [];
    const sankeySlices: LayerSankeySlice[] = [];

    const totalHePhi = Math.max(1, heRes.fragments.reduce((s, f) => s + fragGroupPhi(f), 0));
    // Compute real-time fragment penetration & rigid-wall reflected overpressure at standoffM
    const frontReflectedKPa =
      standoffM > 0.02 && heRes.valid
        ? reflectedOverpressureKPa(
            incidentOverpressureKPa(standoffM / Math.cbrt(Math.max(1e-4, heRes.tntEquivalentKg))),
          )
        : heRes.valid
          ? 9999
          : 0;

    let maxFragPenAtStandoff = 0;
    const tierSpreadMul = { fine: 1.14, medium: 1.0, heavy: 0.8 } as const;
    for (const fg of heRes.fragments) {
      const penAtDist = fragmentRhaPenMm(
        fg.meanMassG,
        fg.forwardVelMs,
        fg.densityGcm3,
        fg.strengthMPa,
        standoffM,
      );
      if (penAtDist > maxFragPenAtStandoff) maxFragPenAtStandoff = penAtDist;
      const kind =
        fg.tier === 'heavy' ? 'he_heavy' : fg.tier === 'medium' ? 'he_medium' : 'he_fine';
      const phiShare = fragGroupPhi(fg) / totalHePhi;
      frontFans.push({
        kind,
        halfAngleDeg: Math.max(14, Math.min(82, fg.sprayAngleDeg * tierSpreadMul[fg.tier])),
        reachNorm: Math.max(0.28, Math.min(1.0, 0.28 + phiShare * 1.4)),
        phiShare,
        label: `${fg.count}× ${fg.meanMassG.toFixed(1)}g`,
        rhaPenMm: penAtDist,
        count: fg.count,
        meanMassG: fg.meanMassG,
        velocityMs: fg.forwardVelMs,
        sourceName: `HE (${fg.tier})`,
      });
    }

    // Contact or close-airblast HE breach / rear-face spall check
    let defeatedArmor = false;
    let hasCabinDamage = false;
    let cabinOverpressureKPa = 0;

    if (heRes.valid) {
      // Standoff attenuates effective blast breach rapidly (contact = 1.0, 1m = ~0.25)
      const blastAtten = standoffM < 0.05 ? 1.0 : Math.min(0.6, Math.sqrt(frontReflectedKPa / 4500));
      const effBreachMm = heRes.contactBreachRhaMm * blastAtten;
      const effSpallMm = heRes.contactSpallRhaMm * blastAtten;

      if (totalMetalThicknessMm <= effBreachMm || maxFragPenAtStandoff >= totalMetalThicknessMm) {
        defeatedArmor = true;
        hasCabinDamage = true;
        cabinOverpressureKPa = standoffM < 0.05 ? 180 : Math.min(120, frontReflectedKPa * 0.25);
      } else if (totalMetalThicknessMm <= effSpallMm) {
        hasCabinDamage = true;
        cabinOverpressureKPa = standoffM < 0.05 ? 25 : Math.min(20, frontReflectedKPa * 0.05);
      }

      const lastSolid = [...stack.layers].reverse().find((l) => !l.isVoid);
      if (hasCabinDamage && lastSolid && lastSolid.density >= 4.0 && lastSolid.ductility >= 6) {
        const spall = buildSpallGroup(
          lastSolid.materialName,
          lastSolid.materialId,
          lastSolid.density,
          lastSolid.strength,
          lastSolid.thicknessMm,
          heRes.gurneyVelMs * Math.max(0.35, blastAtten),
          defeatedArmor ? 1.0 : 0.65,
        );
        allFragments.push(spall);
        exitFans.push({
          kind: 'armor_spall',
          halfAngleDeg: 30,
          reachNorm: defeatedArmor ? 0.82 : 0.55,
          phiShare: 0.45,
          label: `${spall.count}× spall`,
          rhaPenMm: spall.rhaPen0mMm,
          count: spall.count,
          meanMassG: spall.meanMassG,
          velocityMs: spall.forwardVelMs,
          sourceName: spall.materialName,
        });
      }
    }

    // Build Sankey slices showing HE fragments interacting with Plate 0 (using real standoffM penetration)
    const maxFragPen = maxFragPenAtStandoff;
    let curHePhi = totalHePhi * Math.max(0.15, Math.exp(-0.22 * standoffM));
    for (const l of stack.layers) {
      if (l.isVoid) {
        sankeySlices.push({
          layerIndex: l.index,
          isVoid: true,
          mainInPhi: 0,
          mainOutPhi: 0,
          shatterInPhi: 0,
          shatterOutPhi: 0,
          spallInPhi: 0,
          spallOutPhi: 0,
          heInPhi: curHePhi,
          heOutPhi: curHePhi,
          depthFrac: 1,
          outcome: 'traversed_gap',
          triggeredShatter: false,
          triggeredSpall: false,
        });
        continue;
      }
      const losT = l.thicknessMm / Math.max(0.2, Math.cos((l.obliquityDeg * Math.PI) / 180));
      const breachedByBlast = standoffM < 0.05 && defeatedArmor;
      const penFrac = breachedByBlast ? 1 : Math.min(1, maxFragPen / Math.max(1, losT));
      const outPhi = breachedByBlast ? curHePhi * 0.45 : penFrac >= 1 ? curHePhi * 0.35 : 0;
      sankeySlices.push({
        layerIndex: l.index,
        isVoid: false,
        mainInPhi: 0,
        mainOutPhi: 0,
        shatterInPhi: 0,
        shatterOutPhi: 0,
        spallInPhi: 0,
        spallOutPhi: 0,
        heInPhi: curHePhi,
        heOutPhi: outPhi,
        depthFrac: penFrac,
        outcome: outPhi > 0 ? 'penetrated' : 'stopped',
        triggeredShatter: false,
        triggeredSpall: false,
      });
      curHePhi = outPhi;
      if (curHePhi <= 0) break;
    }

    return {
      valid: true,
      sourceMode: cfg.sourceMode,
      fuzeMode: effectiveFuze,
      detonationLocation: standoffM < 0.05 ? 'front_contact' : 'front_air',
      stopSymbol: 'none',
      impactStandoffM: standoffM,
      frontReflectedKPa,
      stack,
      ke: keDummy,
      he: heRes,
      sankeySlices,
      allFragments,
      exitFans,
      frontFans,
      defeatedArmor,
      hasCabinDamage,
      cabinOverpressureKPa,
    };
  }

  // 3. Standard KE (or HEAT transposed) penetration through armor stack with Shatter & Spall
  const keRes = simulateKePenetration(initialPen, stack, cfg.sourceMode);
  const allFragments: FragmentGroup[] = [];
  const sankeySlices: LayerSankeySlice[] = [];
  const exitFans: ExitFanSegment[] = [];
  const frontFans: ExitFanSegment[] = [];

  const phi0 = Math.max(1e-6, penPhi(initialPen));
  let shatterActive = false;
  let shatterPhiCarry = 0;
  let spallPhiCarry = 0;
  let lastCabinSpall: FragmentGroup | null = null;
  let lastShatterGroup: FragmentGroup | null = null;

  for (const node of keRes.primaryPath) {
    const layer = stack.layers[node.layerIndex];
    const nextLayer = getFormattedLayerAt(stack.layers, node.layerIndex + 1);
    const mainIn = penPhi(node.stateIn);
    const mainOut = penPhi(node.stateOut);
    const depthFrac =
      node.effectiveThicknessMm > 0
        ? Math.max(0, Math.min(1, node.depthPenetratedMm / node.effectiveThicknessMm))
        : 1;

    if (node.isVoid) {
      // Spaced Void gap: if shattered, chunks disperse & lose coherence; carry spall across gap
      const shOut = shatterPhiCarry * (shatterActive ? 0.62 : 1.0);
      sankeySlices.push({
        layerIndex: node.layerIndex,
        isVoid: true,
        mainInPhi: shatterActive ? mainIn * 0.55 : mainIn,
        mainOutPhi: shatterActive ? mainOut * 0.55 : mainOut,
        shatterInPhi: shatterPhiCarry,
        shatterOutPhi: shOut,
        spallInPhi: spallPhiCarry,
        spallOutPhi: spallPhiCarry * 0.9,
        heInPhi: 0,
        heOutPhi: 0,
        depthFrac: 1,
        outcome: 'traversed_gap',
        triggeredShatter: false,
        triggeredSpall: false,
      });
      shatterPhiCarry = shOut;
      spallPhiCarry *= 0.9;
      continue;
    }

    // Check Shatter trigger on this solid plate (brittle uncapped AP/rod vs hard/oblique plate)
    let triggeredShatter = false;
    if (
      !shatterActive &&
      (node.stateIn.regime === 'ap_full' || node.stateIn.regime === 'long_rod') &&
      !node.stateIn.hasApCap &&
      node.stateIn.ductilityPct <= 13 &&
      node.outcome === 'penetrated' &&
      ((layer.strength >= 800 && node.stateIn.velocityMs >= 750) || layer.obliquityDeg >= 42)
    ) {
      shatterActive = true;
      triggeredShatter = true;
      const shCount = 5;
      const shMassKg = node.stateOut ? node.stateOut.massKg * 0.45 : node.stateIn.massKg * 0.35;
      const shVel = node.stateOut ? node.stateOut.velocityMs * 0.92 : node.stateIn.velocityMs * 0.5;
      const shGroup: FragmentGroup = {
        source: 'shatter',
        tier: 'heavy',
        count: shCount,
        meanMassG: (shMassKg * 1000) / shCount,
        totalMassKg: shMassKg,
        materialId: 'Shatter_Core',
        materialName: 'Shattered Penetrator',
        densityGcm3: node.stateIn.densityGcm3,
        strengthMPa: node.stateIn.strengthMPa,
        gurneyVelMs: shVel * 0.18,
        sprayVelMs: shVel,
        forwardVelMs: shVel,
        sprayAngleDeg: 13,
        rhaPen0mMm: Math.max(4, keRes.rhaRef0Mm * 0.28),
        rhaPen5mMm: Math.max(3, keRes.rhaRef0Mm * 0.24),
      };
      lastShatterGroup = shGroup;
      allFragments.push(shGroup);
      shatterPhiCarry = mainOut * 0.42;
    }

    // Check Rear-Face Armor Spall whenever nextLayer is Void (internal gap OR cabin layer[n])
    // Skip lethal spall on brittle ceramic (ductility <= 5% -> harmless dust)
    let triggeredSpall = false;
    const isMetallicDuctile = layer.density >= 4.0 && layer.ductility >= 6;
    const spallIntensity =
      node.outcome === 'penetrated' ? 1.0 : depthFrac >= 0.65 ? 0.55 : 0;

    if (nextLayer.isVoid && isMetallicDuctile && spallIntensity > 0) {
      triggeredSpall = true;
      const spall = buildSpallGroup(
        layer.materialName,
        layer.materialId,
        layer.density,
        layer.strength,
        layer.thicknessMm,
        node.stateIn.velocityMs,
        spallIntensity,
      );
      allFragments.push(spall);
      const spPhi = Math.min(phi0 * 0.32, fragGroupPhi(spall));
      spallPhiCarry = spPhi;
      if (node.layerIndex === stack.layers.length - 1) {
        lastCabinSpall = spall;
      }
    } else {
      // Previous internal-gap spall is absorbed by this solid backing plate!
      spallPhiCarry = 0;
    }

    const shIn = shatterPhiCarry;
    const shOut = node.outcome === 'penetrated' ? shatterPhiCarry * 0.72 : 0;

    sankeySlices.push({
      layerIndex: node.layerIndex,
      isVoid: false,
      mainInPhi: shatterActive && !triggeredShatter ? mainIn * 0.58 : mainIn,
      mainOutPhi: shatterActive ? mainOut * 0.58 : mainOut,
      shatterInPhi: triggeredShatter ? 0 : shIn,
      shatterOutPhi: triggeredShatter ? shatterPhiCarry : shOut,
      spallInPhi: triggeredSpall ? 0 : spallPhiCarry,
      spallOutPhi: triggeredSpall ? spallPhiCarry : 0,
      heInPhi: 0,
      heOutPhi: 0,
      depthFrac,
      outcome: node.outcome,
      triggeredShatter,
      triggeredSpall,
    });
    if (!triggeredShatter) shatterPhiCarry = shOut;
  }

  // 4. Build Behind-Armor Exit Fans & Evaluate Base-Delay / HEAT HE Detonation
  let heRes: HeBlastResult | null = null;
  let detonationLocation: FuzeDetonationLocation = 'none';
  let cabinOverpressureKPa = 0;

  if (keRes.defeatedAll) {
    const lastNode = keRes.primaryPath[keRes.primaryPath.length - 1];
    const resMainPhi = penPhi(lastNode?.stateOut ?? null);
    exitFans.push({
      kind: 'main',
      halfAngleDeg: 3.5,
      reachNorm: Math.max(0.32, Math.min(1.0, resMainPhi / phi0)),
      phiShare: resMainPhi / phi0,
      label: `${Math.round(keRes.residualVelocityMs)} m/s`,
      rhaPenMm: keRes.rhaRef0Mm * (resMainPhi / phi0),
      count: 1,
      meanMassG: (lastNode?.stateOut?.massKg ?? 0) * 1000,
      velocityMs: keRes.residualVelocityMs,
      sourceName: 'Main Penetrator',
    });
    if (lastShatterGroup && shatterPhiCarry > 0) {
      exitFans.push({
        kind: 'shatter',
        halfAngleDeg: 14,
        reachNorm: Math.max(0.3, Math.min(0.88, 0.25 + (shatterPhiCarry / phi0) * 1.1)),
        phiShare: shatterPhiCarry / phi0,
        label: `${lastShatterGroup.count}× shatter`,
        rhaPenMm: lastShatterGroup.rhaPen0mMm,
        count: lastShatterGroup.count,
        meanMassG: lastShatterGroup.meanMassG,
        velocityMs: lastShatterGroup.forwardVelMs,
        sourceName: 'Shattered Core',
      });
    }
  }

  if (lastCabinSpall) {
    const spShare = Math.min(0.45, fragGroupPhi(lastCabinSpall) / phi0);
    exitFans.push({
      kind: 'armor_spall',
      halfAngleDeg: 28,
      reachNorm: Math.max(0.35, Math.min(0.82, 0.3 + spShare * 1.1)),
      phiShare: spShare,
      label: `${lastCabinSpall.count}× spall`,
      rhaPenMm: lastCabinSpall.rhaPen0mMm,
      count: lastCabinSpall.count,
      meanMassG: lastCabinSpall.meanMassG,
      velocityMs: lastCabinSpall.forwardVelMs,
      sourceName: lastCabinSpall.materialName,
    });
  }

  // Base-Delay Fuze (APHE) or HEAT front HE
  if (effectiveFuze === 'base_delay' && hasExplosive) {
    if (keRes.defeatedAll) {
      // Detonates inside the cabin behind armor!
      detonationLocation = 'behind_armor';
      heRes = simulateHeBlast(design, geom, mass, materialMap, {
        detonationVelocityMs: Math.round(keRes.residualVelocityMs),
        maxRadiusM: 15,
      });
      cabinOverpressureKPa = heRes.valid ? Math.min(800, 140 * Math.cbrt(heRes.tntEquivalentKg)) : 0;
      if (heRes.valid) {
        const tierSpreadMul = { fine: 1.14, medium: 1.0, heavy: 0.8 } as const;
        const maxFgPhi = Math.max(1e-6, ...heRes.fragments.map((f) => fragGroupPhi(f)));
        for (const fg of heRes.fragments) {
          allFragments.push(fg);
          const kind =
            fg.tier === 'heavy' ? 'he_heavy' : fg.tier === 'medium' ? 'he_medium' : 'he_fine';
          const fgPhi = fragGroupPhi(fg);
          exitFans.push({
            kind,
            halfAngleDeg: Math.max(16, Math.min(80, fg.sprayAngleDeg * tierSpreadMul[fg.tier])),
            // Radius proportional to total destructive potential of this tier
            reachNorm: Math.max(0.32, Math.min(0.96, 0.3 + (fgPhi / maxFgPhi) * 0.64)),
            phiShare: Math.min(0.6, fgPhi / phi0),
            label: `${fg.count}× ${fg.meanMassG.toFixed(1)}g`,
            rhaPenMm: fg.rhaPen0mMm,
            count: fg.count,
            meanMassG: fg.meanMassG,
            velocityMs: fg.forwardVelMs,
            sourceName: `HE (${fg.tier})`,
          });
        }
      }
    } else {
      // Stopped inside armor: confiscate KE, check remaining unbroken thickness behind stop point
      heRes = simulateHeBlast(design, geom, mass, materialMap, {
        detonationVelocityMs: 0,
        maxRadiusM: 15,
      });
      const remainingSolidMm = Math.max(0, totalMetalThicknessMm - keRes.totalSolidPenetratedMm);
      if (heRes.valid && remainingSolidMm <= heRes.contactSpallRhaMm) {
        detonationLocation = 'inside_spalled_rear';
        cabinOverpressureKPa = Math.round(35 * (1 - remainingSolidMm / Math.max(1, heRes.contactSpallRhaMm)));
        const lastSolid = [...stack.layers].reverse().find((l) => !l.isVoid);
        if (lastSolid && lastSolid.density >= 4.0 && lastSolid.ductility >= 6 && !lastCabinSpall) {
          const sp = buildSpallGroup(
            lastSolid.materialName,
            lastSolid.materialId,
            lastSolid.density,
            lastSolid.strength,
            lastSolid.thicknessMm,
            heRes.gurneyVelMs,
            0.7,
          );
          allFragments.push(sp);
          exitFans.push({
            kind: 'armor_spall',
            halfAngleDeg: 30,
            reachNorm: 0.58,
            phiShare: 0.3,
            label: `${sp.count}× spall`,
            rhaPenMm: sp.rhaPen0mMm,
            count: sp.count,
            meanMassG: sp.meanMassG,
            velocityMs: sp.forwardVelMs,
            sourceName: sp.materialName,
          });
        }
      } else {
        detonationLocation = 'inside_vented_out';
        cabinOverpressureKPa = 0;
      }
    }
  } else if (cfg.sourceMode === 'heat_transposed' && hasExplosive) {
    // HEAT charge also produces exterior HE blast on front face
    detonationLocation = 'front_contact';
    heRes = simulateHeBlast(design, geom, mass, materialMap, {
      detonationVelocityMs: heatCfg.warheadVelocityMs,
      maxRadiusM: 15,
    });
  }

  const hasCabinDamage = keRes.defeatedAll || exitFans.length > 0 || cabinOverpressureKPa > 5;

  // Determine exact in-armor stop symbol for clear visual differentiation
  let stopSymbol: StopSymbolKind = 'none';
  if (!keRes.defeatedAll && keRes.finalOutcome !== 'ricochet') {
    if (detonationLocation === 'inside_spalled_rear') {
      stopSymbol = 'detonated_spall';
    } else if (detonationLocation === 'inside_vented_out') {
      stopSymbol = 'detonated_vent';
    } else if (keRes.finalOutcome === 'shattered' || shatterActive) {
      stopSymbol = 'shattered';
    } else {
      stopSymbol = 'stopped';
    }
  }

  return {
    valid: true,
    sourceMode: cfg.sourceMode,
    fuzeMode: effectiveFuze,
    detonationLocation,
    stopSymbol,
    impactStandoffM: standoffM,
    frontReflectedKPa: 0,
    stack,
    ke: keRes,
    he: heRes,
    sankeySlices,
    allFragments,
    exitFans,
    frontFans,
    defeatedArmor: keRes.defeatedAll,
    hasCabinDamage,
    cabinOverpressureKPa,
  };
}
