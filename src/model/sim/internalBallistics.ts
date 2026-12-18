import type { ComputedGeometry } from '../geometry';
import type { MassProperties } from '../mass';
import type { AmmoDesign, Material } from '../types';

export interface GunConfig {
  /** Barrel travel length in calibers (integer >= 5) */
  barrelCalibers: number;
  /** Rifling twist rate in calibers per turn (integer >= 0; 0 = smoothbore) */
  twistCalibers: number;
  /** Number of rifling grooves for visual projection (integer 2..12) */
  grooveCount: number;
}

export interface BoreSample {
  tMs: number;
  xM: number;
  pBreechMPa: number;
  pBaseMPa: number;
  vMs: number;
  accelG: number;
  burnFrac: number;
}

export interface RocketSample {
  tS: number;
  vMs: number;
  accelG: number;
  thrustKN: number;
}

export interface RocketStageSummary {
  stageIndex: number; // 1-based index in propulsion array
  propMassKg: number;
  burnTimeS: number;
  ispS: number;
  thrustKN: number;
  deltaVMs: number;
  vAfterMs: number;
}

export interface InternalBallisticsResult {
  valid: boolean;
  errorReason?: string;
  mode: 'gun' | 'hybrid' | 'pure_rocket';
  caliberMm: number;
  barrelLengthM: number;
  twistCalibers: number;
  isSmoothbore: boolean;

  // Mass breakdown relevant to launch
  inBoreMassKg: number;
  flightMassKg: number;
  gunPropellantMassKg: number;
  rocketPropellantMassKg: number;

  // Gun bore outputs
  muzzleVelocityMs: number;
  muzzleEnergyMJ: number;
  flightMuzzleEnergyMJ: number;
  peakBreechPressureMPa: number;
  peakPressureAtM: number;
  peakPressureAtMs: number;
  peakAccelG: number;
  boreTimeMs: number;
  burnoutFrac: number;
  burnoutTravelM: number | null;
  spinRpm: number;
  spinRadS: number;
  riflingLossKJ: number;
  riflingLossPct: number;
  recoilImpulseKNs: number;
  boreSamples: BoreSample[];

  // Rocket outputs (if any)
  rocketStages: RocketStageSummary[];
  peakVelocityMs: number;
  peakFlightEnergyMJ: number;
  totalRocketBurnS: number;
  rocketSamples: RocketSample[];
}

const G0 = 9.80665;
const ROCKET_BORE_RATIO = 0.28;
const GAMMA = 1.25;
const COVOLUME = 0.001; // m^3 / kg
const PACKING_RATIO = 0.55; // solid grain volume / chamber volume
const HEAT_EFFICIENCY = 0.88; // ~12% thermal loss to barrel walls
const IMPETUS_BASE_J_KG = 0.88e6; // effective impetus per unit tntEquivalent
const GYRO_K = 0.5; // polar moment factor I_x = 0.5 * k * m * R^2

export function clampGunConfig(cfg: GunConfig): GunConfig {
  return {
    barrelCalibers: Math.max(5, Math.min(150, Math.round(cfg.barrelCalibers || 48))),
    twistCalibers: Math.max(0, Math.min(120, Math.round(cfg.twistCalibers || 0))),
    grooveCount: Math.max(2, Math.min(12, Math.round(cfg.grooveCount || 6))),
  };
}

/**
 * Computes internal ballistics for gun propellant (Noble-Abel + Lagrange ODE)
 * and/or rocket booster/sustainer stages (Tsiolkovsky).
 */
