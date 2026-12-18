import {
  shapedChargeOuterRadiusAt,
  solidLayerRadiusAt,
  type ComputedGeometry,
} from '../geometry';
import type { MassProperties } from '../mass';
import type { AmmoDesign, Material } from '../types';
import type { InternalBallisticsResult } from './internalBallistics';

export interface ExternalConfig {
  /** Max horizontal range to integrate (integer m, 200..10000) */
  maxRangeM: number;
}

export interface DragSectionPoint {
  z: number; // mm
  radius: number; // mm
  /** Local drag contribution density (normalized dCd/d(z/L)) */
  totalDensity: number;
  waveDensity: number;
  frictionDensity: number;
  baseDensity: number;
}

export interface StabilityPoint {
  aoaDeg: number; // -15 .. +15
  uAeroJ: number; // Pure aerodynamic potential energy (J)
  uNetJ: number; // Net effective potential energy (Aero + Spin, J)
  mAeroNm: number; // Pure aerodynamic restoring moment (N·m)
  mNetNm: number; // Net effective restoring moment (N·m)
}

export interface FlightSample {
  xM: number;
  tS: number;
  vMs: number;
  mach: number;
  yDropM: number; // <= 0 for downward drop
  fallAngleDeg: number; // >= 0 downward angle
  energyMJ: number;
  trimAoADeg: number;
  rocketBurning: boolean;
}

export interface RangeTableRow {
  rangeM: number;
  vMs: number;
  mach: number;
  dropM: number;
  fallAngleDeg: number;
  timeS: number;
  energyMJ: number;
  trimAoADeg: number;
}

export interface ExternalBallisticsResult {
  valid: boolean;
  errorReason?: string;
  maxRangeM: number;

  // Flying body geometry (warhead non-discarding + rocket stages)
  flyZMin: number;
  flyZMax: number;
  flyLengthMm: number;
  flyRefDiamMm: number;
  flyComZ: number;
  cpZ: number;
  staticMarginCal: number; // (CoM - Cp) / d; >0 = statically stable

  // Drag breakdown at launch/peak Mach
  evalMach: number;
  cdTotal: number;
  cdWave: number;
  cdFriction: number;
  cdBase: number;
  cdFins: number;
  dragProfile: DragSectionPoint[];

  // Unified stability (Aero + Spin)
  cnAlpha: number;
  kAeroNmRad: number;
  kGyroNmRad: number;
  kNetNmRad: number;
  gyroStabilitySg: number | null; // null if statically stable (K_aero >= 0)
  stabilityStatus: 'stable' | 'marginal' | 'unstable';
  stabilityCurve: StabilityPoint[];

  // Trajectory outputs
  peakFlightVelocityMs: number;
  maxTrimAoADeg: number;
  flightSamples: FlightSample[];
  rangeTable: RangeTableRow[];
}

const RHO_AIR = 1.225; // kg/m^3 (ISA sea level)
const SPEED_OF_SOUND = 340.3; // m/s
const G0 = 9.80665;
const MAX_TRIM_RAD = (20 * Math.PI) / 180;

export function clampExternalConfig(cfg: ExternalConfig): ExternalConfig {
  return {
    maxRangeM: Math.max(200, Math.min(10000, Math.round(cfg.maxRangeM || 2000))),
  };
}

/** Outer radius (mm) of the flying body (non-discarding warhead + rocket stages) at axial z. */
function flyingBodyRadiusAt(geom: ComputedGeometry, z: number): number {
  let rMax = 0;
  for (const wl of geom.warheadLayers) {
    if (wl.layer.discarding) continue;
    const r =
      wl.kind === 'solid'
        ? solidLayerRadiusAt(wl.layer, z)
        : shapedChargeOuterRadiusAt(wl.layer, z);
    if (r > rMax) rMax = r;
  }
  for (const ps of geom.propulsionStages) {
    if (ps.renderMode !== 'rocket') continue;
    if (z >= ps.zRear && z <= ps.zFront) {
      if (ps.radius > rMax) rMax = ps.radius;
    }
  }
  return rMax;
}

/** Mach-dependent multipliers for wave and base drag (Hoerner-style transonic rise + supersonic decay). */
function machDragFactors(mach: number): { waveMul: number; baseMul: number } {
  const m = Math.max(0.05, mach);
  if (m < 0.82) {
    return { waveMul: 0.28, baseMul: 0.85 };
  }
  if (m < 1.12) {
    // Smooth transonic drag rise
    const t = (m - 0.82) / 0.3;
    const s = t * t * (3 - 2 * t);
    return {
      waveMul: 0.28 + s * (1.35 - 0.28),
      baseMul: 0.85 + s * (1.32 - 0.85),
    };
  }
  return {
    waveMul: Math.max(0.45, 1.35 / Math.pow(m / 1.12, 0.38)),
    baseMul: Math.max(0.4, 1.32 / Math.pow(m / 1.12, 0.55)),
  };
}

