import {
  shapedChargeOuterRadiusAt,
  solidLayerRadiusAt,
  type ComputedGeometry,
} from '../geometry';
import type { MassProperties } from '../mass';
import { VOID_MATERIAL_ID } from '../materials';
import type { AmmoDesign, Material } from '../types';

export interface HeConfig {
  /** Shell velocity at detonation (integer m/s, 0 = static burst) */
  detonationVelocityMs: number;
  /** Max plot radius for blast & fragment visualization (integer m, 5..60) */
  maxRadiusM: number;
}

export type FragmentSource = 'he_casing' | 'armor_spall' | 'shatter';
export type FragmentTier = 'fine' | 'medium' | 'heavy';

/**
 * Unified fragment group data contract shared across HE casing fragmentation,
 * future armor rear-spall, and AP shatter branches.
 */
export interface FragmentGroup {
  source: FragmentSource;
  tier: FragmentTier;
  count: number;
  meanMassG: number;
  totalMassKg: number;
  materialId: string;
  materialName: string;
  densityGcm3: number;
  strengthMPa: number;
  /** Radial Gurney ejection velocity in shell frame (m/s) */
  gurneyVelMs: number;
  /** Resultant speed of lateral spray after vector addition with shell velocity (m/s) */
  sprayVelMs: number;
  /** Resultant speed of forward-45° cone fragments (m/s) */
  forwardVelMs: number;
  /** Mean spray angle from forward axis (deg; 90° when static, sweeps forward when v_shell > 0) */
  sprayAngleDeg: number;
  /** Equivalent compact-fragment RHA penetration at 0 m (mm) */
  rhaPen0mMm: number;
  /** Equivalent compact-fragment RHA penetration at 5 m after air drag (mm) */
  rhaPen5mMm: number;
}

export interface BlastSample {
  distanceM: number;
  scaledZ: number; // m / kg^(1/3)
  incidentKPa: number; // free-air incident overpressure P_so
  reflectedKPa: number; // rigid-wall normal reflected overpressure P_r
}

export interface HeBlastResult {
  valid: boolean;
  errorCode?: 'err_he_no_explosive' | 'err_sim_l1_blocked';
  detonationVelocityMs: number;
  maxRadiusM: number;

  // Charge & enclosing casing metrics (HEAT charges counted as pure HE)
  explosiveMassKg: number;
  tntEquivalentKg: number;
  casingMassKg: number;
  chargeToCaseRatio: number; // C / M
  meanWallThicknessMm: number;
  casingMaterialName: string;
  avgDetonationVelKmS: number;

  // Fragmentation outputs
  gurneyVelMs: number;
  sprayAngleDeg: number;
  totalFragmentCount: number;
  fragments: FragmentGroup[];

  // Air blast & contact air-solid interface outputs
  radius100kPaM: number; // heavy structural / light armor
  radius35kPaM: number; // severe / lethal exposed
  radius10kPaM: number; // glass / suppressive
  contactBreachRhaMm: number; // contact HE overpressure breach RHA eq
  contactSpallRhaMm: number; // contact HE rear-spall threshold RHA eq
  blastSamples: BlastSample[];
}

const P0_KPA = 101.325;

export function clampHeConfig(cfg: HeConfig): HeConfig {
  return {
    detonationVelocityMs: Math.max(0, Math.min(2500, Math.round(cfg.detonationVelocityMs || 0))),
    maxRadiusM: Math.max(5, Math.min(60, Math.round(cfg.maxRadiusM || 20))),
  };
}

/**
 * Kinney-Graham free-air incident blast overpressure P_so (kPa) vs scaled distance Z (m/kg^(1/3)).
 */
export function incidentOverpressureKPa(z: number): number {
  const Z = Math.max(0.08, z);
  const num = 808 * (1 + Math.pow(Z / 4.5, 2));
  const den =
    Math.sqrt(1 + Math.pow(Z / 0.048, 2)) *
    Math.sqrt(1 + Math.pow(Z / 0.32, 2)) *
    Math.sqrt(1 + Math.pow(Z / 1.35, 2));
  return P0_KPA * (num / den);
}

