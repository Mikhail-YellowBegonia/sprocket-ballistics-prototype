import {
  shapedChargeOuterRadiusAt,
  solidLayerRadiusAt,
  type ComputedGeometry,
  type DiagnosticMessage,
  type ProfilePoint,
} from './geometry';
import { VOID_MATERIAL_ID } from './materials';
import type { AmmoDesign, Material } from './types';

export interface MassProperties {
  totalMassKg: number;
  warheadMassKg: number;
  flightMassKg: number;
  propulsionMassKg: number;
  explosiveMassKg: number;
  tntEquivalentKg: number;
  totalCoMZ: number | null; // mm from z = 0
  warheadCoMZ: number | null; // mm from z = 0
  flightCoMZ: number | null; // mm from z = 0
  flightLengthMm: number;
  flightMaxDiameterMm: number;
  flightAspectRatio: number; // L / D
  /** Flight polar moment of inertia I_x (kg·m^2) about symmetry axis */
  flightIxKgM2: number;
  /** Flight transverse moment of inertia I_y (kg·m^2) about CoM */
  flightIyKgM2: number;
  perMaterialMassKg: Record<string, number>;
  l1Diagnostics: DiagnosticMessage[];
}

const ROCKET_BORE_RATIO = 0.28;
const SLICE_COUNT = 240;

/** Interpolates radius r at axial coordinate z along a z-monotonic curve. */
function interpCurveR(curve: ProfilePoint[], z: number): number {
  if (curve.length < 2) return 0;
  if (z < curve[0].z || z > curve[curve.length - 1].z) return 0;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if (z >= a.z && z <= b.z) {
      const dz = b.z - a.z;
      if (dz <= 1e-9) return Math.max(a.r, b.r);
      const t = (z - a.z) / dz;
      return a.r + t * (b.r - a.r);
    }
  }
  return 0;
}

/** Exact volume (mm^3) and axial moment (mm^4) of a revolution profile with monotonic z. */
function integrateProfileVolume(profile: ProfilePoint[]): { volMm3: number; momentZ: number } {
  let volMm3 = 0;
  let momentZ = 0;
  for (let i = 1; i < profile.length; i++) {
    const a = profile[i - 1];
    const b = profile[i];
    const h = b.z - a.z;
    if (h <= 1e-9) continue;
    const ra = Math.max(0, a.r);
    const rb = Math.max(0, b.r);
    const rSum = ra * ra + ra * rb + rb * rb;
    if (rSum <= 1e-9) continue;
    const dV = (Math.PI * h * rSum) / 3;
    const zc = a.z + (h * (ra * ra + 2 * ra * rb + 3 * rb * rb)) / (4 * rSum);
    volMm3 += dV;
    momentZ += dV * zc;
  }
  return { volMm3, momentZ };
}

