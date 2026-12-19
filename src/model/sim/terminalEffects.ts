import type { ComputedGeometry } from '../geometry';
import type { MassProperties } from '../mass';
import type { AmmoDesign, Material } from '../types';
import {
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
  reachNorm: number; // 0..1 visual radial reach in cabin
  phiShare: number; // relative destructive potential
  label: string;
  rhaPenMm: number;
  count: number;
}

export type FuzeDetonationLocation =
  | 'none'
  | 'front_air'
  | 'front_contact'
  | 'behind_armor'
  | 'inside_spalled_rear'
  | 'inside_vented_out';

export interface TerminalEffectsResult {
  valid: boolean;
  errorCode?: string;
  sourceMode: 'kinetic' | 'heat_transposed';
  fuzeMode: TerminalFuzeMode;
  detonationLocation: FuzeDetonationLocation;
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

  // 1. Obtain initial penetrator
  let initialPen: PenetratorSnapshot | null = null;
  let errorCode: string | undefined;

  if (cfg.sourceMode === 'heat_transposed') {
    const heatRes = simulateShapedCharge(design, geom, mass, materialMap, heatCfg);
    if (!heatRes.valid || !heatRes.penetrator) {
      errorCode = heatRes.errorCode ?? 'err_heat_none';
    } else {
      initialPen = penetratorFromHeat(heatRes.penetrator);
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
      fuzeMode: cfg.fuzeMode,
      detonationLocation: 'none',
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
  const effectiveFuze: TerminalFuzeMode = hasExplosive ? cfg.fuzeMode : 'none';
  const standoffM = Math.max(0, Math.min(10, Number(cfg.impactStandoffM) || 0));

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
    for (const fg of heRes.fragments) {
      const kind =
        fg.tier === 'heavy' ? 'he_heavy' : fg.tier === 'medium' ? 'he_medium' : 'he_fine';
      frontFans.push({
        kind,
        halfAngleDeg: Math.max(15, Math.min(82, fg.sprayAngleDeg)),
        reachNorm: Math.max(0.25, Math.min(1.0, fg.rhaPen0mMm / 18)),
        phiShare: fragGroupPhi(fg) / totalHePhi,
        label: `${fg.count}× ${fg.meanMassG.toFixed(1)}g`,
        rhaPenMm: standoffM > 1 ? fg.rhaPen5mMm : fg.rhaPen0mMm,
        count: fg.count,
      });
    }

    // Contact HE (standoff == 0): check contact blast breach / rear-face spall
    let defeatedArmor = false;
    let hasCabinDamage = false;
    let cabinOverpressureKPa = 0;

    if (standoffM < 0.05 && heRes.valid) {
      if (totalMetalThicknessMm <= heRes.contactBreachRhaMm) {
        defeatedArmor = true;
        hasCabinDamage = true;
        cabinOverpressureKPa = 180;
      } else if (totalMetalThicknessMm <= heRes.contactSpallRhaMm) {
        hasCabinDamage = true;
        cabinOverpressureKPa = 25;
      }

      // Check rear-face spall on final metallic layer
      const lastSolid = [...stack.layers].reverse().find((l) => !l.isVoid);
      if (hasCabinDamage && lastSolid && lastSolid.density >= 4.0 && lastSolid.ductility >= 6) {
        const spall = buildSpallGroup(
          lastSolid.materialName,
          lastSolid.materialId,
          lastSolid.density,
          lastSolid.strength,
          lastSolid.thicknessMm,
          heRes.gurneyVelMs,
          defeatedArmor ? 1.0 : 0.65,
        );
        allFragments.push(spall);
        exitFans.push({
          kind: 'armor_spall',
          halfAngleDeg: 30,
          reachNorm: defeatedArmor ? 0.85 : 0.55,
          phiShare: 0.45,
          label: `${spall.count}× spall`,
          rhaPenMm: spall.rhaPen0mMm,
          count: spall.count,
        });
      }
    }

    // Build Sankey slices showing HE fragments interacting with Plate 0 (single-fragment pen check!)
    const maxFragPen = Math.max(0, ...heRes.fragments.map((f) => (standoffM > 1 ? f.rhaPen5mMm : f.rhaPen0mMm)));
    let curHePhi = totalHePhi;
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
      reachNorm: Math.max(0.25, Math.min(1.0, resMainPhi / phi0)),
      phiShare: resMainPhi / phi0,
      label: `${Math.round(keRes.residualVelocityMs)} m/s`,
      rhaPenMm: keRes.rhaRef0Mm * (resMainPhi / phi0),
      count: 1,
    });
    if (lastShatterGroup && shatterPhiCarry > 0) {
      exitFans.push({
        kind: 'shatter',
        halfAngleDeg: 13,
        reachNorm: Math.max(0.25, Math.min(0.85, shatterPhiCarry / phi0 + 0.25)),
        phiShare: shatterPhiCarry / phi0,
        label: `${lastShatterGroup.count}× shatter`,
        rhaPenMm: lastShatterGroup.rhaPen0mMm,
        count: lastShatterGroup.count,
      });
    }
  }

  if (lastCabinSpall) {
    exitFans.push({
      kind: 'armor_spall',
      halfAngleDeg: 28,
      reachNorm: 0.62,
      phiShare: Math.min(0.35, fragGroupPhi(lastCabinSpall) / phi0),
      label: `${lastCabinSpall.count}× spall`,
      rhaPenMm: lastCabinSpall.rhaPen0mMm,
      count: lastCabinSpall.count,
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
        for (const fg of heRes.fragments) {
          allFragments.push(fg);
          const kind =
            fg.tier === 'heavy' ? 'he_heavy' : fg.tier === 'medium' ? 'he_medium' : 'he_fine';
          exitFans.push({
            kind,
            halfAngleDeg: Math.max(18, Math.min(78, fg.sprayAngleDeg)),
            reachNorm: Math.max(0.3, Math.min(0.95, fg.rhaPen0mMm / 14)),
            phiShare: Math.min(0.45, fragGroupPhi(fg) / phi0),
            label: `${fg.count}× ${fg.meanMassG.toFixed(1)}g`,
            rhaPenMm: fg.rhaPen0mMm,
            count: fg.count,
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
            reachNorm: 0.55,
            phiShare: 0.3,
            label: `${sp.count}× spall`,
            rhaPenMm: sp.rhaPen0mMm,
            count: sp.count,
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

  return {
    valid: true,
    sourceMode: cfg.sourceMode,
    fuzeMode: effectiveFuze,
    detonationLocation,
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