/** Rankine-Hugoniot normal reflected overpressure P_r (kPa) at a rigid solid wall. */
export function reflectedOverpressureKPa(pSo: number): number {
  return 2 * pSo * ((7 * P0_KPA + 4 * pSo) / (7 * P0_KPA + pSo));
}

/** Bisection solver for distance R (m) where incident overpressure equals targetKPa. */
function findOverpressureRadiusM(tntKg: number, targetKPa: number): number {
  if (tntKg <= 1e-6) return 0;
  const wCube = Math.cbrt(tntKg);
  let lo = 0.05;
  let hi = 120 * wCube;
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) * 0.5;
    if (incidentOverpressureKPa(mid / wCube) > targetKPa) lo = mid;
    else hi = mid;
  }
  return (lo + hi) * 0.5;
}

/**
 * Simplified compact-chunk (L/D ~ 1) RHA penetration (mm) for fragments,
 * accounting for blunt-body aerodynamic deceleration over distance distM.
 */
export function fragmentRhaPenMm(
  massG: number,
  v0Ms: number,
  densityGcm3: number,
  strengthMPa: number,
  distM: number,
): number {
  if (massG <= 0.02 || v0Ms <= 30 || densityGcm3 <= 0.5) return 0;
  const massKg = massG / 1000;
  // Equivalent sphere diameter (m)
  const volM3 = massKg / (densityGcm3 * 1000);
  const diamM = Math.cbrt((6 * volM3) / Math.PI);
  const areaM2 = (Math.PI * diamM * diamM) / 4;
  // Blunt chunk Cd ~ 1.15 in sea-level air (rho = 1.225 kg/m^3)
  const kDrag = (0.5 * 1.225 * 1.15 * areaM2) / massKg;
  const vAtDist = v0Ms * Math.exp(-kDrag * Math.max(0, distM));
  if (vAtDist < 60) return 0;

  const diamMm = diamM * 1000;
  const rhoFactor = Math.pow(densityGcm3 / 7.85, 0.35);
  const strFactor = Math.pow(Math.max(150, Math.min(1400, strengthMPa)) / 900, 0.18);
  // Compact chunk Thor / De Marre calibration
  return (
    44 *
    Math.pow(massKg, 0.45) *
    Math.pow(vAtDist / 1000, 1.42) *
    Math.pow(Math.max(1.5, diamMm) / 10, -0.55) *
    rhoFactor *
    strFactor
  );
}

/**
 * Computes HE Blast Overpressure (air + rigid wall reflection + contact breach/spall)
 * and 3-bin analytic Mott Fragmentation with velocity-vector forward cone sweep.
 */