export function simulateInternalBallistics(
  _design: AmmoDesign,
  geom: ComputedGeometry,
  mass: MassProperties,
  materialMap: Map<string, Material>,
  rawGun: GunConfig,
): InternalBallisticsResult {
  const gun = clampGunConfig(rawGun);
  const caliberMm = geom.summary.warheadMaxDiameter;
  const dM = caliberMm / 1000;
  const barrelLengthM = gun.barrelCalibers * dM;
  const isSmoothbore = gun.twistCalibers === 0;

  const makeInvalid = (reason: string): InternalBallisticsResult => ({
    valid: false,
    errorReason: reason,
    mode: 'gun',
    caliberMm,
    barrelLengthM,
    twistCalibers: gun.twistCalibers,
    isSmoothbore,
    inBoreMassKg: 0,
    flightMassKg: mass.flightMassKg,
    gunPropellantMassKg: 0,
    rocketPropellantMassKg: 0,
    muzzleVelocityMs: 0,
    muzzleEnergyMJ: 0,
    flightMuzzleEnergyMJ: 0,
    peakBreechPressureMPa: 0,
    peakPressureAtM: 0,
    peakPressureAtMs: 0,
    peakAccelG: 0,
    boreTimeMs: 0,
    burnoutFrac: 0,
    burnoutTravelM: null,
    spinRpm: 0,
    spinRadS: 0,
    riflingLossKJ: 0,
    riflingLossPct: 0,
    recoilImpulseKNs: 0,
    boreSamples: [],
    rocketStages: [],
    peakVelocityMs: 0,
    peakFlightEnergyMJ: 0,
    totalRocketBurnS: 0,
    rocketSamples: [],
  });

  const hasL1Error =
    geom.diagnostics.some((d) => d.severity === 'error') ||
    mass.l1Diagnostics.some((d) => d.severity === 'error');
  if (hasL1Error) {
    return makeInvalid('err_sim_l1_blocked');
  }
  if (caliberMm <= 0 || mass.warheadMassKg <= 1e-9) {
    return makeInvalid('err_sim_zero_caliber');
  }

  // Separate gun propellant stages and rocket stages
  let gunPropMassKg = 0;
  let gunPropVolM3 = 0;
  let gunPropEnergySum = 0;
  let gunPropDensitySum = 0;

  const rocketStageInfos: {
    stageIndex: number;
    massKg: number;
    burnTimeS: number;
    tntEq: number;
  }[] = [];

  for (const ps of geom.propulsionStages) {
    const mat = materialMap.get(ps.stage.material);
    const density = mat && !mat.isVoid ? Math.max(0, mat.density) : 0;
    const tntEq = mat ? Math.max(0.05, mat.tntEquivalent) : 0.85;
    if (ps.radius <= 0 || ps.zFront <= ps.zRear || density <= 0) continue;

    const lenMm = ps.zFront - ps.zRear;
    let volMm3 = 0;
    if (ps.renderMode === 'cased' && ps.casedProfile && ps.casedProfile.length >= 2) {
      for (let i = 1; i < ps.casedProfile.length; i++) {
        const a = ps.casedProfile[i - 1];
        const b = ps.casedProfile[i];
        const h = b.z - a.z;
        if (h <= 0) continue;
        volMm3 += (Math.PI * h * (a.r * a.r + a.r * b.r + b.r * b.r)) / 3;
      }
    } else if (ps.renderMode === 'rocket') {
      volMm3 = Math.PI * ps.radius * ps.radius * (1 - ROCKET_BORE_RATIO * ROCKET_BORE_RATIO) * lenMm;
    } else {
      volMm3 = Math.PI * ps.radius * ps.radius * lenMm;
    }

    const stageMassKg = volMm3 * density * 1e-6;
    if (ps.stage.type === 'propellant') {
      gunPropMassKg += stageMassKg;
      gunPropVolM3 += volMm3 * 1e-9;
      gunPropEnergySum += stageMassKg * tntEq;
      gunPropDensitySum += stageMassKg * (density * 1000);
    } else {
      rocketStageInfos.push({
        stageIndex: ps.index + 1,
        massKg: stageMassKg,
        burnTimeS: Math.max(0.01, ps.stage.burnTime ?? 1.0),
        tntEq,
      });
    }
  }

  const rocketPropMassKg = rocketStageInfos.reduce((s, r) => s + r.massKg, 0);
  const inBoreMassKg = mass.warheadMassKg + rocketPropMassKg;
  const mode: InternalBallisticsResult['mode'] =
    gunPropMassKg > 1e-6
      ? rocketStageInfos.length > 0
        ? 'hybrid'
        : 'gun'
      : 'pure_rocket';

  // --- Phase 1: Gun Bore Simulation (Noble-Abel + Lagrange) ---
  let muzzleVelocityMs = 0;
  let peakBreechPressureMPa = 0;
  let peakPressureAtM = 0;
  let peakPressureAtMs = 0;
  let peakAccelG = 0;
  let boreTimeMs = 0;
  let burnoutFrac = 0;
  let burnoutTravelM: number | null = null;
  let riflingLossJ = 0;
  const boreSamples: BoreSample[] = [];

  if (gunPropMassKg > 1e-6) {
    const boreArea = (Math.PI * dM * dM) / 4;
    const avgTntEq = gunPropEnergySum / gunPropMassKg;
    const rhoP = gunPropDensitySum / gunPropMassKg; // kg/m^3
    const fEff = IMPETUS_BASE_J_KG * avgTntEq * HEAT_EFFICIENCY;
    const v0Chamber = Math.max(gunPropVolM3 / PACKING_RATIO, gunPropMassKg * COVOLUME * 1.4);

    // Rifling inertia & friction loss (zero for smoothbore)
    const rotInertiaFactor = isSmoothbore
      ? 0
      : 0.5 * GYRO_K * Math.pow(Math.PI / gun.twistCalibers, 2);
    const riflingFrictionFrac = isSmoothbore
      ? 0
      : Math.min(0.45, 0.14 * (Math.PI / gun.twistCalibers) * (1 + Math.PI / gun.twistCalibers));
    const mEff = inBoreMassKg * (1 + rotInertiaFactor) + gunPropMassKg / 3;
    const lagrangeRatio = gunPropMassKg / (3 * inBoreMassKg);

    // Burn rate coefficient scaled inversely with caliber (thicker web for larger guns)
    const burnAlpha = 0.82;
    const refCaliberM = 0.075;
    const burnRateCoeff = (135 * (refCaliberM / Math.max(0.015, dM))) / Math.pow(250e6, burnAlpha);

    // Integrate in time until projectile exits barrel
    const maxSteps = 2500;
    const dt = Math.max(2e-6, Math.min(2.5e-5, (barrelLengthM / 600) / 500));
    let t = 0;
    let x = 0;
    let v = 0;
    let z = 0.02; // primer ignition fraction
    let workLossJ = 0;

    const recordSample = (pBreech: number, pBase: number, aMs2: number) => {
      boreSamples.push({
        tMs: t * 1000,
        xM: x,
        pBreechMPa: pBreech / 1e6,
        pBaseMPa: pBase / 1e6,
        vMs: v,
        accelG: aMs2 / G0,
        burnFrac: z,
      });
    };

    const sampleStride = 8;
    for (let step = 0; step < maxSteps; step++) {
      const vTot = v0Chamber + boreArea * x;
      const vSolid = (gunPropMassKg * (1 - z)) / rhoP;
      const vGasCov = COVOLUME * gunPropMassKg * z;
      const vFree = Math.max(v0Chamber * 0.12, vTot - vSolid - vGasCov);

      const eChem = (fEff * gunPropMassKg * z) / (GAMMA - 1);
      const eKin = 0.5 * mEff * v * v + workLossJ;
      const uGas = Math.max(0, eChem - eKin);
      const pMean = ((GAMMA - 1) * uGas) / vFree;

      const pBase = pMean / (1 + lagrangeRatio);
      const pBreech = pBase * (1 + (gunPropMassKg / (2 * inBoreMassKg)));

      const fBase = pBase * boreArea;
      const fRifling = fBase * riflingFrictionFrac;
      const aMs2 = (fBase - fRifling) / mEff;

      if (pBreech / 1e6 > peakBreechPressureMPa) {
        peakBreechPressureMPa = pBreech / 1e6;
        peakPressureAtM = x;
        peakPressureAtMs = t * 1000;
      }
      if (aMs2 / G0 > peakAccelG) {
        peakAccelG = aMs2 / G0;
      }

      if (step === 0 || step % sampleStride === 0) {
        recordSample(pBreech, pBase, aMs2);
      }

      // Advance state (semi-implicit Euler)
      const dx = v * dt + 0.5 * aMs2 * dt * dt;
      workLossJ += fRifling * Math.max(0, dx);
      v += aMs2 * dt;
      x += dx;
      t += dt;

      if (z < 1) {
        const dz = burnRateCoeff * Math.pow(Math.max(1e5, pMean), burnAlpha) * dt;
        z = Math.min(1, z + dz);
        if (z >= 1 && burnoutTravelM === null) {
          burnoutTravelM = x;
        }
      }

      if (x >= barrelLengthM) {
        recordSample(pBreech, pBase, aMs2);
        break;
      }
    }

    muzzleVelocityMs = v;
    boreTimeMs = t * 1000;
    burnoutFrac = z;
    // Total rifling energy cost = friction work + rotational KE
    const rotKE = 0.5 * inBoreMassKg * rotInertiaFactor * v * v;
    riflingLossJ = workLossJ + rotKE;
  }

  const spinRadS = isSmoothbore ? 0 : (2 * Math.PI * muzzleVelocityMs) / (gun.twistCalibers * dM);
  const spinRpm = (spinRadS * 60) / (2 * Math.PI);
  const muzzleEnergyMJ = (0.5 * inBoreMassKg * muzzleVelocityMs * muzzleVelocityMs) / 1e6;
  const flightMuzzleEnergyMJ = (0.5 * mass.flightMassKg * muzzleVelocityMs * muzzleVelocityMs) / 1e6;
  const totalIdealJ = 0.5 * inBoreMassKg * muzzleVelocityMs * muzzleVelocityMs + riflingLossJ;
  const riflingLossPct = totalIdealJ > 1 ? (riflingLossJ / totalIdealJ) * 100 : 0;

  // Recoil impulse (projectile + after-effect gas momentum; ~0 for pure recoilless rocket)
  const recoilImpulseKNs =
    mode === 'pure_rocket'
      ? 0
      : ((inBoreMassKg + 1.25 * gunPropMassKg) * muzzleVelocityMs) / 1000;

  // --- Phase 2: Rocket Booster / Sustainer Stages (Breech -> Warhead order) ---
  const rocketStages: RocketStageSummary[] = [];
  const rocketSamples: RocketSample[] = [];
  let currentV = muzzleVelocityMs;
  let totalRocketBurnS = 0;

  if (rocketStageInfos.length > 0) {
    // Burn rearmost stage first (reverse order of Warhead -> Breech array)
    const burnOrder = [...rocketStageInfos].reverse();
    let remainingRocketMass = rocketPropMassKg;
    let tAccum = 0;
    let pureRocketX = 0;
    let pureRocketExitV: number | null = null;

    for (const st of burnOrder) {
      const ispS = 220 * Math.sqrt(st.tntEq);
      const ve = ispS * G0;
      const mDot = st.massKg / st.burnTimeS;
      const thrustN = mDot * ve;
      const mStart = mass.flightMassKg + remainingRocketMass;
      const mEnd = Math.max(mass.flightMassKg, mStart - st.massKg);
      const deltaV = mEnd > 1e-6 ? ve * Math.log(mStart / mEnd) : 0;

      const subSteps = 32;
      const subDt = st.burnTimeS / subSteps;
      for (let i = 0; i <= subSteps; i++) {
        const frac = i / subSteps;
        const mNow = mStart - st.massKg * frac;
        const vNow = currentV + (mNow > 1e-6 ? ve * Math.log(mStart / mNow) : 0);
        const aNowG = thrustN / (Math.max(1e-6, mNow) * G0);

        if (aNowG > peakAccelG && mode === 'pure_rocket') {
          peakAccelG = aNowG;
        }
        if (i > 0 && mode === 'pure_rocket') {
          pureRocketX += vNow * subDt;
          if (pureRocketExitV === null && pureRocketX >= barrelLengthM) {
            pureRocketExitV = vNow;
          }
        }
        if (i === 0 && rocketSamples.length > 0) continue;
        rocketSamples.push({
          tS: tAccum + frac * st.burnTimeS,
          vMs: vNow,
          accelG: aNowG,
          thrustKN: thrustN / 1000,
        });
      }

      currentV += deltaV;
      remainingRocketMass = Math.max(0, remainingRocketMass - st.massKg);
      tAccum += st.burnTimeS;

      rocketStages.push({
        stageIndex: st.stageIndex,
        propMassKg: st.massKg,
        burnTimeS: st.burnTimeS,
        ispS,
        thrustKN: thrustN / 1000,
        deltaVMs: deltaV,
        vAfterMs: currentV,
      });
    }

    totalRocketBurnS = tAccum;
    if (mode === 'pure_rocket') {
      muzzleVelocityMs = pureRocketExitV ?? currentV;
    }
  }

  const peakVelocityMs = Math.max(muzzleVelocityMs, currentV);
  const peakFlightEnergyMJ = (0.5 * mass.flightMassKg * peakVelocityMs * peakVelocityMs) / 1e6;

  return {
    valid: true,
    mode,
    caliberMm,
    barrelLengthM,
    twistCalibers: gun.twistCalibers,
    isSmoothbore,
    inBoreMassKg,
    flightMassKg: mass.flightMassKg,
    gunPropellantMassKg: gunPropMassKg,
    rocketPropellantMassKg: rocketPropMassKg,
    muzzleVelocityMs,
    muzzleEnergyMJ,
    flightMuzzleEnergyMJ,
    peakBreechPressureMPa,
    peakPressureAtM,
    peakPressureAtMs,
    peakAccelG,
    boreTimeMs,
    burnoutFrac,
    burnoutTravelM,
    spinRpm,
    spinRadS,
    riflingLossKJ: riflingLossJ / 1000,
    riflingLossPct,
    recoilImpulseKNs,
    boreSamples,
    rocketStages,
    peakVelocityMs,
    peakFlightEnergyMJ,
    totalRocketBurnS,
    rocketSamples,
  };
}