export function simulateExternalBallistics(
  design: AmmoDesign,
  geom: ComputedGeometry,
  mass: MassProperties,
  _materialMap: Map<string, Material>,
  ib: InternalBallisticsResult,
  rawCfg: ExternalConfig,
): ExternalBallisticsResult {
  const cfg = clampExternalConfig(rawCfg);

  const makeInvalid = (reason: string): ExternalBallisticsResult => ({
    valid: false,
    errorReason: reason,
    maxRangeM: cfg.maxRangeM,
    flyZMin: 0,
    flyZMax: 0,
    flyLengthMm: 0,
    flyRefDiamMm: 0,
    flyComZ: 0,
    cpZ: 0,
    staticMarginCal: 0,
    evalMach: 0,
    cdTotal: 0,
    cdWave: 0,
    cdFriction: 0,
    cdBase: 0,
    cdFins: 0,
    dragProfile: [],
    cnAlpha: 0,
    kAeroNmRad: 0,
    kGyroNmRad: 0,
    kNetNmRad: 0,
    gyroStabilitySg: null,
    stabilityStatus: 'unstable',
    stabilityCurve: [],
    peakFlightVelocityMs: 0,
    maxTrimAoADeg: 0,
    flightSamples: [],
    rangeTable: [],
  });

  if (!ib.valid) {
    return makeInvalid(ib.errorReason ?? 'err_sim_l1_blocked');
  }

  // 1. Determine flying body axial bounds (non-discarding warhead + rocket stages)
  let flyZMin = Infinity;
  let flyZMax = -Infinity;
  for (const wl of geom.warheadLayers) {
    if (wl.layer.discarding) continue;
    const prof = wl.kind === 'solid' ? wl.profile : wl.chargeProfile;
    if (prof.length >= 2) {
      flyZMin = Math.min(flyZMin, prof[0].z);
      flyZMax = Math.max(flyZMax, prof[prof.length - 1].z);
    }
  }
  for (const ps of geom.propulsionStages) {
    if (ps.renderMode !== 'rocket') continue;
    flyZMin = Math.min(flyZMin, ps.zRear);
    flyZMax = Math.max(flyZMax, ps.zFront);
  }

  if (!Number.isFinite(flyZMin) || !Number.isFinite(flyZMax) || flyZMax <= flyZMin) {
    return makeInvalid('err_sim_zero_caliber');
  }

  const flyLengthMm = flyZMax - flyZMin;
  const N = 100;
  const dz = flyLengthMm / N;
  const radii: number[] = [];
  let maxR = 0;
  for (let i = 0; i <= N; i++) {
    const z = flyZMin + i * dz;
    const r = flyingBodyRadiusAt(geom, z);
    radii.push(r);
    if (r > maxR) maxR = r;
  }

  if (maxR <= 1e-3) {
    return makeInvalid('err_sim_zero_caliber');
  }

  const flyRefDiamMm = maxR * 2;
  const dRefM = flyRefDiamMm / 1000;
  const sRefM2 = (Math.PI * dRefM * dRefM) / 4;
  const sRefMm2 = Math.PI * maxR * maxR;

  // 2. Combined launch CoM & moments of inertia (include rocket stages if present)
  let flyMass0 = mass.flightMassKg;
  let flyMomentZ = mass.flightMassKg * (mass.flightCoMZ ?? 0);
  let flyIx = mass.flightIxKgM2;
  let flyIyAboutOrigin =
    mass.flightIyKgM2 +
    mass.flightMassKg * Math.pow((mass.flightCoMZ ?? 0) / 1000, 2);

  for (const st of ib.rocketStages) {
    const ps = geom.propulsionStages.find((p) => p.index + 1 === st.stageIndex);
    if (!ps) continue;
    const zMidMm = (ps.zFront + ps.zRear) * 0.5;
    const lenM = (ps.zFront - ps.zRear) / 1000;
    const rM = ps.radius / 1000;
    const rInM = rM * 0.28;
    const m = st.propMassKg;
    flyMass0 += m;
    flyMomentZ += m * zMidMm;
    const ixSt = 0.5 * m * (rM * rM + rInM * rInM);
    const iySt = (m * (3 * (rM * rM + rInM * rInM) + lenM * lenM)) / 12;
    flyIx += ixSt;
    flyIyAboutOrigin += iySt + m * Math.pow(zMidMm / 1000, 2);
  }

  const flyComZ = flyMass0 > 1e-9 ? flyMomentZ / flyMass0 : (flyZMin + flyZMax) * 0.5;
  const flyIy = Math.max(
    flyIx * 0.5,
    flyIyAboutOrigin - flyMass0 * Math.pow(flyComZ / 1000, 2),
  );

  // 3. 1D Axial Aerodynamics: base geometric drag coefficients + Barrowman Cp
  const capMul = design.traits.ballisticCap ? 0.82 : 1.0;
  const cfSkin = 0.0032;
  const baseR = radii[0];
  const cdBaseRef = 0.16 * Math.pow(baseR / maxR, 2);
  const cdFinsRef = design.traits.finStabilized ? 0.055 : 0;

  let cdWaveRef = 0;
  let cdFricRef = 0;
  let cnAlphaBody = 0;
  let cnMomentZ = 0;

  const sliceWaveRaw: number[] = new Array(N).fill(0);
  const sliceFricRaw: number[] = new Array(N).fill(0);

  for (let i = 0; i < N; i++) {
    const r0 = radii[i]; // rear edge of slice
    const r1 = radii[i + 1]; // front edge of slice (toward tip +z)
    const rMid = (r0 + r1) * 0.5;
    const zMid = flyZMin + (i + 0.5) * dz;
    const dr = r1 - r0;

    // Forward-facing nose taper: r1 < r0 (dr < 0)
    if (dr < -1e-4) {
      const slope = -dr / dz;
      const sin2 = (slope * slope) / (1 + slope * slope);
      const dAFront = Math.PI * (r0 * r0 - r1 * r1);
      const dCdW = capMul * 1.6 * sin2 * (dAFront / sRefMm2);
      sliceWaveRaw[i] = dCdW;
      cdWaveRef += dCdW;
    }

    // Wetted skin friction
    const ds = Math.hypot(dz, dr);
    const dSWet = 2 * Math.PI * rMid * ds;
    const dCdF = cfSkin * (dSWet / sRefMm2);
    sliceFricRaw[i] = dCdF;
    cdFricRef += dCdF;

    // Barrowman normal force slope from area change (going nose -> rear = r0 - r1)
    const dAreaRear = Math.PI * (r0 * r0 - r1 * r1);
    if (Math.abs(dAreaRear) > 1e-4) {
      const dCn = 2 * (dAreaRear / sRefMm2);
      cnAlphaBody += dCn;
      cnMomentZ += dCn * zMid;
    }
  }

  // Add supersonic/transonic cylindrical body normal force (centered near mid-body)
  // Prevents boat-tail negative dCn from pushing Cp unrealistically to the very nose tip
  const cnSlender = 0.28 * (flyLengthMm / flyRefDiamMm);
  cnAlphaBody += cnSlender;
  cnMomentZ += cnSlender * (flyZMin + 0.48 * flyLengthMm);

  // Add aft fins if Fin-Stabilized trait is enabled
  let cnAlphaTotal = Math.max(0.5, cnAlphaBody);
  if (design.traits.finStabilized) {
    const cnFin = 4.2;
    const zFin = flyZMin + 0.08 * flyLengthMm;
    cnAlphaTotal += cnFin;
    cnMomentZ += cnFin * zFin;
  }

  const cpZ = cnMomentZ / cnAlphaTotal;
  const staticMarginCal = (flyComZ - cpZ) / flyRefDiamMm;

  const evalCd = (mach: number): { total: number; wave: number; fric: number; base: number; fins: number } => {
    const { waveMul, baseMul } = machDragFactors(mach);
    const wave = cdWaveRef * waveMul;
    const base = cdBaseRef * baseMul;
    const fric = cdFricRef;
    const fins = cdFinsRef * (0.85 + 0.15 * waveMul);
    return { total: wave + fric + base + fins, wave, fric, base, fins };
  };

  // Evaluate Drag-per-Section profile at launch/muzzle Mach
  const evalVel = Math.max(50, ib.muzzleVelocityMs || ib.peakVelocityMs);
  const evalMach = evalVel / SPEED_OF_SOUND;
  const evalFactors = machDragFactors(evalMach);
  const cdAtEval = evalCd(evalMach);

  const baseSpreadSlices = Math.max(2, Math.round(N * 0.05));
  const finSpreadSlices = Math.max(3, Math.round(N * 0.14));
  const dragProfile: DragSectionPoint[] = [];
  for (let i = 0; i < N; i++) {
    const z = flyZMin + (i + 0.5) * dz;
    const r = (radii[i] + radii[i + 1]) * 0.5;
    const waveD = (sliceWaveRaw[i] * evalFactors.waveMul) / (dz / flyLengthMm);
    const fricD = sliceFricRaw[i] / (dz / flyLengthMm);
    const baseShare = i < baseSpreadSlices ? (cdAtEval.base / baseSpreadSlices) / (dz / flyLengthMm) : 0;
    const finShare =
      design.traits.finStabilized && i < finSpreadSlices
        ? (cdAtEval.fins / finSpreadSlices) / (dz / flyLengthMm)
        : 0;
    dragProfile.push({
      z,
      radius: r,
      waveDensity: waveD,
      frictionDensity: fricD,
      baseDensity: baseShare + finShare,
      totalDensity: waveD + fricD + baseShare + finShare,
    });
  }

  // 4. Unified Aero + Spin Stability (Potential Energy U(alpha) & Restoring Moment M(alpha))
  const qEval = 0.5 * RHO_AIR * evalVel * evalVel;
  const leverM = (flyComZ - cpZ) / 1000; // >0 = Cp behind CoM (restoring)
  const kAeroNmRad = qEval * sRefM2 * cnAlphaTotal * leverM;
  const omega = ib.spinRadS;
  const kGyroNmRad = flyIy > 1e-9 ? (flyIx * flyIx * omega * omega) / (4 * flyIy) : 0;
  const kNetNmRad = kAeroNmRad + kGyroNmRad;

  let gyroStabilitySg: number | null = null;
  let stabilityStatus: ExternalBallisticsResult['stabilityStatus'];
  if (kAeroNmRad >= 0) {
    stabilityStatus = staticMarginCal >= 0.25 ? 'stable' : 'marginal';
  } else {
    gyroStabilitySg = kGyroNmRad / Math.abs(kAeroNmRad);
    if (gyroStabilitySg >= 1.3) stabilityStatus = 'stable';
    else if (gyroStabilitySg >= 1.0) stabilityStatus = 'marginal';
    else stabilityStatus = 'unstable';
  }

  const stabilityCurve: StabilityPoint[] = [];
  for (let deg = -15; deg <= 15; deg += 1) {
    const rad = (deg * Math.PI) / 180;
    stabilityCurve.push({
      aoaDeg: deg,
      uAeroJ: 0.5 * kAeroNmRad * rad * rad,
      uNetJ: 0.5 * kNetNmRad * rad * rad,
      mAeroNm: -kAeroNmRad * rad,
      mNetNm: -kNetNmRad * rad,
    });
  }

  // 5. 2D Atmospheric Trajectory Integration (0° elevation, coupling active rocket stages)
  const dt = 0.005;
  const maxTimeS = 60;
  let t = 0;
  let x = 0;
  let y = 0;
  let vx = Math.max(1, ib.muzzleVelocityMs);
  let vy = 0;

  // Build rocket thrust schedule (same burn order as internalBallistics: Rear -> Front)
  const thrustSchedule: { tStart: number; tEnd: number; thrustN: number; mDot: number }[] = [];
  let tCursor = 0;
  for (const st of ib.rocketStages) {
    const tEnd = tCursor + st.burnTimeS;
    thrustSchedule.push({
      tStart: tCursor,
      tEnd,
      thrustN: st.thrustKN * 1000,
      mDot: st.propMassKg / st.burnTimeS,
    });
    tCursor = tEnd;
  }

  let curMass = flyMass0;
  let peakFlightVelocityMs = vx;
  let maxTrimAoADeg = 0;
  const flightSamples: FlightSample[] = [];
  const targetStepM = Math.max(5, cfg.maxRangeM / 180);
  let nextSampleX = 0;

  // Range table milestones
  const baseMilestones = [100, 250, 500, 1000, 1500, 2000, 3000, 5000, 7500, 10000];
  const milestones = baseMilestones.filter((m) => m < cfg.maxRangeM);
  milestones.push(cfg.maxRangeM);
  let nextMilestoneIdx = 0;
  const rangeTable: RangeTableRow[] = [];

  const pushSample = (v: number, trimDeg: number, burning: boolean) => {
    const fallAngleDeg = Math.atan2(-vy, Math.max(1e-3, vx)) * (180 / Math.PI);
    flightSamples.push({
      xM: x,
      tS: t,
      vMs: v,
      mach: v / SPEED_OF_SOUND,
      yDropM: y,
      fallAngleDeg: Math.max(0, fallAngleDeg),
      energyMJ: (0.5 * curMass * v * v) / 1e6,
      trimAoADeg: trimDeg,
      rocketBurning: burning,
    });
  };

  pushSample(vx, 0, thrustSchedule.length > 0);

  while (t < maxTimeS && x < cfg.maxRangeM) {
    const v = Math.hypot(vx, vy);
    if (v < 15 && t > tCursor) break;

    // Active rocket stage?
    let thrustN = 0;
    let mDot = 0;
    let burning = false;
    for (const seg of thrustSchedule) {
      if (t >= seg.tStart && t < seg.tEnd) {
        thrustN = seg.thrustN;
        mDot = seg.mDot;
        burning = true;
        break;
      }
    }

    const mach = v / SPEED_OF_SOUND;
    const q = 0.5 * RHO_AIR * v * v;
    let cd = evalCd(mach).total;

    let ax = 0;
    let ay = -G0;
    let trimDeg = 0;

    if (ib.mode === 'pure_rocket' && burning) {
      // Guided missile level-flight trim during powered burn: T*sin(a) + q*S*Cn*a = m*g
      const denom = Math.max(1, thrustN + q * sRefM2 * cnAlphaTotal);
      const alphaTrim = Math.min(MAX_TRIM_RAD, (curMass * G0) / denom);
      trimDeg = (alphaTrim * 180) / Math.PI;
      if (trimDeg > maxTrimAoADeg) maxTrimAoADeg = trimDeg;

      // Induced drag from trim AoA
      cd += cnAlphaTotal * alphaTrim * alphaTrim;
      const dragN = q * sRefM2 * cd;
      const liftN = thrustN * Math.sin(alphaTrim) + q * sRefM2 * cnAlphaTotal * alphaTrim;
      ax = (thrustN * Math.cos(alphaTrim) - dragN) / Math.max(1e-4, curMass);
      // Zero drop if thrust+lift >= weight; realistic sag if underpowered
      ay = liftN >= curMass * G0 * 0.999 ? 0 : (liftN - curMass * G0) / Math.max(1e-4, curMass);
      if (ay === 0 && vy < 0) vy = 0;
    } else {
      // Ballistic flight (with optional unguided rocket thrust aligned to velocity vector)
      const dragN = q * sRefM2 * cd;
      const ux = v > 1e-4 ? vx / v : 1;
      const uy = v > 1e-4 ? vy / v : 0;
      const netAxialN = thrustN - dragN;
      ax = (netAxialN * ux) / Math.max(1e-4, curMass);
      ay = (netAxialN * uy) / Math.max(1e-4, curMass) - G0;
    }

    vx += ax * dt;
    vy += ay * dt;
    if (vx < 1) break;
    x += vx * dt;
    y += vy * dt;
    t += dt;
    curMass = Math.max(mass.flightMassKg, curMass - mDot * dt);

    const vNew = Math.hypot(vx, vy);
    if (vNew > peakFlightVelocityMs) peakFlightVelocityMs = vNew;

    if (x >= nextSampleX || x >= cfg.maxRangeM) {
      pushSample(vNew, trimDeg, burning);
      nextSampleX = x + targetStepM;
    }

    while (nextMilestoneIdx < milestones.length && x >= milestones[nextMilestoneIdx]) {
      const mRange = milestones[nextMilestoneIdx];
      const fallAngleDeg = Math.max(0, Math.atan2(-vy, Math.max(1e-3, vx)) * (180 / Math.PI));
      rangeTable.push({
        rangeM: mRange,
        vMs: vNew,
        mach: vNew / SPEED_OF_SOUND,
        dropM: y,
        fallAngleDeg,
        timeS: t,
        energyMJ: (0.5 * curMass * vNew * vNew) / 1e6,
        trimAoADeg: trimDeg,
      });
      nextMilestoneIdx += 1;
    }
  }

  return {
    valid: true,
    maxRangeM: cfg.maxRangeM,
    flyZMin,
    flyZMax,
    flyLengthMm,
    flyRefDiamMm,
    flyComZ,
    cpZ,
    staticMarginCal,
    evalMach,
    cdTotal: cdAtEval.total,
    cdWave: cdAtEval.wave,
    cdFriction: cdAtEval.fric,
    cdBase: cdAtEval.base,
    cdFins: cdAtEval.fins,
    dragProfile,
    cnAlpha: cnAlphaTotal,
    kAeroNmRad,
    kGyroNmRad,
    kNetNmRad,
    gyroStabilitySg,
    stabilityStatus,
    stabilityCurve,
    peakFlightVelocityMs,
    maxTrimAoADeg,
    flightSamples,
    rangeTable,
  };
}