export function simulateHeBlast(
  _design: AmmoDesign,
  geom: ComputedGeometry,
  mass: MassProperties,
  materialMap: Map<string, Material>,
  rawCfg: HeConfig,
): HeBlastResult {
  const cfg = clampHeConfig(rawCfg);

  const makeInvalid = (errorCode: NonNullable<HeBlastResult['errorCode']>): HeBlastResult => ({
    valid: false,
    errorCode,
    detonationVelocityMs: cfg.detonationVelocityMs,
    maxRadiusM: cfg.maxRadiusM,
    explosiveMassKg: 0,
    tntEquivalentKg: 0,
    casingMassKg: 0,
    chargeToCaseRatio: 0,
    meanWallThicknessMm: 0,
    casingMaterialName: '—',
    avgDetonationVelKmS: 0,
    gurneyVelMs: 0,
    sprayAngleDeg: 90,
    totalFragmentCount: 0,
    fragments: [],
    radius100kPaM: 0,
    radius35kPaM: 0,
    radius10kPaM: 0,
    contactBreachRhaMm: 0,
    contactSpallRhaMm: 0,
    blastSamples: [],
  });

  const hasL1Error =
    geom.diagnostics.some((d) => d.severity === 'error') ||
    mass.l1Diagnostics.some((d) => d.severity === 'error');
  if (hasL1Error) return makeInvalid('err_sim_l1_blocked');

  if (mass.explosiveMassKg <= 1e-6 || mass.tntEquivalentKg <= 1e-6) {
    return makeInvalid('err_he_no_explosive');
  }

  // 1. 1D Axial slice extraction of explosive charge & enclosing solid casing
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

  let expMassSum = 0;
  let expTntSum = 0;
  let expVdetSum = 0;
  let casingMassKg = 0;
  let wallThickSum = 0;
  let wallSamples = 0;
  const casingMatMass = new Map<string, number>();

  if (Number.isFinite(zStart) && Number.isFinite(zEnd) && zEnd > zStart) {
    const SLICES = 120;
    const dz = (zEnd - zStart) / SLICES;

    for (let s = 0; s < SLICES; s++) {
      const z = zStart + (s + 0.5) * dz;
      const regions: { r: number; matId: string }[] = [];
      for (const wl of geom.warheadLayers) {
        if (wl.layer.discarding) continue;
        if (wl.kind === 'solid') {
          const r = solidLayerRadiusAt(wl.layer, z);
          if (r > 0) regions.push({ r, matId: wl.layer.material });
        } else {
          // HEAT charge treated as pure HE (user spec #6)
          const rC = shapedChargeOuterRadiusAt(wl.layer, z);
          if (rC > 0) regions.push({ r: rC, matId: wl.layer.chargeMaterial });
        }
      }
      if (regions.length === 0) continue;

      const radii = [0, ...regions.map((reg) => reg.r)].sort((a, b) => a - b);
      let sliceHasHe = false;
      let sliceOuterR = 0;
      let sliceHeOuterR = 0;
      const sliceSolidRings: { dMass: number; matId: string }[] = [];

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

        const dVol = Math.PI * (r1 * r1 - r0 * r0) * dz;
        const dMass = dVol * mat.density * 1e-6;
        if (r1 > sliceOuterR) sliceOuterR = r1;

        if (mat.tntEquivalent > 0) {
          sliceHasHe = true;
          if (r1 > sliceHeOuterR) sliceHeOuterR = r1;
          expMassSum += dMass;
          expTntSum += dMass * mat.tntEquivalent;
          expVdetSum += dMass * Math.max(4.0, mat.detonationVelocity || 6.9);
        } else {
          sliceSolidRings.push({ dMass, matId });
        }
      }

      if (sliceHasHe) {
        for (const sr of sliceSolidRings) {
          casingMassKg += sr.dMass;
          casingMatMass.set(sr.matId, (casingMatMass.get(sr.matId) ?? 0) + sr.dMass);
        }
        if (sliceOuterR > sliceHeOuterR + 0.2) {
          wallThickSum += sliceOuterR - sliceHeOuterR;
          wallSamples += 1;
        }
      }
    }
  }

  const explosiveMassKg = expMassSum > 1e-6 ? expMassSum : mass.explosiveMassKg;
  const tntEquivalentKg = expTntSum > 1e-6 ? expTntSum : mass.tntEquivalentKg;
  const avgDetVelKmS = expMassSum > 1e-6 ? expVdetSum / expMassSum : 6.9;
  const avgTntEq = tntEquivalentKg / Math.max(1e-6, explosiveMassKg);

  // Dominant enclosing casing material
  let domMatId = '';
  let domMass = 0;
  for (const [mid, mkg] of casingMatMass.entries()) {
    if (mkg > domMass) {
      domMass = mkg;
      domMatId = mid;
    }
  }
  const caseMat = domMatId ? materialMap.get(domMatId) : undefined;
  const meanWallThicknessMm = wallSamples > 0 ? wallThickSum / wallSamples : 0;
  const chargeToCaseRatio = casingMassKg > 1e-6 ? explosiveMassKg / casingMassKg : 0;

  // 2. Gurney Cylinder Velocity & 3-Bin Analytic Mott Fragmentation
  const gurneyConstMs = Math.max(1200, Math.min(3400, 330 * avgDetVelKmS * Math.sqrt(avgTntEq)));
  const gurneyVelMs =
    casingMassKg > 1e-4
      ? gurneyConstMs / Math.sqrt(casingMassKg / explosiveMassKg + 0.5)
      : 0;

  const vShell = cfg.detonationVelocityMs;
  const sprayAngleDeg =
    gurneyVelMs > 1 ? (Math.atan2(gurneyVelMs, vShell) * 180) / Math.PI : 90;

  const fragments: FragmentGroup[] = [];
  let totalFragmentCount = 0;

  if (casingMassKg > 0.005 && caseMat && gurneyVelMs > 30) {
    const calMm = Math.max(15, mass.flightMaxDiameterMm);
    const effWall = Math.max(1.5, meanWallThicknessMm || calMm * 0.08);
    // Mott characteristic fragment mass m0 (grams)
    const m0G = Math.max(
      0.35,
      Math.min(
        65,
        0.18 *
          Math.pow(effWall, 1.35) *
          Math.pow(calMm / 75, 0.45) *
          (0.65 + 0.025 * Math.max(1, caseMat.ductility)),
      ),
    );

    const sprayVelMs = Math.hypot(gurneyVelMs, vShell);
    const cos45 = Math.SQRT1_2;
    const forwardVelMs = Math.hypot(gurneyVelMs * cos45 + vShell, gurneyVelMs * cos45);

    const bins: { tier: FragmentTier; massShare: number; massScale: number; velMul: number }[] = [
      { tier: 'fine', massShare: 0.22, massScale: 0.35, velMul: 1.08 },
      { tier: 'medium', massShare: 0.48, massScale: 1.0, velMul: 1.0 },
      { tier: 'heavy', massShare: 0.3, massScale: 2.8, velMul: 0.88 },
    ];

    for (const b of bins) {
      const binMassKg = casingMassKg * b.massShare;
      const meanMassG = Math.max(0.1, m0G * b.massScale);
      const count = Math.max(1, Math.round((binMassKg * 1000) / meanMassG));
      const gV = gurneyVelMs * b.velMul;
      const sV = sprayVelMs * b.velMul;
      const fV = forwardVelMs * b.velMul;
      totalFragmentCount += count;

      fragments.push({
        source: 'he_casing',
        tier: b.tier,
        count,
        meanMassG,
        totalMassKg: binMassKg,
        materialId: caseMat.id,
        materialName: caseMat.name,
        densityGcm3: caseMat.density,
        strengthMPa: caseMat.strength,
        gurneyVelMs: gV,
        sprayVelMs: sV,
        forwardVelMs: fV,
        sprayAngleDeg,
        rhaPen0mMm: fragmentRhaPenMm(meanMassG, fV, caseMat.density, caseMat.strength, 0),
        rhaPen5mMm: fragmentRhaPenMm(meanMassG, fV, caseMat.density, caseMat.strength, 5),
      });
    }
  }

  // 3. Air Blast Overpressure Curve & Contact Air-Solid Breach/Spall
  const wCube = Math.cbrt(tntEquivalentKg);
  const blastSamples: BlastSample[] = [];
  const N = 80;
  const rStart = Math.max(0.4, cfg.maxRadiusM * 0.03);
  for (let i = 0; i <= N; i++) {
    const rM = rStart + (i / N) * (cfg.maxRadiusM - rStart);
    const z = rM / wCube;
    const pSo = incidentOverpressureKPa(z);
    const pRef = reflectedOverpressureKPa(pSo);
    blastSamples.push({
      distanceM: rM,
      scaledZ: z,
      incidentKPa: pSo,
      reflectedKPa: pRef,
    });
  }

  const radius100kPaM = findOverpressureRadiusM(tntEquivalentKg, 100);
  const radius35kPaM = findOverpressureRadiusM(tntEquivalentKg, 35);
  const radius10kPaM = findOverpressureRadiusM(tntEquivalentKg, 10);

  // Empirical contact blast armor breach & rear-spall threshold (RHA mm)
  const contactBreachRhaMm = 22 * Math.pow(tntEquivalentKg, 0.42);
  const contactSpallRhaMm = contactBreachRhaMm * 1.45;

  return {
    valid: true,
    detonationVelocityMs: cfg.detonationVelocityMs,
    maxRadiusM: cfg.maxRadiusM,
    explosiveMassKg,
    tntEquivalentKg,
    casingMassKg,
    chargeToCaseRatio,
    meanWallThicknessMm,
    casingMaterialName: caseMat?.name ?? '—',
    avgDetonationVelKmS: avgDetVelKmS,
    gurneyVelMs,
    sprayAngleDeg,
    totalFragmentCount,
    fragments,
    radius100kPaM,
    radius35kPaM,
    radius10kPaM,
    contactBreachRhaMm,
    contactSpallRhaMm,
    blastSamples,
  };
}
