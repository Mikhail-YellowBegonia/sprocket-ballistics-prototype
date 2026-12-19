import { t, type I18nKey, type Locale } from '../i18n';
import type { ComputedGeometry } from '../model/geometry';
import type { MassProperties } from '../model/mass';
import {
  clampHeatConfig,
  DEFAULT_WARHEAD_VEL_MS,
  HEAT_TIME_STEP_US,
  simulateShapedCharge,
  type HeatConfig,
  type HeatTimeSlice,
  type HeatTransposerResult,
} from '../model/sim/shapedCharge';
import type { AmmoDesign, Material } from '../model/types';
import { drawRoundAt } from './canvas';
import { escapeHtml, formatMass } from './helpers';
import { createRng, fbm2D, GLOBAL_VFX_SEED, noise2D } from './noise';

export function createDefaultHeatConfig(): HeatConfig {
  return {
    timeUs: 80,
    warheadVelocityMs: DEFAULT_WARHEAD_VEL_MS,
  };
}

interface HeatCanvasMetrics {
  wfTop: number;
  wfBottom: number;
  tFormUs: number;
  tMaxUs: number;
}

function crisp(v: number): number {
  return Math.floor(v) + 0.5;
}

/** Draws a Win98 sunken bevel rectangle. */
function drawSunken(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.floor(x + w);
  const y1 = Math.floor(y + h);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#808080';
  ctx.beginPath();
  ctx.moveTo(x0 + 0.5, y1 - 0.5);
  ctx.lineTo(x0 + 0.5, y0 + 0.5);
  ctx.lineTo(x1 - 0.5, y0 + 0.5);
  ctx.stroke();
  ctx.strokeStyle = '#404040';
  ctx.beginPath();
  ctx.moveTo(x0 + 1.5, y1 - 1.5);
  ctx.lineTo(x0 + 1.5, y0 + 1.5);
  ctx.lineTo(x1 - 1.5, y0 + 1.5);
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(x0 + 0.5, y1 - 0.5);
  ctx.lineTo(x1 - 0.5, y1 - 0.5);
  ctx.lineTo(x1 - 0.5, y0 + 0.5);
  ctx.stroke();
  ctx.strokeStyle = '#d4d0c8';
  ctx.beginPath();
  ctx.moveTo(x0 + 1.5, y1 - 1.5);
  ctx.lineTo(x1 - 1.5, y1 - 1.5);
  ctx.lineTo(x1 - 1.5, y0 + 1.5);
  ctx.stroke();
}

/**
 * Draws a single stroke-free stroboscopic slice (JET+Slug, JPC, or EFP) centered at yRow,
 * using C2-continuous noise mapped to (u, t) for fluid-like flash-X-ray silhouettes.
 */
