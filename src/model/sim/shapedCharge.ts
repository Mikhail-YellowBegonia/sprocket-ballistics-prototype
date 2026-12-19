import type { ComputedGeometry, ProfilePoint } from '../geometry';
import type { MassProperties } from '../mass';
import type { AmmoDesign, Material } from '../types';

export interface HeatConfig {
  /** Observation time after detonation initiation (integer microseconds, snapped to step T = 5 us) */
  timeUs: number;
  /** Manual warhead impact velocity (m/s, default 272 m/s = 0.8 Mach sea level; used for EFP & slug) */
  warheadVelocityMs: number;
}

export interface HeatTimeSlice {
  timeUs: number;
  /** Warhead-frame axial tip position (mm) */
  zTipMm: number;
  /** Warhead-frame axial tail position (mm) */
  zTailMm: number;
  /** Total geometric span of jet/EFP (mm) */
  spanLengthMm: number;
  /** Effective coherent penetrator length for Spoke 4 (mm) */
  effectiveLengthMm: number;
  /** Volume-conserved effective diameter (mm) */
  effectiveDiameterMm: number;
  /** Standoff from warhead nose tip (mm; can be negative while still inside standoff cavity) */
  standoffFromNoseMm: number;
  /** Standoff from liner mouth in calibers (CD = multiples of liner diameter) */
  standoffCD: number;
  /** Coherence factor in (0, 1]; 1.0 before breakup, decays after breakup */
  coherence: number;
  particulated: boolean;
  particleCount: number;
  /** Rear slug center position (mm, null for EFP) */
  slugZMm: number | null;
  slugLengthMm: number;
  slugDiameterMm: number;
}

export type ShapedChargeRegime = 'jet' | 'jpc' | 'efp';

/** Transposed Virtual KE Penetrator contract passed to Spoke 4 (KE Penetration). */
export interface VirtualKePenetrator {
  regime: ShapedChargeRegime;
  timeUs: number;
  lengthMm: number;
  diameterMm: number;
  massKg: number;
  velocityMs: number;
  densityGcm3: number;
  coherence: number;
  standoffCD: number;
  residualHeTntKg: number;
}

export interface HeatTransposerResult {
  valid: boolean;
  errorCode?:
    | 'err_heat_none'
    | 'err_heat_tandem_not_impl'
    | 'err_heat_invalid_mat'
    | 'err_sim_l1_blocked';
  regime: ShapedChargeRegime;
  layerName: string;
  linerMaterialName: string;
  chargeMaterialName: string;
  linerDiameterMm: number;
  linerDepthMm: number;
  linerThicknessMm: number;
  linerShape: number;
  effectiveHalfAngleDeg: number;

  // Masses & Gurney/Birkhoff kinematics
  linerMassKg: number;
  chargeMassKg: number;
  chargeToLinerRatio: number;
  detonationVelKmS: number;
  gurneyVelKmS: number;
  collapseVelKmS: number;
  jetMassKg: number;
  slugMassKg: number;
  jetTipVelMs: number;
  jetTailVelMs: number;
  jetEffVelMs: number; // warhead velocity ignored for jet, included for EFP
  slugEffVelMs: number; // warhead velocity included
  warheadVelocityMs: number;

  // Timing (all in microseconds, step T = 5 us)
  stepTUs: number;
  tFormUs: number;
  tBreakupUs: number | null; // null for EFP
  tMaxUs: number;
  selectedTimeUs: number;

  // Warhead axial reference
  warheadZMin: number;
  warheadZMax: number;
  linerMouthZ: number;

  // Slices & transposed KE output at selectedTimeUs
  slices: HeatTimeSlice[];
  selectedSlice: HeatTimeSlice | null;
  penetrator: VirtualKePenetrator | null;
}

export const HEAT_TIME_STEP_US = 5;
export const DEFAULT_WARHEAD_VEL_MS = 272; // ~0.8 Mach at ISA sea level

function ceilToStep(val: number, step: number): number {
  return Math.ceil(val / step) * step;
}

function snapToStep(val: number, step: number): number {
  return Math.round(val / step) * step;
}

/** Exact revolution volume (mm^3) of a monotonic z profile. */
function profileVolumeMm3(profile: ProfilePoint[]): number {
  let vol = 0;
  for (let i = 1; i < profile.length; i++) {
    const a = profile[i - 1];
    const b = profile[i];
    const h = b.z - a.z;
    if (h <= 1e-9) continue;
    const ra = Math.max(0, a.r);
    const rb = Math.max(0, b.r);
    vol += (Math.PI * h * (ra * ra + ra * rb + rb * rb)) / 3;
  }
  return vol;
}