export function computeMassProperties(
  _design: AmmoDesign,
  geom: ComputedGeometry,
  materialMap: Map<string, Material>,
): MassProperties {
  const l1Diagnostics: DiagnosticMessage[] = [];
  const perMaterialMassKg: Record<string, number> = {};

  const addMatMass = (matId: string, kg: number) => {
    if (kg <= 0) return;
    perMaterialMassKg[matId] = (perMaterialMassKg[matId] ?? 0) + kg;
  };

  const getMat = (id: string): Material | undefined => materialMap.get(id);

  // 1. Warhead 1D axial slicing
  let warheadMassKg = 0;
  let warheadMomentZ = 0;
  let flightMassKg = 0;
  let flightMomentZ = 0;
  let explosiveMassKg = 0;
  let tntEquivalentKg = 0;

  let flightMinZ = Infinity;
  let flightMaxZ = -Infinity;
  let flightMaxR = 0;
  let flightIxMm2Kg = 0; // sum of 0.5 * dm * (r0^2 + r1^2) in kg·mm^2
  let flightIz2Mm2Kg = 0; // sum of dm * z^2 in kg·mm^2 (for parallel axis theorem)

  // Determine axial integration bounds over enabled warhead layers
  let zStart = Infinity;
  let zEnd = -Infinity;
  for (const wl of geom.warheadLayers) {
    if (wl.kind === 'solid') {
      if (wl.profile.length >= 2) {
        zStart = Math.min(zStart, wl.profile[0].z);
        zEnd = Math.max(zEnd, wl.profile[wl.profile.length - 1].z);
      }
    } else {
      if (wl.chargeProfile.length >= 2) {
        zStart = Math.min(zStart, wl.chargeProfile[0].z);
        zEnd = Math.max(zEnd, wl.chargeProfile[wl.chargeProfile.length - 1].z);
      }
    }
  }

  if (Number.isFinite(zStart) && Number.isFinite(zEnd) && zEnd > zStart) {
    const dz = (zEnd - zStart) / SLICE_COUNT;

    for (let s = 0; s < SLICE_COUNT; s++) {
      const z = zStart + (s + 0.5) * dz;

      // Collect painter-ordered radial intervals [0, r] at slice z
      const regions: { r: number; matId: string; discarding: boolean }[] = [];
      for (const wl of geom.warheadLayers) {
        if (wl.kind === 'solid') {
          const r = solidLayerRadiusAt(wl.layer, z);
          if (r > 0) {
            regions.push({ r, matId: wl.layer.material, discarding: wl.layer.discarding });
          }
        } else {
          const rCharge = shapedChargeOuterRadiusAt(wl.layer, z);
          if (rCharge > 0) {
            regions.push({
              r: rCharge,
              matId: wl.layer.chargeMaterial,
              discarding: wl.layer.discarding,
            });
          }
          if (z >= wl.zApex && z <= wl.zMouth) {
            const rOut = interpCurveR(wl.linerOuterCurve, z);
            if (rOut > 0) {
              regions.push({
                r: rOut,
                matId: wl.layer.linerMaterial,
                discarding: wl.layer.discarding,
              });
            }
            const rIn =
              wl.linerInnerCurve.length >= 2 ? interpCurveR(wl.linerInnerCurve, z) : 0;
            if (rIn > 0) {
              regions.push({
                r: rIn,
                matId: VOID_MATERIAL_ID,
                discarding: wl.layer.discarding,
              });
            }
          }
        }
      }

      if (regions.length === 0) continue;

      // Build sorted unique radial breakpoints
      const radii = [0];
      for (const reg of regions) radii.push(reg.r);
      radii.sort((a, b) => a - b);

      for (let k = 1; k < radii.length; k++) {
        const r0 = radii[k - 1];
        const r1 = radii[k];
        if (r1 - r0 <= 1e-6) continue;
        const rMid = (r0 + r1) * 0.5;

        // Topmost (last) region covering rMid wins
        let owner: { r: number; matId: string; discarding: boolean } | null = null;
        for (let j = regions.length - 1; j >= 0; j--) {
          if (regions[j].r >= rMid) {
            owner = regions[j];
            break;
          }
        }
        if (!owner || owner.matId === VOID_MATERIAL_ID) continue;

        const mat = getMat(owner.matId);
        const density = mat && !mat.isVoid ? Math.max(0, mat.density) : 0;
        if (density <= 0) continue;

        const dVolMm3 = Math.PI * (r1 * r1 - r0 * r0) * dz;
        const dMassKg = dVolMm3 * density * 1e-6;

        warheadMassKg += dMassKg;
        warheadMomentZ += dMassKg * z;
        addMatMass(owner.matId, dMassKg);

        if (mat && mat.tntEquivalent > 0) {
          explosiveMassKg += dMassKg;
          tntEquivalentKg += dMassKg * mat.tntEquivalent;
        }

        if (!owner.discarding) {
          flightMassKg += dMassKg;
          flightMomentZ += dMassKg * z;
          const rSqSum = r0 * r0 + r1 * r1;
          flightIxMm2Kg += 0.5 * dMassKg * rSqSum;
          flightIz2Mm2Kg += dMassKg * z * z;
          if (z - dz * 0.5 < flightMinZ) flightMinZ = z - dz * 0.5;
          if (z + dz * 0.5 > flightMaxZ) flightMaxZ = z + dz * 0.5;
          if (r1 > flightMaxR) flightMaxR = r1;
        }
      }
    }
  }

  // 2. Propulsion stages analytic integration + L1 checks
  let propulsionMassKg = 0;
  let propulsionMomentZ = 0;

  for (const ps of geom.propulsionStages) {
    const mat = getMat(ps.stage.material);
    const density = mat && !mat.isVoid ? Math.max(0, mat.density) : 0;

    if (density <= 0) {
      l1Diagnostics.push({
        severity: 'error',
        code: 'err_zero_prop_density',
        params: { index: ps.index + 1 },
      });
    }

    if (ps.stage.type === 'rocket' && (ps.stage.burnTime ?? 0) <= 0) {
      l1Diagnostics.push({
        severity: 'error',
        code: 'err_invalid_burn_time',
        params: { index: ps.index + 1 },
      });
    }

    if (ps.radius <= 0 || ps.zFront <= ps.zRear || density <= 0) continue;

    let volMm3 = 0;
    let momentZ = 0;
    const len = ps.zFront - ps.zRear;
    const zMid = (ps.zFront + ps.zRear) * 0.5;

    if (ps.renderMode === 'cased' && ps.casedProfile && ps.casedProfile.length >= 2) {
      const res = integrateProfileVolume(ps.casedProfile);
      volMm3 = res.volMm3;
      momentZ = res.momentZ;
    } else if (ps.renderMode === 'rocket') {
      const areaFactor = 1 - ROCKET_BORE_RATIO * ROCKET_BORE_RATIO;
      volMm3 = Math.PI * ps.radius * ps.radius * areaFactor * len;
      momentZ = volMm3 * zMid;
    } else {
      volMm3 = Math.PI * ps.radius * ps.radius * len;
      momentZ = volMm3 * zMid;
    }

    const stageMassKg = volMm3 * density * 1e-6;
    const stageMomentZ = momentZ * density * 1e-6;

    propulsionMassKg += stageMassKg;
    propulsionMomentZ += stageMomentZ;
    addMatMass(ps.stage.material, stageMassKg);
  }

  // 3. L1 warhead/flight mass guards
  if (warheadMassKg <= 1e-9) {
    l1Diagnostics.push({ severity: 'error', code: 'err_zero_warhead_mass' });
  } else if (flightMassKg <= 1e-9) {
    l1Diagnostics.push({ severity: 'error', code: 'err_zero_flight_mass' });
  }

  const totalMassKg = warheadMassKg + propulsionMassKg;
  const totalCoMZ = totalMassKg > 1e-9 ? (warheadMomentZ + propulsionMomentZ) / totalMassKg : null;
  const warheadCoMZ = warheadMassKg > 1e-9 ? warheadMomentZ / warheadMassKg : null;
  const flightCoMZ = flightMassKg > 1e-9 ? flightMomentZ / flightMassKg : null;

  const flightLengthMm =
    Number.isFinite(flightMinZ) && Number.isFinite(flightMaxZ)
      ? Math.max(0, Math.round(flightMaxZ - flightMinZ))
      : 0;
  const flightMaxDiameterMm = Math.round(flightMaxR * 2);
  const flightAspectRatio =
    flightMaxDiameterMm > 0 ? flightLengthMm / flightMaxDiameterMm : 0;

  // Convert kg·mm^2 -> kg·m^2 (1e-6); parallel axis theorem for transverse I_y about CoM
  const flightIxKgM2 = flightIxMm2Kg * 1e-6;
  const flightIyKgM2 =
    flightMassKg > 1e-9 && flightCoMZ !== null
      ? Math.max(
          flightIxKgM2 * 0.5,
          (flightIz2Mm2Kg - flightMassKg * flightCoMZ * flightCoMZ + 0.5 * flightIxMm2Kg) * 1e-6,
        )
      : 0;

  return {
    totalMassKg,
    warheadMassKg,
    flightMassKg,
    propulsionMassKg,
    explosiveMassKg,
    tntEquivalentKg,
    totalCoMZ,
    warheadCoMZ,
    flightCoMZ,
    flightLengthMm,
    flightMaxDiameterMm,
    flightAspectRatio,
    flightIxKgM2,
    flightIyKgM2,
    perMaterialMassKg,
    l1Diagnostics,
  };
}