function drawHeatSliceShape(
  ctx: CanvasRenderingContext2D,
  slice: HeatTimeSlice,
  res: HeatTransposerResult,
  yRow: number,
  toX: (z: number) => number,
  scaleX: number,
  linerColor: string,
  alpha: number,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;

  const xTip = toX(slice.zTipMm);
  const xTail = toX(slice.zTailMm);
  const tNorm = (slice.timeUs - res.tFormUs) / Math.max(10, res.tMaxUs - res.tFormUs);
  const rJetPx = Math.max(1.8, Math.min(13, slice.effectiveDiameterMm * 0.5 * scaleX * 1.45));

  if (res.regime === 'efp') {
    // Organic stroke-free EFP silhouette with C2-modulated aerodynamic skirt & nose
    const lenPx = Math.max(10, xTail - xTip);
    const steps = 24;
    const upper: { x: number; y: number }[] = [];
    const lower: { x: number; y: number }[] = [];
    for (let i = 0; i <= steps; i++) {
      const u = i / steps; // 0 = nose tip, 1 = rear skirt
      const px = xTip + u * lenPx;
      // Blunt rounded nose -> waist -> flared hollow skirt
      const noseEnv = Math.pow(Math.sin(Math.min(1, u * 2.2) * (Math.PI / 2)), 0.55);
      const flare = 0.85 + 0.42 * Math.pow(u, 1.7);
      const nTop = 1 + 0.14 * fbm2D(u * 3.5, tNorm * 1.4, GLOBAL_VFX_SEED);
      const nBot = 1 + 0.14 * fbm2D(u * 3.5 + 11.3, tNorm * 1.4, GLOBAL_VFX_SEED);
      const rBase = rJetPx * noseEnv * flare;
      upper.push({ x: px, y: yRow - rBase * nTop });
      lower.push({ x: px, y: yRow + rBase * nBot });
    }
    ctx.beginPath();
    ctx.moveTo(upper[0].x, upper[0].y);
    for (let i = 1; i < upper.length; i++) ctx.lineTo(upper[i].x, upper[i].y);
    // Slightly concave hollow rear cavity typical of folded EFPs
    ctx.lineTo(xTail - lenPx * 0.16, yRow);
    for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i].x, lower[i].y);
    ctx.closePath();
    ctx.fillStyle = linerColor;
    ctx.fill();
    ctx.restore();
    return;
  }

  // Rear slug (stroke-free organic club/teardrop shape)
  if (slice.slugZMm !== null && slice.slugDiameterMm > 0) {
    const sx = toX(slice.slugZMm);
    const sHalfL = Math.max(4, slice.slugLengthMm * 0.5 * scaleX);
    const sRad = Math.max(2.5, Math.min(9.5, slice.slugDiameterMm * 0.5 * scaleX));
    const sSteps = 16;
    const sUp: { x: number; y: number }[] = [];
    const sLo: { x: number; y: number }[] = [];
    for (let i = 0; i <= sSteps; i++) {
      const u = i / sSteps;
      const px = sx - sHalfL + u * sHalfL * 2;
      const env = Math.sin(u * Math.PI);
      const taper = 0.78 + 0.35 * u;
      const jit = 1 + 0.12 * noise2D(u * 4.0, tNorm * 1.2 + 5.1);
      const ry = sRad * Math.pow(Math.max(0, env), 0.65) * taper * jit;
      sUp.push({ x: px, y: yRow - ry });
      sLo.push({ x: px, y: yRow + ry });
    }
    ctx.beginPath();
    ctx.moveTo(sUp[0].x, sUp[0].y);
    for (let i = 1; i < sUp.length; i++) ctx.lineTo(sUp[i].x, sUp[i].y);
    for (let i = sLo.length - 1; i >= 0; i--) ctx.lineTo(sLo[i].x, sLo[i].y);
    ctx.closePath();
    ctx.fillStyle = '#705038';
    ctx.fill();
  }

  // Fluid stretching jet / JPC (stroke-free, C2-continuous necking ripples -> coherent particulation)
  const spanPx = Math.max(10, xTail - xTip);
  const isJpc = res.regime === 'jpc';
  const brkProgress =
    res.tBreakupUs !== null
      ? Math.max(0, Math.min(1, (slice.timeUs - res.tFormUs) / Math.max(10, res.tBreakupUs - res.tFormUs)))
      : 0;

  if (!slice.particulated) {
    const steps = 38;
    const upper: { x: number; y: number }[] = [];
    const lower: { x: number; y: number }[] = [];
    // Necking instability deepens smoothly as t -> t_breakup
    const neckAmp = (isJpc ? 0.16 : 0.22) + (isJpc ? 0.22 : 0.38) * Math.pow(brkProgress, 1.5);
    const freq = isJpc ? 5.5 : 10.5;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps; // 0 = tip, 1 = tail
      const px = xTip + u * spanPx;
      // Tapered fluid jet: sharp needle tip, slightly swollen mushroom tip-cap & thicker tail
      const tipCap = u < 0.08 ? Math.pow(u / 0.08, 0.45) * 1.15 : 1.0;
      const tailEnd = u > 0.94 ? Math.pow((1 - u) / 0.06, 0.5) : 1.0;
      const taper = (isJpc ? 0.78 : 0.58) + (isJpc ? 0.45 : 0.68) * u;
      const neckWave = 1 + neckAmp * fbm2D(u * freq, tNorm * 1.8, GLOBAL_VFX_SEED);
      const yWobble = (isJpc ? 0.9 : 1.3) * brkProgress * noise2D(u * 4.5, tNorm * 1.5 + 17.3);
      const ry = Math.max(0.75, rJetPx * taper * tipCap * tailEnd * Math.max(0.35, neckWave));
      upper.push({ x: px, y: yRow + yWobble - ry });
      lower.push({ x: px, y: yRow + yWobble + ry });
    }
    ctx.beginPath();
    ctx.moveTo(upper[0].x, upper[0].y);
    for (let i = 1; i < upper.length; i++) ctx.lineTo(upper[i].x, upper[i].y);
    for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i].x, lower[i].y);
    ctx.closePath();
    ctx.fillStyle = linerColor;
    ctx.fill();
  } else {
    // Deterministic fixed-seed particle sequence: same particles smoothly drift apart as t increases
    const n = Math.max(3, slice.particleCount);
    const rng = createRng(GLOBAL_VFX_SEED ^ (n * 2654435761));
    const weights: number[] = [];
    let wSum = 0;
    for (let i = 0; i < n; i++) {
      const w = 0.65 + rng() * 0.75;
      weights.push(w);
      wSum += w;
    }

    const overFrac =
      res.tBreakupUs !== null
        ? Math.max(0, (slice.timeUs - res.tBreakupUs) / Math.max(20, res.tBreakupUs))
        : 0.2;

    ctx.fillStyle = linerColor;
    let uCursor = 0;
    for (let i = 0; i < n; i++) {
      const uSlot = weights[i] / wSum;
      const uCenter = uCursor + uSlot * 0.5;
      uCursor += uSlot;

      const cx = xTip + uCenter * spanPx;
      const fillFrac = Math.max(0.26, Math.min(0.84, slice.coherence * 0.76));
      const beadHalfL = Math.max(2.0, uSlot * spanPx * fillFrac * 0.5);
      const rBead = Math.max(
        1.1,
        rJetPx * (0.72 + 0.48 * uCenter) * (0.85 + 0.3 * rng()),
      );
      // Smooth C2 lateral drift as particles separate
      const yDrift =
        (isJpc ? 1.8 : 3.2) *
        Math.min(1.2, 0.25 + overFrac) *
        noise2D(i * 1.7 + 3.1, tNorm * 1.2);
      const tilt = 0.12 * noise2D(i * 2.3 + 9.4, tNorm * 0.9);

      ctx.save();
      ctx.translate(cx, yRow + yDrift);
      ctx.rotate(tilt);
      ctx.beginPath();
      // Slightly tapered fluid droplet per particle (stroke-free)
      ctx.moveTo(-beadHalfL, 0);
      ctx.quadraticCurveTo(-beadHalfL * 0.3, -rBead * 1.05, beadHalfL * 0.4, -rBead * 0.85);
      ctx.quadraticCurveTo(beadHalfL, -rBead * 0.5, beadHalfL, 0);
      ctx.quadraticCurveTo(beadHalfL, rBead * 0.5, beadHalfL * 0.4, rBead * 0.85);
      ctx.quadraticCurveTo(-beadHalfL * 0.3, rBead * 1.05, -beadHalfL, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  ctx.restore();
}

/**
 * Renders the combined square-ish Flash-X-Ray Stroboscopic Waterfall (left, Scheme B)
 * and Y-axis-aligned Time Chart (right, L_eff(t) & D_eff(t) sharing exact Y = Time).
 */
function renderHeatStroboscopicCanvas(
  canvas: HTMLCanvasElement,
  geom: ComputedGeometry,
  materialMap: Map<string, Material>,
  res: HeatTransposerResult,
  locale: Locale,
): HeatCanvasMetrics | null {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 430;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#d4d0c8';
  ctx.fillRect(0, 0, cssW, cssH);

  if (!res.valid || res.slices.length === 0) {
    drawSunken(ctx, 8, 8, cssW - 16, cssH - 16);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(10, 10, cssW - 20, cssH - 20);
    ctx.fillStyle = '#a00000';
    ctx.font = 'bold 12px Tahoma, sans-serif';
    ctx.fillText(
      t(locale, (res.errorCode ?? 'err_heat_none') as I18nKey),
      20,
      36,
    );
    return null;
  }

  // Layout geometry:
  // Left pane: Stroboscopic waterfall (top warhead reference + time rows downward)
  // Right pane: Aligned Y-Time chart (L_eff & D_eff vs Time t, sharing exact Y)
  const outerPad = 10;
  const timeLabelColW = 46; // right-aligned time labels at X origin
  const rightChartW = Math.max(150, Math.min(220, Math.floor(cssW * 0.29)));
  const wfLeft = outerPad + 4;
  const wfRight = Math.max(wfLeft + 180, cssW - outerPad - rightChartW - timeLabelColW - 8);
  const wfW = wfRight - wfLeft;

  const warheadBandH = 74;
  const wfTop = outerPad + warheadBandH + 14;
  const wfBottom = cssH - 28;
  const wfH = Math.max(120, wfBottom - wfTop);

  const chartLeft = wfRight + timeLabelColW + 6;
  const chartRight = cssW - outerPad - 4;
  const chartW = Math.max(80, chartRight - chartLeft);

  // Horizontal X world bounds: from warhead base (right) to furthest jet tip (left)
  const maxTipZ = Math.max(res.warheadZMax + res.linerDiameterMm * 2, ...res.slices.map((s) => s.zTipMm));
  const zWorldMin = res.warheadZMin - 12;
  const zWorldMax = maxTipZ + res.linerDiameterMm * 0.4;
  const zSpan = Math.max(50, zWorldMax - zWorldMin);
  const scaleX = (wfW - 16) / zSpan;
  const toX = (z: number) => wfRight - 8 - (z - zWorldMin) * scaleX;

  // Shared vertical Y time mapping (top = tFormUs, bottom = tMaxUs)
  const tSpan = Math.max(10, res.tMaxUs - res.tFormUs);
  const toY = (tUs: number) => wfTop + 12 + ((tUs - res.tFormUs) / tSpan) * (wfH - 24);

  // --- 1. Top Warhead Reference Band (aligned to exact X-axis) ---
  ctx.fillStyle = '#eef4f5';
  ctx.fillRect(wfLeft, outerPad, wfW, warheadBandH);
  drawSunken(ctx, wfLeft - 2, outerPad - 2, wfW + 4, warheadBandH + 4);

  const whGeom: ComputedGeometry = {
    ...geom,
    propulsionStages: [],
    outerContour: [],
  };
  const whCenterY = outerPad + warheadBandH * 0.5;
  const maxWhR = Math.max(10, geom.summary.warheadMaxDiameter * 0.5);
  const whScaleY = Math.min(scaleX, (warheadBandH * 0.42) / maxWhR);
  ctx.save();
  ctx.beginPath();
  ctx.rect(wfLeft, outerPad, wfW, warheadBandH);
  ctx.clip();
  drawRoundAt(ctx, whGeom, materialMap, toX, (r) => whCenterY - r * whScaleY);
  ctx.restore();

  ctx.fillStyle = '#000000';
  ctx.font = '10px Tahoma, sans-serif';
  ctx.fillText(t(locale, 'sim_heat_ref_frame'), wfLeft + 6, outerPad + 12);

  // --- 2. Waterfall Background & Vertical Standoff Grid ---
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(wfLeft, wfTop, wfW, wfH);

  // Standoff grid lines in CD (multiples of liner diameter from liner mouth)
  const xMouth = toX(res.linerMouthZ);
  const xNose = toX(res.warheadZMax);
  const cdStepPx = res.linerDiameterMm * scaleX;
  const maxCD = Math.ceil((zWorldMax - res.linerMouthZ) / Math.max(1, res.linerDiameterMm));
  const cdStride = maxCD > 12 ? 3 : maxCD > 7 ? 2 : 1;

  ctx.save();
  ctx.beginPath();
  ctx.rect(wfLeft, wfTop, wfW, wfH);
  ctx.clip();

  ctx.strokeStyle = '#d4d4d4';
  ctx.lineWidth = 1;
  for (let cd = 0; cd <= maxCD; cd += cdStride) {
    const gx = crisp(xMouth - cd * cdStepPx);
    if (gx < wfLeft || gx > wfRight) continue;
    ctx.beginPath();
    ctx.moveTo(gx, wfTop);
    ctx.lineTo(gx, wfBottom);
    ctx.stroke();
  }

  // Warhead nose reference line
  if (xNose > wfLeft && xNose < wfRight) {
    ctx.strokeStyle = '#808080';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(crisp(xNose), wfTop);
    ctx.lineTo(crisp(xNose), wfBottom);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Selected time highlight band across waterfall
  const ySel = toY(res.selectedTimeUs);
  ctx.fillStyle = '#ffffe1';
  ctx.fillRect(wfLeft, ySel - 11, wfW, 22);
  ctx.strokeStyle = '#d0c070';
  ctx.beginPath();
  ctx.moveTo(wfLeft, crisp(ySel - 11));
  ctx.lineTo(wfRight, crisp(ySel - 11));
  ctx.moveTo(wfLeft, crisp(ySel + 11));
  ctx.lineTo(wfRight, crisp(ySel + 11));
  ctx.stroke();

  // Breakup time horizontal line (if HEAT jet)
  if (res.tBreakupUs !== null && res.tBreakupUs <= res.tMaxUs) {
    const yBrk = crisp(toY(res.tBreakupUs));
    ctx.strokeStyle = '#cc0000';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 2]);
    ctx.beginPath();
    ctx.moveTo(wfLeft, yBrk);
    ctx.lineTo(wfRight, yBrk);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#cc0000';
    ctx.font = '10px Tahoma, sans-serif';
    ctx.fillText(`t_breakup = ${res.tBreakupUs} µs`, wfLeft + 5, yBrk - 3);
  }

  // Draw ghosted stroboscopic slices at comfortable nT stride (7..9 slices)
  const scLayer = geom.warheadLayers.find((w) => w.kind === 'shaped_charge');
  const linerMat = scLayer && scLayer.kind === 'shaped_charge'
    ? materialMap.get(scLayer.layer.linerMaterial)
    : undefined;
  const linerColor = linerMat?.color ?? '#c97a4b';

  const targetRows = 8;
  const strideIdx = Math.max(1, Math.round((res.slices.length - 1) / targetRows));
  const drawnTimeLabels: { tUs: number; y: number; selected: boolean }[] = [];

  for (let i = 0; i < res.slices.length; i += strideIdx) {
    const sl = res.slices[i];
    if (sl.timeUs === res.selectedTimeUs) continue;
    const yRow = toY(sl.timeUs);
    drawHeatSliceShape(ctx, sl, res, yRow, toX, scaleX, linerColor, 0.34);
    drawnTimeLabels.push({ tUs: sl.timeUs, y: yRow, selected: false });
  }

  // Draw selected slice opaque on top
  if (res.selectedSlice) {
    drawHeatSliceShape(ctx, res.selectedSlice, res, ySel, toX, scaleX, linerColor, 1.0);
    drawnTimeLabels.push({ tUs: res.selectedSlice.timeUs, y: ySel, selected: true });
  }

  ctx.restore();
  drawSunken(ctx, wfLeft - 2, wfTop - 2, wfW + 4, wfH + 4);

  // Bottom X-axis ticks (CD standoff from liner mouth)
  ctx.font = '10px Tahoma, sans-serif';
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  for (let cd = 0; cd <= maxCD; cd += cdStride) {
    const gx = crisp(xMouth - cd * cdStepPx);
    if (gx < wfLeft + 10 || gx > wfRight - 10) continue;
    ctx.strokeStyle = '#000000';
    ctx.beginPath();
    ctx.moveTo(gx, wfBottom + 2);
    ctx.lineTo(gx, wfBottom + 5);
    ctx.stroke();
    ctx.fillText(`${cd} CD`, gx, wfBottom + 16);
  }
  ctx.textAlign = 'left';

  // --- 3. Right-Aligned Shared Y-Axis Time Labels (between waterfall and side chart) ---
  ctx.font = '10px Tahoma, sans-serif';
  ctx.textAlign = 'center';
  const labelMidX = wfRight + timeLabelColW * 0.5 + 2;
  ctx.fillStyle = '#333333';
  ctx.fillText('t (µs)', labelMidX, wfTop - 5);

  for (const item of drawnTimeLabels) {
    if (!item.selected && Math.abs(item.y - ySel) < 13) continue;
    if (item.selected) {
      ctx.fillStyle = '#ffffe1';
      ctx.fillRect(wfRight + 4, item.y - 7, timeLabelColW - 4, 14);
      ctx.strokeStyle = '#000000';
      ctx.strokeRect(crisp(wfRight + 4), crisp(item.y - 7), timeLabelColW - 4, 14);
      ctx.fillStyle = '#000000';
      ctx.font = 'bold 10px Tahoma, sans-serif';
      ctx.fillText(`${item.tUs}`, labelMidX, item.y + 3);
      ctx.font = '10px Tahoma, sans-serif';
    } else {
      ctx.fillStyle = '#444444';
      ctx.fillText(`${item.tUs}`, labelMidX, item.y + 3);
    }
  }
  ctx.textAlign = 'left';

  // --- 4. Right Pane: Aligned Y-Time Chart (L_eff(t) & D_eff(t), exact same Y = Time) ---
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(chartLeft, wfTop, chartW, wfH);

  const maxLenMm = Math.max(20, ...res.slices.map((s) => s.effectiveLengthMm)) * 1.12;
  const maxDiamMm = Math.max(4, ...res.slices.map((s) => s.effectiveDiameterMm)) * 1.15;
  const toChartXLen = (mm: number) => chartLeft + (mm / maxLenMm) * chartW;
  const toChartXDiam = (mm: number) => chartLeft + (mm / maxDiamMm) * chartW;

  // Grid inside side chart
  ctx.strokeStyle = '#c0c0c0';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    const gx = crisp(chartLeft + (chartW * i) / 4);
    ctx.beginPath();
    ctx.moveTo(gx, wfTop);
    ctx.lineTo(gx, wfBottom);
    ctx.stroke();
  }
  for (let i = 1; i <= 4; i++) {
    const gy = crisp(wfTop + (wfH * i) / 4);
    ctx.beginPath();
    ctx.moveTo(chartLeft, gy);
    ctx.lineTo(chartRight, gy);
    ctx.stroke();
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(chartLeft, wfTop, chartW, wfH);
  ctx.clip();

  // Breakup line extended across side chart
  if (res.tBreakupUs !== null && res.tBreakupUs <= res.tMaxUs) {
    const yBrk = crisp(toY(res.tBreakupUs));
    ctx.strokeStyle = '#cc0000';
    ctx.setLineDash([4, 2]);
    ctx.beginPath();
    ctx.moveTo(chartLeft, yBrk);
    ctx.lineTo(chartRight, yBrk);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Selected time hairline
  ctx.strokeStyle = '#d0c070';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(chartLeft, crisp(ySel));
  ctx.lineTo(chartRight, crisp(ySel));
  ctx.stroke();

  // Effective Diameter D_eff(t) (dashed crimson)
  ctx.strokeStyle = '#cc0000';
  ctx.lineWidth = 1.3;
  ctx.setLineDash([4, 2]);
  ctx.beginPath();
  res.slices.forEach((sl, idx) => {
    const px = toChartXDiam(sl.effectiveDiameterMm);
    const py = toY(sl.timeUs);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();
  ctx.setLineDash([]);

  // Effective Coherent Length L_eff(t) (solid navy)
  ctx.strokeStyle = '#000080';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  res.slices.forEach((sl, idx) => {
    const px = toChartXLen(sl.effectiveLengthMm);
    const py = toY(sl.timeUs);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();

  // Square marker on selected time
  if (res.selectedSlice) {
    const mx = toChartXLen(res.selectedSlice.effectiveLengthMm);
    ctx.fillStyle = '#000080';
    ctx.fillRect(Math.round(mx) - 3, Math.round(ySel) - 3, 6, 6);
    ctx.strokeStyle = '#000000';
    ctx.strokeRect(crisp(mx - 3), crisp(ySel - 3), 6, 6);
  }

  ctx.restore();
  drawSunken(ctx, chartLeft - 2, wfTop - 2, chartW + 4, wfH + 4);

  // Side chart legend box in top area (aligned with warhead band)
  const legY = outerPad + 16;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(chartLeft, legY, chartW, 44);
  ctx.strokeStyle = '#000000';
  ctx.strokeRect(crisp(chartLeft), crisp(legY), chartW, 44);
  ctx.font = '10px Tahoma, sans-serif';
  // Navy L_eff swatch
  ctx.strokeStyle = '#000080';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(chartLeft + 6, crisp(legY + 14));
  ctx.lineTo(chartLeft + 22, crisp(legY + 14));
  ctx.stroke();
  ctx.fillStyle = '#000000';
  ctx.fillText(t(locale, 'sim_heat_leg_leff'), chartLeft + 26, legY + 17);
  // Dashed crimson D_eff swatch
  ctx.strokeStyle = '#cc0000';
  ctx.lineWidth = 1.3;
  ctx.setLineDash([4, 2]);
  ctx.beginPath();
  ctx.moveTo(chartLeft + 6, crisp(legY + 31));
  ctx.lineTo(chartLeft + 22, crisp(legY + 31));
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#000000';
  ctx.fillText(t(locale, 'sim_heat_leg_deff'), chartLeft + 26, legY + 34);

  // Bottom ticks for L_eff (mm)
  ctx.fillStyle = '#000080';
  ctx.font = '10px Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('0', chartLeft, wfBottom + 16);
  ctx.textAlign = 'center';
  ctx.fillText(`${Math.round(maxLenMm * 0.5)} mm`, chartLeft + chartW * 0.5, wfBottom + 16);
  ctx.textAlign = 'right';
  ctx.fillText(`${Math.round(maxLenMm)}`, chartRight, wfBottom + 16);
  ctx.textAlign = 'left';

  return { wfTop, wfBottom, tFormUs: res.tFormUs, tMaxUs: res.tMaxUs };
}

export function renderHeatSubView(
  container: HTMLElement,
  opts: {
    locale: Locale;
    design: AmmoDesign;
    geom: ComputedGeometry;
    mass: MassProperties;
    matMap: Map<string, Material>;
    heat: HeatConfig;
    pipedRangeM: number;
    pipedVelMs: number;
    pipeEnabled: boolean;
    onTogglePipe: (enabled: boolean) => void;
  },
): void {
  const tr = (key: I18nKey, params?: Record<string, string | number>) =>
    t(opts.locale, key, params);

  opts.heat = clampHeatConfig(opts.heat);
  const initialRes = simulateShapedCharge(opts.design, opts.geom, opts.mass, opts.matMap, opts.heat);
  if (initialRes.valid) {
    opts.heat.timeUs = initialRes.selectedTimeUs;
  }

  container.innerHTML = `
    <div class="sim-workspace">
      <div class="sim-col-left">
        <fieldset>
          <legend>${tr('sim_heat_sec_params')}</legend>
          <div class="sim-form-grid">
            <label>${tr('sim_heat_time')}
              <span class="sim-input-unit">
                <input id="sim-heat-time-num" type="number" step="${HEAT_TIME_STEP_US}" min="${initialRes.tFormUs}" max="${initialRes.tMaxUs}" value="${opts.heat.timeUs}" ${!initialRes.valid ? 'disabled' : ''} /> µs
              </span>
            </label>
            <input id="sim-heat-time-rng" type="range" step="${HEAT_TIME_STEP_US}" min="${initialRes.tFormUs}" max="${initialRes.tMaxUs}" value="${opts.heat.timeUs}" style="width: 100%;" ${!initialRes.valid ? 'disabled' : ''} />
            <label>${tr('sim_heat_vwh')}
              <span class="sim-input-unit">
                <input id="sim-heat-vwh" type="number" step="10" min="0" max="2500" value="${opts.heat.warheadVelocityMs}" /> m/s
                <span id="sim-heat-mach" class="sim-hint-val">(M${(opts.heat.warheadVelocityMs / 340.3).toFixed(2)})</span>
              </span>
            </label>
            <label style="font-size: 11px; color: #0a246a;">
              <span><input id="sim-heat-pipe" type="checkbox" ${opts.pipeEnabled ? 'checked' : ''} /> ${tr('sim_pipe_from_ballistics', { r: opts.pipedRangeM, v: opts.pipedVelMs })}</span>
            </label>
          </div>
          <div class="sim-note">${tr('sim_heat_note')}</div>
        </fieldset>

        <fieldset>
          <legend>${tr('sim_heat_sec_summary')}</legend>
          <div id="sim-heat-metrics" class="summary-grid"></div>
        </fieldset>

        <fieldset>
          <legend>${tr('sim_heat_sec_ke_out')}</legend>
          <div id="sim-heat-ke-out" class="summary-grid"></div>
        </fieldset>
      </div>

      <div class="sim-col-right">
        <fieldset>
          <legend>${tr('sim_heat_sec_strobe')}</legend>
          <div class="canvas-frame">
            <canvas id="sim-heat-canvas" style="height: 440px; cursor: ns-resize;"></canvas>
          </div>
        </fieldset>
      </div>
    </div>
  `;

  let lastMetrics: HeatCanvasMetrics | null = null;

  function updateHeat(): void {
    opts.heat = clampHeatConfig(opts.heat);
    const res = simulateShapedCharge(opts.design, opts.geom, opts.mass, opts.matMap, opts.heat);
    if (res.valid) {
      opts.heat.timeUs = res.selectedTimeUs;
    }

    const machEl = container.querySelector<HTMLElement>('#sim-heat-mach');
    if (machEl) machEl.textContent = `(M${(opts.heat.warheadVelocityMs / 340.3).toFixed(2)})`;

    const numInp = container.querySelector<HTMLInputElement>('#sim-heat-time-num');
    const rngInp = container.querySelector<HTMLInputElement>('#sim-heat-time-rng');
    if (numInp && rngInp && res.valid) {
      numInp.min = String(res.tFormUs);
      numInp.max = String(res.tMaxUs);
      numInp.value = String(res.selectedTimeUs);
      rngInp.min = String(res.tFormUs);
      rngInp.max = String(res.tMaxUs);
      rngInp.value = String(res.selectedTimeUs);
    }

    const metricsEl = container.querySelector<HTMLElement>('#sim-heat-metrics');
    if (metricsEl) {
      if (!res.valid) {
        metricsEl.innerHTML = `<div class="diag-error" style="grid-column: 1 / -1;">${escapeHtml(
          tr((res.errorCode ?? 'err_heat_none') as I18nKey),
        )}</div>`;
      } else {
        const regimeStr =
          res.regime === 'efp'
            ? tr('sim_heat_regime_efp')
            : res.regime === 'jpc'
              ? tr('sim_heat_regime_jpc')
              : tr('sim_heat_regime_jet');
        const brkStr = res.tBreakupUs !== null ? `${res.tBreakupUs} µs` : tr('sim_heat_no_breakup');
        metricsEl.innerHTML = `
          <div class="summary-item"><span>${tr('sim_heat_out_regime')}</span><span class="summary-val">${regimeStr}</span></div>
          <div class="summary-item"><span>${tr('sim_heat_out_angle')}</span><span class="summary-val">${res.effectiveHalfAngleDeg.toFixed(1)}° (n=${res.linerShape})</span></div>
          <div class="summary-item"><span>${tr('sim_heat_out_cm')}</span><span class="summary-val">${res.chargeToLinerRatio.toFixed(2)} (${formatMass(res.chargeMassKg)}/${formatMass(res.linerMassKg)})</span></div>
          <div class="summary-item"><span>${tr('sim_heat_out_vdet')}</span><span class="summary-val">${res.detonationVelKmS.toFixed(2)} km/s</span></div>
          <div class="summary-item"><span>${tr('sim_heat_out_vcollapse')}</span><span class="summary-val">${(res.collapseVelKmS * 1000).toFixed(0)} m/s</span></div>
          <div class="summary-item"><span>${tr('sim_heat_out_vtip_tail')}</span><span class="summary-val">${Math.round(res.jetTipVelMs)} / ${Math.round(res.jetTailVelMs)} m/s</span></div>
          <div class="summary-item"><span>${tr('sim_heat_out_tform')}</span><span class="summary-val">${res.tFormUs} µs</span></div>
          <div class="summary-item"><span>${tr('sim_heat_out_tbrk')}</span><span class="summary-val">${brkStr}</span></div>
          <div class="summary-item"><span>${tr('sim_heat_out_slug')}</span><span class="summary-val">${res.slugMassKg > 0 ? `${formatMass(res.slugMassKg)} @ ${Math.round(res.slugEffVelMs)} m/s` : '—'}</span></div>
          <div class="summary-item"><span>${tr('sim_heat_out_liner')}</span><span class="summary-val">${escapeHtml(res.linerMaterialName)}</span></div>
        `;
      }
    }

    const keOutEl = container.querySelector<HTMLElement>('#sim-heat-ke-out');
    if (keOutEl) {
      if (!res.valid || !res.penetrator || !res.selectedSlice) {
        keOutEl.innerHTML = `<div style="grid-column: 1 / -1; color: #555;">—</div>`;
      } else {
        const p = res.penetrator;
        const sl = res.selectedSlice;
        const stateTag = sl.particulated
          ? tr('sim_heat_state_particulated', { n: sl.particleCount })
          : tr('sim_heat_state_coherent');
        keOutEl.innerHTML = `
          <div class="summary-item"><span>${tr('sim_heat_ke_t')}</span><span class="summary-val">${p.timeUs} µs (${stateTag})</span></div>
          <div class="summary-item"><span>${tr('sim_heat_ke_standoff')}</span><span class="summary-val">${p.standoffCD.toFixed(2)} CD (${sl.standoffFromNoseMm.toFixed(0)} mm)</span></div>
          <div class="summary-item"><span>${tr('sim_heat_ke_len')}</span><span class="summary-val">${p.lengthMm.toFixed(1)} mm</span></div>
          <div class="summary-item"><span>${tr('sim_heat_ke_diam')}</span><span class="summary-val">${p.diameterMm.toFixed(2)} mm</span></div>
          <div class="summary-item"><span>${tr('sim_heat_ke_vel')}</span><span class="summary-val">${Math.round(p.velocityMs)} m/s</span></div>
          <div class="summary-item"><span>${tr('sim_heat_ke_mass')}</span><span class="summary-val">${formatMass(p.massKg)} (ρ=${p.densityGcm3})</span></div>
          <div class="summary-item"><span>${tr('sim_heat_ke_coh')}</span><span class="summary-val">${(p.coherence * 100).toFixed(0)}%</span></div>
          <div class="summary-item"><span>${tr('sim_heat_ke_he')}</span><span class="summary-val">${formatMass(p.residualHeTntKg)} TNT</span></div>
        `;
      }
    }

    const canvas = container.querySelector<HTMLCanvasElement>('#sim-heat-canvas');
    if (canvas) {
      lastMetrics = renderHeatStroboscopicCanvas(canvas, opts.geom, opts.matMap, res, opts.locale);
    }
  }

  // Bind controls
  const timeNum = container.querySelector<HTMLInputElement>('#sim-heat-time-num');
  const timeRng = container.querySelector<HTMLInputElement>('#sim-heat-time-rng');
  timeRng?.addEventListener('input', () => {
    opts.heat.timeUs = parseInt(timeRng.value, 10) || opts.heat.timeUs;
    updateHeat();
  });
  timeNum?.addEventListener('change', () => {
    const v = parseInt(timeNum.value, 10);
    if (Number.isFinite(v)) opts.heat.timeUs = v;
    updateHeat();
  });

  const vwhInp = container.querySelector<HTMLInputElement>('#sim-heat-vwh');
  const pipeChk = container.querySelector<HTMLInputElement>('#sim-heat-pipe');
  vwhInp?.addEventListener('input', () => {
    const v = parseInt(vwhInp.value, 10);
    if (Number.isFinite(v)) {
      opts.heat.warheadVelocityMs = Math.max(0, Math.min(2500, v));
      if (pipeChk && pipeChk.checked) {
        pipeChk.checked = false;
        opts.onTogglePipe(false);
      }
      updateHeat();
    }
  });
  vwhInp?.addEventListener('change', () => {
    opts.heat = clampHeatConfig(opts.heat);
    vwhInp.value = String(opts.heat.warheadVelocityMs);
    updateHeat();
  });
  pipeChk?.addEventListener('change', () => {
    opts.onTogglePipe(pipeChk.checked);
    if (pipeChk.checked && vwhInp) {
      opts.heat.warheadVelocityMs = opts.pipedVelMs;
      vwhInp.value = String(opts.pipedVelMs);
    }
    updateHeat();
  });

  // Click/drag on waterfall to pick time slice directly
  const canvas = container.querySelector<HTMLCanvasElement>('#sim-heat-canvas');
  let scrubbing = false;
  const pickTimeAtEvent = (ev: PointerEvent) => {
    if (!canvas || !lastMetrics) return;
    const rect = canvas.getBoundingClientRect();
    const y = ev.clientY - rect.top;
    const { wfTop, wfBottom, tFormUs, tMaxUs } = lastMetrics;
    if (y < wfTop || y > wfBottom) return;
    const frac = Math.max(0, Math.min(1, (y - (wfTop + 12)) / Math.max(1, wfBottom - wfTop - 24)));
    const rawT = tFormUs + frac * (tMaxUs - tFormUs);
    opts.heat.timeUs = Math.round(rawT / HEAT_TIME_STEP_US) * HEAT_TIME_STEP_US;
    updateHeat();
  };
  canvas?.addEventListener('pointerdown', (ev) => {
    scrubbing = true;
    pickTimeAtEvent(ev);
  });
  window.addEventListener('pointermove', (ev) => {
    if (scrubbing) pickTimeAtEvent(ev);
  });
  window.addEventListener('pointerup', () => {
    scrubbing = false;
  });

  updateHeat();
}