export function clampHeatConfig(cfg: HeatConfig): HeatConfig {
  return {
    timeUs: Math.max(5, Math.min(500, snapToStep(cfg.timeUs || 80, HEAT_TIME_STEP_US))),
    warheadVelocityMs: Math.max(0, Math.min(2500, Math.round(cfg.warheadVelocityMs ?? DEFAULT_WARHEAD_VEL_MS))),
  };
}

/**
 * Analytic Shaped Charge (HEAT Jet / EFP) Transposer.
 * Evaluates stroboscopic time slices in the warhead's reference frame (tip +z).
 */
export function simulateShapedCharge(
  _design: AmmoDesign,
  geom: ComputedGeometry,
  mass: MassProperties,
  materialMap: Map<string, Material>,
  rawCfg: HeatConfig,
): HeatTransposerResult {
  const cfg = clampHeatConfig(rawCfg);

  const makeInvalid = (
    errorCode: NonNullable<HeatTransposerResult['errorCode']>,
  ): HeatTransposerResult => ({
    valid: false,
    errorCode,
    regime: 'jet',
    layerName: '',
    linerMaterialName: '',
    chargeMaterialName: '',
    linerDiameterMm: 0,
    linerDepthMm: 0,
    linerThicknessMm: 0,
    linerShape: 1,
    effectiveHalfAngleDeg: 0,
    linerMassKg: 0,
    chargeMassKg: 0,
    chargeToLinerRatio: 0,
    detonationVelKmS: 0,
    gurneyVelKmS: 0,
    collapseVelKmS: 0,
    jetMassKg: 0,
    slugMassKg: 0,
    jetTipVelMs: 0,
    jetTailVelMs: 0,
    jetEffVelMs: 0,
    slugEffVelMs: 0,
    warheadVelocityMs: cfg.warheadVelocityMs,
    stepTUs: HEAT_TIME_STEP_US,
    tFormUs: 25,
    tBreakupUs: null,
    tMaxUs: 180,
    selectedTimeUs: cfg.timeUs,
    warheadZMin: 0,
    warheadZMax: 0,
    linerMouthZ: 0,
    slices: [],
    selectedSlice: null,
    penetrator: null,
  });

  const hasL1Error =
    geom.diagnostics.some((d) => d.severity === 'error') ||
    mass.l1Diagnostics.some((d) => d.severity === 'error');
  if (hasL1Error) return makeInvalid('err_sim_l1_blocked');

  const scLayers = geom.warheadLayers.filter((wl) => wl.kind === 'shaped_charge');
  if (scLayers.length === 0) return makeInvalid('err_heat_none');
  if (scLayers.length > 1) return makeInvalid('err_heat_tandem_not_impl');

  const sc = scLayers[0];
  const linerMat = materialMap.get(sc.layer.linerMaterial);
  const chargeMat = materialMap.get(sc.layer.chargeMaterial);
  if (
    !linerMat ||
    linerMat.isVoid ||
    linerMat.density <= 0 ||
    !chargeMat ||
    chargeMat.isVoid ||
    chargeMat.density <= 0 ||
    chargeMat.detonationVelocity <= 0.5 ||
    chargeMat.tntEquivalent <= 0
  ) {
    return makeInvalid('err_heat_invalid_mat');
  }

  // Warhead axial bounds (excluding propulsion)
  let warheadZMin = Infinity;
  let warheadZMax = -Infinity;
  for (const wl of geom.warheadLayers) {
    const prof = wl.kind === 'solid' ? wl.profile : wl.chargeProfile;
    if (prof.length >= 2) {
      warheadZMin = Math.min(warheadZMin, prof[0].z);
      warheadZMax = Math.max(warheadZMax, prof[prof.length - 1].z);
    }
  }
  if (!Number.isFinite(warheadZMin) || !Number.isFinite(warheadZMax)) {
    warheadZMin = 0;
    warheadZMax = sc.zMouth;
  }

  // Exact volumes & masses of liner and explosive charge
  const outerLinerVol = profileVolumeMm3(sc.linerOuterCurve);
  const innerLinerVol =
    sc.linerInnerCurve.length >= 2 ? profileVolumeMm3(sc.linerInnerCurve) : 0;
  const linerVolMm3 = Math.max(1, outerLinerVol - innerLinerVol);
  const totalChargeEnvVol = profileVolumeMm3(sc.chargeProfile);
  const chargeVolMm3 = Math.max(1, totalChargeEnvVol - outerLinerVol);

  const linerMassKg = linerVolMm3 * linerMat.density * 1e-6;
  const chargeMassKg = chargeVolMm3 * chargeMat.density * 1e-6;
  const cmRatio = chargeMassKg / Math.max(1e-6, linerMassKg);

  const D = sc.layer.body.diameter;
  const R = D * 0.5;
  const H = sc.layer.linerDepth;
  const thick = sc.layer.linerThickness;
  const nShape = sc.layer.linerShape;

  // Effective half-cone angle (degrees) accounting for depth/diameter and superellipse shape n
  const geomHalfAngleDeg = (Math.atan2(R, Math.max(1, H)) * 180) / Math.PI;
  const effHalfAngleDeg =
    nShape < 1
      ? Math.max(10, geomHalfAngleDeg * (0.85 + 0.15 * nShape))
      : Math.min(82, geomHalfAngleDeg + (nShape - 1) * 24);
  const alphaRad = (effHalfAngleDeg * Math.PI) / 180;

  const regime: ShapedChargeRegime =
    effHalfAngleDeg >= 64 ? 'efp' : effHalfAngleDeg >= 48 ? 'jpc' : 'jet';

  // Gurney collapse kinematics
  const detVelKmS = chargeMat.detonationVelocity;
  const gurneyKmS = Math.max(0.8, Math.min(4.0, 0.33 * detVelKmS * Math.sqrt(chargeMat.tntEquivalent)));
  const collapseKmS = Math.max(
    0.5,
    Math.min(3.8, gurneyKmS / Math.sqrt(1 / Math.max(0.15, cmRatio) + 0.5)),
  );

  // Formation time t_form (us), rounded up to step T = 5 us (use actual clipped liner span)
  const actualLinerSpanMm = Math.max(1, sc.zMouth - sc.zApex);
  const rawFormUs = actualLinerSpanMm / detVelKmS + R / collapseKmS;
  const tFormUs = Math.max(15, ceilToStep(rawFormUs, HEAT_TIME_STEP_US));

  let jetMassKg = 0;
  let slugMassKg = 0;
  let jetTipKmS = 0;
  let jetTailKmS = 0;
  let jetEffVelMs = 0;
  let slugRelKmS = 0;
  let slugEffVelMs = 0;
  let tBreakupUs: number | null = null;

  if (regime === 'jet') {
    // Simplified PER / Birkhoff dynamic collapse angle
    const deflectRad = 2 * Math.asin(Math.min(0.85, collapseKmS / (2 * detVelKmS)));
    const betaRad = Math.min((78 * Math.PI) / 180, alphaRad + deflectRad);
    const sinHalfB = Math.sin(betaRad * 0.5);
    const jetFrac = Math.max(0.08, Math.min(0.32, 1.45 * sinHalfB * sinHalfB));

    jetMassKg = linerMassKg * jetFrac;
    slugMassKg = linerMassKg - jetMassKg;

    const cotHalfB = 1 / Math.max(0.15, Math.tan(betaRad * 0.5));
    jetTipKmS = Math.max(3.5, Math.min(9.6, collapseKmS * cotHalfB * 0.85));
    jetTailKmS = Math.max(1.5, Math.min(jetTipKmS * 0.45, jetTipKmS * 0.32));
    // Warhead velocity ignored for high-speed HEAT jet
    jetEffVelMs = (0.62 * jetTipKmS + 0.38 * jetTailKmS) * 1000;

    slugRelKmS = Math.max(0.45, Math.min(1.6, collapseKmS * Math.tan(betaRad * 0.5)));
    // Warhead velocity included for slow rear slug
    slugEffVelMs = slugRelKmS * 1000 + cfg.warheadVelocityMs;

    // Breakup time driven by liner ductility, thickness, and caliber
    const duct = Math.max(2, linerMat.ductility);
    const stretchDuration = Math.max(
      35,
      Math.min(185, 26 + 1.85 * duct * Math.pow(thick / 2, 0.35) * Math.pow(D / 75, 0.5)),
    );
    tBreakupUs = ceilToStep(tFormUs + stretchDuration, HEAT_TIME_STEP_US);
  } else if (regime === 'jpc') {
    // JPC / Hemispherical thick stretching rod: high liner mass share, mild velocity gradient, late breakup
    jetMassKg = linerMassKg * 0.62;
    slugMassKg = linerMassKg * 0.22;

    jetTipKmS = Math.max(2.6, Math.min(5.2, collapseKmS * 1.65));
    jetTailKmS = Math.max(1.4, Math.min(jetTipKmS * 0.68, jetTipKmS * 0.54));
    // Moderate velocity: include 50% of warhead velocity
    jetEffVelMs = (0.55 * jetTipKmS + 0.45 * jetTailKmS) * 1000 + 0.5 * cfg.warheadVelocityMs;

    slugRelKmS = Math.max(0.6, Math.min(1.5, collapseKmS * 0.48));
    slugEffVelMs = slugRelKmS * 1000 + cfg.warheadVelocityMs;

    const duct = Math.max(2, linerMat.ductility);
    const stretchDuration = Math.max(
      65,
      Math.min(230, 52 + 2.4 * duct * Math.pow(thick / 2, 0.35) * Math.pow(D / 75, 0.5)),
    );
    tBreakupUs = ceilToStep(tFormUs + stretchDuration, HEAT_TIME_STEP_US);
  } else {
    // EFP regime: compact high-speed folded slug, no breakup, warhead velocity included
    jetMassKg = linerMassKg * 0.85;
    slugMassKg = 0;
    const efpRelKmS = Math.max(1.0, Math.min(3.2, collapseKmS * 0.92));
    jetTipKmS = efpRelKmS * 1.04;
    jetTailKmS = efpRelKmS * 0.96;
    jetEffVelMs = efpRelKmS * 1000 + cfg.warheadVelocityMs;
    slugRelKmS = 0;
    slugEffVelMs = 0;
    tBreakupUs = null;
  }

  // Time window [tFormUs, tMaxUs]
  const rawMaxUs =
    regime !== 'efp' && tBreakupUs !== null
      ? Math.max(tFormUs + 120, tBreakupUs * 1.45)
      : tFormUs + 160;
  const tMaxUs = Math.min(360, ceilToStep(rawMaxUs, HEAT_TIME_STEP_US));
  const selectedTimeUs = Math.max(
    tFormUs,
    Math.min(tMaxUs, snapToStep(cfg.timeUs, HEAT_TIME_STEP_US)),
  );

  // Virtual origin inside liner cone
  const zOrigin = sc.zApex + 0.35 * actualLinerSpanMm;
  const jetVolMm3 = (jetMassKg / linerMat.density) * 1e6;
  const slugVolMm3 = slugMassKg > 0 ? (slugMassKg / linerMat.density) * 1e6 : 0;

  // Precompute breakup length & diameter for jet/JPC particulation
  let breakupSpanMm = 0;
  let breakupDiamMm = 2;
  if (regime !== 'efp' && tBreakupUs !== null) {
    const dtB = Math.max(1, tBreakupUs - tFormUs * 0.45);
    breakupSpanMm = Math.max(8, (jetTipKmS - jetTailKmS) * dtB);
    breakupDiamMm = Math.max(0.8, Math.sqrt((4 * jetVolMm3) / (Math.PI * breakupSpanMm)));
  }

  // Generate fixed-step T = 5 us time slices
  const slices: HeatTimeSlice[] = [];
  for (let tUs = tFormUs; tUs <= tMaxUs; tUs += HEAT_TIME_STEP_US) {
    const dt = Math.max(1, tUs - tFormUs * 0.45);

    if (regime !== 'efp') {
      const zTipMm = zOrigin + jetTipKmS * dt;
      const zTailMm = zOrigin + jetTailKmS * dt;
      const spanLengthMm = Math.max(6, zTipMm - zTailMm);

      const particulated = tBreakupUs !== null && tUs > tBreakupUs;
      let effectiveLengthMm = spanLengthMm;
      let effectiveDiameterMm = Math.max(0.7, Math.sqrt((4 * jetVolMm3) / (Math.PI * spanLengthMm)));
      let coherence = 1.0;
      let particleCount = 1;

      if (particulated && tBreakupUs !== null) {
        const overRatio = (tUs - tBreakupUs) / Math.max(20, tBreakupUs);
        const decayRate = regime === 'jpc' ? 0.35 : 0.65;
        coherence = Math.max(0.25, Math.exp(-decayRate * overRatio));
        effectiveLengthMm = breakupSpanMm * coherence;
        effectiveDiameterMm = breakupDiamMm;
        const maxChunks = regime === 'jpc' ? 6 : 18;
        const minChunks = regime === 'jpc' ? 3 : 6;
        particleCount = Math.max(
          minChunks,
          Math.min(maxChunks, Math.round(breakupSpanMm / (3.4 * breakupDiamMm))),
        );
      }

      const slugZMm = zOrigin + slugRelKmS * dt;
      const slugLengthMm = Math.max(6, actualLinerSpanMm * (regime === 'jpc' ? 0.28 : 0.38));
      const slugDiameterMm =
        slugVolMm3 > 0 ? Math.max(2, Math.sqrt((4 * slugVolMm3) / (Math.PI * slugLengthMm))) : 0;

      slices.push({
        timeUs: tUs,
        zTipMm,
        zTailMm,
        spanLengthMm,
        effectiveLengthMm,
        effectiveDiameterMm,
        standoffFromNoseMm: zTipMm - warheadZMax,
        standoffCD: (zTipMm - sc.zMouth) / Math.max(1, D),
        coherence,
        particulated,
        particleCount,
        slugZMm,
        slugLengthMm,
        slugDiameterMm,
      });
    } else {
      // EFP: compact translating penetrator with mild initial elongation
      const efpCenterZ = zOrigin + ((jetTipKmS + jetTailKmS) * 0.5) * dt;
      const baseLen = Math.max(D * 0.35, Math.min(D * 1.35, D * (0.42 + 0.55 * (H / D))));
      const stretchFactor = 1 + 0.16 * (1 - Math.exp(-dt / 45));
      const spanLengthMm = baseLen * stretchFactor;
      const effectiveDiameterMm = Math.max(
        2,
        Math.sqrt((4 * jetVolMm3) / (Math.PI * spanLengthMm)),
      );
      const zTipMm = efpCenterZ + spanLengthMm * 0.5;
      const zTailMm = efpCenterZ - spanLengthMm * 0.5;

      slices.push({
        timeUs: tUs,
        zTipMm,
        zTailMm,
        spanLengthMm,
        effectiveLengthMm: spanLengthMm,
        effectiveDiameterMm,
        standoffFromNoseMm: zTipMm - warheadZMax,
        standoffCD: (zTipMm - sc.zMouth) / Math.max(1, D),
        coherence: 1.0,
        particulated: false,
        particleCount: 1,
        slugZMm: null,
        slugLengthMm: 0,
        slugDiameterMm: 0,
      });
    }
  }

  const selectedSlice =
    slices.find((s) => s.timeUs === selectedTimeUs) ?? slices[slices.length - 1] ?? null;

  const penetrator: VirtualKePenetrator | null = selectedSlice
    ? {
        regime,
        timeUs: selectedSlice.timeUs,
        lengthMm: selectedSlice.effectiveLengthMm,
        diameterMm: selectedSlice.effectiveDiameterMm,
        massKg: jetMassKg,
        velocityMs: jetEffVelMs,
        densityGcm3: linerMat.density,
        coherence: selectedSlice.coherence,
        standoffCD: selectedSlice.standoffCD,
        residualHeTntKg: Math.max(0, mass.tntEquivalentKg - chargeMassKg * chargeMat.tntEquivalent * 0.35),
      }
    : null;

  return {
    valid: true,
    regime,
    layerName: sc.layer.name,
    linerMaterialName: linerMat.name,
    chargeMaterialName: chargeMat.name,
    linerDiameterMm: D,
    linerDepthMm: H,
    linerThicknessMm: thick,
    linerShape: nShape,
    effectiveHalfAngleDeg: effHalfAngleDeg,
    linerMassKg,
    chargeMassKg,
    chargeToLinerRatio: cmRatio,
    detonationVelKmS: detVelKmS,
    gurneyVelKmS: gurneyKmS,
    collapseVelKmS: collapseKmS,
    jetMassKg,
    slugMassKg,
    jetTipVelMs: jetTipKmS * 1000,
    jetTailVelMs: jetTailKmS * 1000,
    jetEffVelMs,
    slugEffVelMs,
    warheadVelocityMs: cfg.warheadVelocityMs,
    stepTUs: HEAT_TIME_STEP_US,
    tFormUs,
    tBreakupUs,
    tMaxUs,
    selectedTimeUs,
    warheadZMin,
    warheadZMax,
    linerMouthZ: sc.zMouth,
    slices,
    selectedSlice,
    penetrator,
  };
}
