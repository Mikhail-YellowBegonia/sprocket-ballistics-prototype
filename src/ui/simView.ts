import { t, type I18nKey, type Locale } from '../i18n';
import { computeGeometry, type ComputedGeometry } from '../model/geometry';
import { computeMassProperties, type MassProperties } from '../model/mass';
import {
  clampExternalConfig,
  simulateExternalBallistics,
  type ExternalBallisticsResult,
  type ExternalConfig,
} from '../model/sim/externalBallistics';
import {
  clampGunConfig,
  simulateInternalBallistics,
  type GunConfig,
  type InternalBallisticsResult,
} from '../model/sim/internalBallistics';
import type { HeatConfig } from '../model/sim/shapedCharge';
import type { TerminalEffectsConfig } from '../model/sim/terminalEffects';
import type { AmmoDesign, Material } from '../model/types';
import { drawRoundAt } from './canvas';
import { createDefaultHeatConfig, renderHeatSubView } from './heatView';
import { escapeHtml, formatMass } from './helpers';
import { drawRetroChart, type ChartSeries } from './retroChart';
import { createDefaultTerminalConfig, renderTerminalSubView } from './terminalView';

export type SimSubTab = 'ballistics' | 'heat' | 'terminal';

export interface SimViewState {
  subTab: SimSubTab;
  gun: GunConfig;
  ext: ExternalConfig;
  /** Shared engagement range (m) piped from Ballistics -> HEAT & Terminal Effects */
  targetRangeM: number;
  /** Whether impact/warhead velocity is piped live from Ballistics */
  pipeFromBallistics: boolean;
  /** Tracks last round ID to auto-configure sourceMode & fuzeMode on round switch */
  lastSyncedRoundId: string | null;
  heat: HeatConfig;
  term: TerminalEffectsConfig;
}

export function createSimViewState(): SimViewState {
  return {
    subTab: 'ballistics',
    gun: {
      barrelCalibers: 48,
      twistCalibers: 25,
      grooveCount: 6,
    },
    ext: {
      maxRangeM: 2000,
    },
    targetRangeM: 500,
    pipeFromBallistics: true,
    lastSyncedRoundId: null,
    heat: createDefaultHeatConfig(),
    term: createDefaultTerminalConfig(),
  };
}

/** Linearly interpolates flight velocity (m/s) at arbitrary horizontal rangeM from External Ballistics. */
function sampleFlightVelocityAtRange(
  ib: InternalBallisticsResult,
  eb: ExternalBallisticsResult,
  rangeM: number,
): number {
  if (!ib.valid) return 272;
  if (rangeM <= 0.5 || !eb.valid || eb.flightSamples.length === 0) {
    return Math.max(10, ib.muzzleVelocityMs);
  }
  const pts = eb.flightSamples;
  if (rangeM >= pts[pts.length - 1].xM) {
    return Math.max(10, pts[pts.length - 1].vMs);
  }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (rangeM >= a.xM && rangeM <= b.xM) {
      const span = Math.max(1e-6, b.xM - a.xM);
      const frac = (rangeM - a.xM) / span;
      return Math.max(10, a.vMs + frac * (b.vMs - a.vMs));
    }
  }
  return Math.max(10, ib.muzzleVelocityMs);
}

export interface SimViewContext {
  locale: Locale;
  design: AmmoDesign;
  materials: Material[];
  sim: SimViewState;
}

const CANVAS_BG = '#eef4f5';

/**
 * Builds a filtered geometry containing only the flying body:
 * non-discarding warhead layers + rocket stages (propellant stages hidden).
 */
function buildFlyingGeometry(geom: ComputedGeometry): ComputedGeometry {
  return {
    ...geom,
    warheadLayers: geom.warheadLayers.filter((wl) => !wl.layer.discarding),
    propulsionStages: geom.propulsionStages.filter((ps) => ps.renderMode === 'rocket'),
    outerContour: [], // omit full-round contour so hidden propellant isn't outlined
  };
}

/**
 * Draws:
 * 1) Upper strip: Win98-styled n-groove rifling sine projection (10x visual pitch).
 * 2) Lower area: Half-cut flying body (upper half solid, lower half faint ghost)
 *    with downward (+Y) filled Drag-per-Section profile + CoM (⊕) and Cp (◈) markers.
 */
function renderAeroAndRiflingCanvas(
  canvas: HTMLCanvasElement,
  geom: ComputedGeometry,
  materialMap: Map<string, Material>,
  gun: GunConfig,
  ext: ExternalBallisticsResult,
  locale: Locale,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 310;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = CANVAS_BG;
  ctx.fillRect(0, 0, cssW, cssH);

  const flyGeom = buildFlyingGeometry(geom);
  const zMin = ext.valid ? ext.flyZMin : geom.bounds.zMin;
  const zMax = ext.valid ? ext.flyZMax : geom.bounds.zMax;
  const spanZ = Math.max(10, zMax - zMin);
  const caliberMm = Math.max(1, geom.summary.warheadMaxDiameter);
  const boreRadiusMm = caliberMm / 2;
  const flyRMax = Math.max(5, ext.valid ? ext.flyRefDiamMm / 2 : geom.bounds.rMax);

  const padX = 28;
  const padTop = 24;
  const padBottom = 22;
  const gapBetween = 20;
  const availW = Math.max(80, cssW - padX * 2);
  const availH = Math.max(100, cssH - padTop - padBottom - gapBetween);

  // Reserve vertical space: rifling strip + upper half of flying body + lower drag chart height
  const dragBandRatio = 1.25; // lower drag plot height relative to flyRMax
  const totalWorldH = Math.max(20, boreRadiusMm * 2 + flyRMax * (1 + dragBandRatio));
  const scale = Math.min(availW / spanZ, availH / totalWorldH);

  const drawW = spanZ * scale;
  const startX = padX + (availW - drawW) / 2;

  const riflingHalfH = Math.max(13, Math.min(availH * 0.26, boreRadiusMm * scale));
  const upperHalfH = Math.max(12, flyRMax * scale);
  const dragPlotH = Math.max(36, Math.min(availH * 0.42, flyRMax * dragBandRatio * scale));

  const contentH = riflingHalfH * 2 + gapBetween + upperHalfH + dragPlotH;
  const topY = padTop + Math.max(0, (availH - contentH) * 0.5);

  const riflingCenterY = topY + riflingHalfH;
  const axisY = Math.round(topY + riflingHalfH * 2 + gapBetween + upperHalfH) + 0.5;

  // --- 1. Upper Rifling Projection ---
  const stripLeft = padX;
  const stripRight = cssW - padX;
  const nGrooves = gun.grooveCount;
  const isSmoothbore = gun.twistCalibers === 0;

  const topWallY = Math.floor(riflingCenterY - riflingHalfH);
  const botWallY = Math.floor(riflingCenterY + riflingHalfH);
  const stripH = Math.max(4, botWallY - topWallY);

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(stripLeft, topWallY, stripRight - stripLeft, stripH);

  ctx.strokeStyle = '#808080';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(stripLeft, topWallY - 1.5);
  ctx.lineTo(stripRight, topWallY - 1.5);
  ctx.moveTo(stripLeft, botWallY + 2.5);
  ctx.lineTo(stripRight, botWallY + 2.5);
  ctx.stroke();

  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(stripLeft, topWallY + 0.5);
  ctx.lineTo(stripRight, topWallY + 0.5);
  ctx.moveTo(stripLeft, botWallY + 0.5);
  ctx.lineTo(stripRight, botWallY + 0.5);
  ctx.stroke();

  if (isSmoothbore) {
    ctx.save();
    ctx.strokeStyle = '#808080';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    for (let k = 0; k < nGrooves; k++) {
      const y =
        Math.floor(riflingCenterY + riflingHalfH * Math.sin((2 * Math.PI * k) / nGrooves)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(stripLeft, y);
      ctx.lineTo(stripRight, y);
      ctx.stroke();
    }
    ctx.restore();
  } else {
    const visualPitchMm = (gun.twistCalibers / 10) * caliberMm;
    const visualPitchPx = Math.max(10, visualPitchMm * scale);
    const omega = (2 * Math.PI) / visualPitchPx;
    for (const pass of ['back', 'front'] as const) {
      ctx.save();
      if (pass === 'back') {
        ctx.strokeStyle = '#808890';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 2]);
      } else {
        ctx.strokeStyle = '#000080';
        ctx.lineWidth = 1.3;
      }
      for (let k = 0; k < nGrooves; k++) {
        const phase = (2 * Math.PI * k) / nGrooves;
        let drawing = false;
        ctx.beginPath();
        for (let px = stripLeft; px <= stripRight; px += 2) {
          const theta = omega * (px - stripLeft) + phase;
          const isFront = Math.cos(theta) >= 0;
          const active = pass === 'front' ? isFront : !isFront;
          const py = riflingCenterY - riflingHalfH * Math.sin(theta);
          if (active) {
            if (!drawing) {
              ctx.moveTo(px, py);
              drawing = true;
            } else {
              ctx.lineTo(px, py);
            }
          } else {
            drawing = false;
          }
        }
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  ctx.fillStyle = '#000000';
  ctx.font = '11px Tahoma, sans-serif';
  const caption = isSmoothbore
    ? t(locale, 'sim_rifling_smoothbore')
    : t(locale, 'sim_rifling_caption', {
        twist: gun.twistCalibers,
        vis: (gun.twistCalibers / 10).toFixed(1),
        n: nGrooves,
      });
  ctx.fillText(caption, stripLeft, Math.max(13, topWallY - 6));

  // --- 2. Half-Cut Flying Body (upper half solid, lower half subtle 14% ghost) ---
  const toX = (z: number) => startX + (zMax - z) * scale;
  const toY = (r: number) => axisY - r * scale;

  // Lower half faint ghost
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, axisY, cssW, cssH - axisY);
  ctx.clip();
  ctx.globalAlpha = 0.14;
  drawRoundAt(ctx, flyGeom, materialMap, toX, toY);
  ctx.restore();

  // Upper half crisp solid
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, cssW, axisY);
  ctx.clip();
  drawRoundAt(ctx, flyGeom, materialMap, toX, toY);
  ctx.restore();

  // --- 3. Downward (+Y) Drag-per-Section Filled Curve ---
  if (ext.valid && ext.dragProfile.length >= 2) {
    const maxD = Math.max(1e-4, ...ext.dragProfile.map((p) => p.totalDensity));
    const xTip = toX(zMax);
    const xTail = toX(zMin);

    // Filled area under drag curve
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(toX(ext.dragProfile[0].z), axisY);
    for (const pt of ext.dragProfile) {
      const px = toX(pt.z);
      const py = axisY + (pt.totalDensity / maxD) * dragPlotH;
      ctx.lineTo(px, py);
    }
    ctx.lineTo(toX(ext.dragProfile[ext.dragProfile.length - 1].z), axisY);
    ctx.closePath();
    ctx.fillStyle = 'rgba(204, 32, 16, 0.22)';
    ctx.fill();

    // Crisp polyline border
    ctx.strokeStyle = '#cc0000';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ext.dragProfile.forEach((pt, idx) => {
      const px = toX(pt.z);
      const py = axisY + (pt.totalDensity / maxD) * dragPlotH;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    // Subtle label in lower-left
    ctx.fillStyle = '#800000';
    ctx.font = '10px Tahoma, sans-serif';
    ctx.fillText(
      t(locale, 'sim_drag_profile_lbl', {
        mach: ext.evalMach.toFixed(2),
        cd: ext.cdTotal.toFixed(3),
      }),
      Math.max(padX, Math.min(xTip, xTail)),
      Math.min(cssH - 6, axisY + dragPlotH + 13),
    );
    ctx.restore();
  }

  // Axis baseline (separating upper half-cut round & lower drag profile)
  ctx.save();
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(Math.max(padX - 6, toX(zMax) - 10), axisY);
  ctx.lineTo(Math.min(cssW - padX + 6, toX(zMin) + 10), axisY);
  ctx.stroke();
  ctx.restore();

  // --- 4. CoM (⊕) and Cp (◈) Markers on Axis ---
  if (ext.valid) {
    // CoM (navy ⊕)
    const comX = toX(ext.flyComZ);
    drawComMarker(ctx, comX, axisY, 'Cm');

    // Cp (dark green ◈ if behind CoM, crimson ◈ if ahead of CoM)
    const cpX = toX(ext.cpZ);
    const cpColor = ext.staticMarginCal >= 0 ? '#008000' : '#cc0000';
    drawCpMarker(ctx, cpX, axisY, cpColor, 'Cp');
  }
}

function drawComMarker(ctx: CanvasRenderingContext2D, cx: number, cy: number, label: string): void {
  const rad = 5;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.fillStyle = '#000080';
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, rad, -Math.PI / 2, 0);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, rad, Math.PI / 2, Math.PI);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#000080';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.stroke();
  ctx.font = 'bold 10px Tahoma, sans-serif';
  ctx.fillStyle = '#000080';
  ctx.textAlign = 'center';
  ctx.fillText(label, cx, cy - rad - 3);
  ctx.restore();
}

function drawCpMarker(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string,
  label: string,
): void {
  const r = 5;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r, cy);
  ctx.lineTo(cx, cy + r);
  ctx.lineTo(cx - r, cy);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.font = 'bold 10px Tahoma, sans-serif';
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.fillText(label, cx, cy + r + 10);
  ctx.restore();
}

/**
 * Chart 1: Split-Scale Stitched Internal + External Velocity (+ Bore Pressure in left slice).
 * Left 25% of X-axis = In-Bore (0..L_barrel); Right 75% = Atmospheric Flight (0..maxRangeM).
 */
function renderStitchedVelocityChart(
  canvas: HTMLCanvasElement,
  ib: InternalBallisticsResult,
  ext: ExternalBallisticsResult,
  locale: Locale,
): void {
  if (!ib.valid || !ext.valid) {
    drawRetroChart(canvas, {
      xMax: 1,
      xUnit: 'm',
      leftMax: 100,
      leftUnit: 'm/s',
      leftColor: '#000080',
      series: [],
      emptyMessage: t(locale, (ib.errorReason ?? ext.errorReason ?? 'err_sim_l1_blocked') as I18nKey),
    });
    return;
  }

  const SPLIT = 0.25;
  const barrelLen = Math.max(0.05, ib.barrelLengthM);
  const maxRange = Math.max(100, ext.maxRangeM);

  const velPts: { x: number; y: number }[] = [];
  const pPts: { x: number; y: number }[] = [];

  if (ib.mode !== 'pure_rocket' && ib.boreSamples.length >= 2) {
    for (const s of ib.boreSamples) {
      const nx = Math.min(SPLIT, (s.xM / barrelLen) * SPLIT);
      velPts.push({ x: nx, y: s.vMs });
      pPts.push({ x: nx, y: s.pBreechMPa });
    }
  } else {
    // Pure rocket tube launch ramp
    velPts.push({ x: 0, y: 0 });
    velPts.push({ x: SPLIT, y: ib.muzzleVelocityMs });
  }

  for (const s of ext.flightSamples) {
    const nx = SPLIT + Math.min(1, s.xM / maxRange) * (1 - SPLIT);
    velPts.push({ x: nx, y: s.vMs });
  }

  const vMax = Math.max(50, ib.muzzleVelocityMs, ext.peakFlightVelocityMs) * 1.15;
  const pMax = Math.max(10, ib.peakBreechPressureMPa) * 1.15;
  const hasPressure = pPts.length >= 2 && ib.peakBreechPressureMPa > 1;

  const series: ChartSeries[] = [
    {
      label: t(locale, 'sim_legend_vel'),
      axis: 'left',
      color: '#000080',
      lineWidth: 1.8,
      points: velPts,
    },
  ];
  if (hasPressure) {
    series.push({
      label: t(locale, 'sim_legend_pbreech'),
      axis: 'right',
      color: '#cc0000',
      lineWidth: 1.5,
      points: pPts,
    });
  }

  drawRetroChart(canvas, {
    xMin: 0,
    xMax: 1,
    xUnit: '',
    xTickFormatter: (nx: number) => {
      if (nx <= 0.01) return '0 m';
      if (Math.abs(nx - SPLIT) < 0.06) return `${barrelLen.toFixed(1)}m (${t(locale, 'sim_muzzle_short')})`;
      if (nx < SPLIT) return `${((nx / SPLIT) * barrelLen).toFixed(1)} m`;
      const rangeM = ((nx - SPLIT) / (1 - SPLIT)) * maxRange;
      return `${Math.round(rangeM)} m`;
    },
    leftMin: 0,
    leftMax: vMax,
    leftUnit: 'm/s',
    leftColor: '#000080',
    rightMin: hasPressure ? 0 : undefined,
    rightMax: hasPressure ? pMax : undefined,
    rightUnit: hasPressure ? 'MPa' : undefined,
    rightColor: '#cc0000',
    series,
    splitRegion: {
      xEnd: SPLIT,
      label: t(locale, 'sim_inbore_zone'),
      fill: '#f2efe6',
    },
    peakMarkers: hasPressure
      ? [
          {
            x: (ib.peakPressureAtM / barrelLen) * SPLIT,
            y: ib.peakBreechPressureMPa,
            axis: 'right',
            label: `${ib.peakBreechPressureMPa.toFixed(0)} MPa`,
            color: '#cc0000',
          },
        ]
      : undefined,
  });
}

/**
 * Compact 1D Win98-style Stability Gauge Bar:
 * Maps stability index onto [Unstable | Marginal | Stable] with two needles:
 * - Hollow gray marker (bottom): Aero Only (bare hull)
 * - Solid dark marker (top): Net (Aero + Spin)
 */
function renderStabilityGaugeCanvas(
  canvas: HTMLCanvasElement,
  ext: ExternalBallisticsResult,
  locale: Locale,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 340;
  const cssH = canvas.clientHeight || 58;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#d4d0c8';
  ctx.fillRect(0, 0, cssW, cssH);

  const padX = 12;
  const barY = 20;
  const barH = 16;
  const barW = Math.max(60, cssW - padX * 2);

  if (!ext.valid) {
    ctx.fillStyle = '#800000';
    ctx.font = '11px Tahoma, sans-serif';
    ctx.fillText(t(locale, (ext.errorReason ?? 'err_sim_l1_blocked') as I18nKey), padX, barY + 12);
    return;
  }

  // Normalized gauge scale in [0, 1]:
  // 0.00..0.40 = Unstable (red), 0.40..0.55 = Marginal (yellow), 0.55..1.00 = Stable (green)
  const xUnstabEnd = padX + barW * 0.4;
  const xMargEnd = padX + barW * 0.55;

  ctx.fillStyle = '#e8b4b4';
  ctx.fillRect(padX, barY, xUnstabEnd - padX, barH);
  ctx.fillStyle = '#f5e6a8';
  ctx.fillRect(xUnstabEnd, barY, xMargEnd - xUnstabEnd, barH);
  ctx.fillStyle = '#b7dfb7';
  ctx.fillRect(xMargEnd, barY, padX + barW - xMargEnd, barH);

  // Zone divider ticks
  ctx.strokeStyle = '#606060';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(Math.floor(xUnstabEnd) + 0.5, barY);
  ctx.lineTo(Math.floor(xUnstabEnd) + 0.5, barY + barH);
  ctx.moveTo(Math.floor(xMargEnd) + 0.5, barY);
  ctx.lineTo(Math.floor(xMargEnd) + 0.5, barY + barH);
  ctx.stroke();

  // Win98 sunken border around bar
  ctx.strokeStyle = '#808080';
  ctx.beginPath();
  ctx.moveTo(padX - 0.5, barY + barH + 0.5);
  ctx.lineTo(padX - 0.5, barY - 0.5);
  ctx.lineTo(padX + barW + 0.5, barY - 0.5);
  ctx.stroke();
  ctx.strokeStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(padX - 0.5, barY + barH + 0.5);
  ctx.lineTo(padX + barW + 0.5, barY + barH + 0.5);
  ctx.lineTo(padX + barW + 0.5, barY - 0.5);
  ctx.stroke();

  // Compute Aero-only and Net positions in [0, 1]
  let aeroPos: number;
  let netPos: number;
  let scaleTicks: { pos: number; label: string }[];

  if (ext.gyroStabilitySg !== null) {
    // Gyro-stabilized regime: map Sg in [0..3.0] -> [0..1], with Sg=1.0 @ 0.40, Sg=1.3 @ 0.55
    const mapSg = (sg: number) => {
      if (sg <= 1.0) return Math.max(0.02, sg * 0.4);
      if (sg <= 1.3) return 0.4 + ((sg - 1.0) / 0.3) * 0.15;
      return Math.min(0.98, 0.55 + ((sg - 1.3) / 1.7) * 0.43);
    };
    aeroPos = 0.04; // pure aero is overturning (Sg = 0)
    netPos = mapSg(ext.gyroStabilitySg);
    scaleTicks = [
      { pos: 0.0, label: 'Sg 0' },
      { pos: 0.4, label: '1.0' },
      { pos: 0.55, label: '1.3' },
      { pos: 1.0, label: '3.0+' },
    ];
  } else {
    // Statically stable regime (fins): map Static Margin in [-0.5d .. +2.5d]
    const mapSm = (sm: number) => {
      if (sm <= 0) return Math.max(0.02, 0.4 + sm * 0.4);
      if (sm <= 0.25) return 0.4 + (sm / 0.25) * 0.15;
      return Math.min(0.98, 0.55 + ((sm - 0.25) / 2.25) * 0.43);
    };
    aeroPos = mapSm(ext.staticMarginCal);
    netPos = Math.min(0.98, aeroPos + (ext.kGyroNmRad > 0 ? 0.06 : 0));
    scaleTicks = [
      { pos: 0.0, label: '-1d' },
      { pos: 0.4, label: '0d' },
      { pos: 0.55, label: '+0.25d' },
      { pos: 1.0, label: '+2.5d' },
    ];
  }

  // Aero-only hollow marker (bottom)
  const aeroX = padX + aeroPos * barW;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#505050';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(aeroX, barY + barH - 2);
  ctx.lineTo(aeroX - 5, barY + barH + 6);
  ctx.lineTo(aeroX + 5, barY + barH + 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Net (Aero + Spin) solid needle (top)
  const netX = padX + netPos * barW;
  const netColor =
    ext.stabilityStatus === 'stable'
      ? '#006400'
      : ext.stabilityStatus === 'marginal'
        ? '#8a6d00'
        : '#a00000';
  ctx.fillStyle = netColor;
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(netX, barY + 2);
  ctx.lineTo(netX - 6, barY - 8);
  ctx.lineTo(netX + 6, barY - 8);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Top caption next to needle
  ctx.font = 'bold 10px Tahoma, sans-serif';
  ctx.fillStyle = netColor;
  const netLabel =
    ext.gyroStabilitySg !== null
      ? `Net Sg=${ext.gyroStabilitySg.toFixed(2)}`
      : `Net SM=+${ext.staticMarginCal.toFixed(2)}d`;
  ctx.textAlign = netPos > 0.72 ? 'right' : 'left';
  ctx.fillText(netLabel, netPos > 0.72 ? netX - 8 : netX + 8, barY - 4);

  // Bottom scale ticks
  ctx.font = '10px Tahoma, sans-serif';
  ctx.fillStyle = '#333333';
  for (let i = 0; i < scaleTicks.length; i++) {
    const tk = scaleTicks[i];
    const tx = padX + tk.pos * barW;
    ctx.textAlign = i === 0 ? 'left' : i === scaleTicks.length - 1 ? 'right' : 'center';
    ctx.fillText(tk.label, tx, barY + barH + 17);
  }
  ctx.textAlign = 'left';
}

/**
 * Chart 3: Trajectory Drop y(x) (m) & Fall Angle (°) vs Range (m).
 */
function renderTrajectoryChart(
  canvas: HTMLCanvasElement,
  ext: ExternalBallisticsResult,
  locale: Locale,
): void {
  if (!ext.valid || ext.flightSamples.length < 2) {
    drawRetroChart(canvas, {
      xMax: ext.maxRangeM,
      xUnit: 'm',
      leftMin: -10,
      leftMax: 0,
      leftUnit: 'm',
      leftColor: '#cc0000',
      series: [],
      emptyMessage: t(locale, (ext.errorReason ?? 'err_sim_l1_blocked') as I18nKey),
    });
    return;
  }

  const pts = ext.flightSamples;
  const minDrop = Math.min(-0.5, ...pts.map((p) => p.yDropM)) * 1.12;
  const maxAngle = Math.max(1, ...pts.map((p) => p.fallAngleDeg)) * 1.15;

  drawRetroChart(canvas, {
    xMin: 0,
    xMax: Math.max(100, pts[pts.length - 1].xM),
    xUnit: 'm',
    xDecimals: 0,
    leftMin: minDrop,
    leftMax: 0,
    leftUnit: 'Drop m',
    leftColor: '#cc0000',
    rightMin: 0,
    rightMax: maxAngle,
    rightUnit: 'deg',
    rightColor: '#000080',
    series: [
      {
        label: t(locale, 'sim_legend_drop'),
        axis: 'left',
        color: '#cc0000',
        lineWidth: 1.8,
        points: pts.map((p) => ({ x: p.xM, y: p.yDropM })),
      },
      {
        label: t(locale, 'sim_legend_fall_angle'),
        axis: 'right',
        color: '#000080',
        dashed: true,
        lineWidth: 1.5,
        points: pts.map((p) => ({ x: p.xM, y: p.fallAngleDeg })),
      },
    ],
  });
}

export function renderSimulationView(container: HTMLElement, ctx: SimViewContext): void {
  const tr = (key: I18nKey, params?: Record<string, string | number>) =>
    t(ctx.locale, key, params);

  const matMap = new Map<string, Material>();
  for (const m of ctx.materials) matMap.set(m.id, m);

  const geom = computeGeometry(ctx.design);
  const mass: MassProperties = computeMassProperties(ctx.design, geom, matMap);
  ctx.sim.gun = clampGunConfig(ctx.sim.gun);
  ctx.sim.ext = clampExternalConfig(ctx.sim.ext);
  ctx.sim.targetRangeM = Math.max(0, Math.min(ctx.sim.ext.maxRangeM, Math.round(ctx.sim.targetRangeM || 0)));
  const gun = ctx.sim.gun;
  const extCfg = ctx.sim.ext;

  // Auto-configure Terminal sourceMode & fuzeMode when active round changes
  if (ctx.sim.lastSyncedRoundId !== ctx.design.id) {
    ctx.sim.lastSyncedRoundId = ctx.design.id;
    const hasShapedCharge = geom.warheadLayers.some((w) => w.kind === 'shaped_charge');
    ctx.sim.term.sourceMode = hasShapedCharge ? 'heat_transposed' : 'kinetic';
    if (hasShapedCharge) {
      ctx.sim.term.fuzeMode = 'impact';
    } else if (ctx.design.traits.fuze === 'base_delay') {
      ctx.sim.term.fuzeMode = 'base_delay';
    } else if (ctx.design.traits.fuze === 'none') {
      ctx.sim.term.fuzeMode = 'none';
    } else {
      ctx.sim.term.fuzeMode = 'impact';
    }
    ctx.sim.pipeFromBallistics = true;
  }

  // Run Stage 1 (Ballistics) up front so Stage 2 (HEAT) & Stage 3 (Terminal) can pipe live velocity
  const ibPipe = simulateInternalBallistics(ctx.design, geom, mass, matMap, gun);
  const ebPipe = simulateExternalBallistics(ctx.design, geom, mass, matMap, ibPipe, extCfg);
  const pipedVelMs = Math.round(sampleFlightVelocityAtRange(ibPipe, ebPipe, ctx.sim.targetRangeM));
  if (ctx.sim.pipeFromBallistics) {
    ctx.sim.heat.warheadVelocityMs = pipedVelMs;
    ctx.sim.term.impactVelocityMs = Math.max(50, pipedVelMs);
  }

  const barrelMm = Math.round(gun.barrelCalibers * geom.summary.warheadMaxDiameter);
  const activeTab = ctx.sim.subTab;

  container.innerHTML = `
    <div class="sim-shell">
      <div class="sim-subtabs">
        <button class="sim-subtab ${activeTab === 'ballistics' ? 'active' : ''}" data-subtab="ballistics">${tr('sim_tab_ballistics')}</button>
        <button class="sim-subtab ${activeTab === 'heat' ? 'active' : ''}" data-subtab="heat">${tr('sim_tab_heat')}</button>
        <button class="sim-subtab ${activeTab === 'terminal' ? 'active' : ''}" data-subtab="terminal">${tr('sim_tab_terminal')}</button>
      </div>
      <div id="sim-subtab-body"></div>
    </div>
  `;

  container.querySelectorAll<HTMLButtonElement>('.sim-subtab[data-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.subtab as SimSubTab;
      if (next === ctx.sim.subTab) return;
      ctx.sim.subTab = next;
      renderSimulationView(container, ctx);
    });
  });

  const bodyEl = container.querySelector<HTMLElement>('#sim-subtab-body');
  if (!bodyEl) return;

  if (activeTab === 'heat') {
    renderHeatSubView(bodyEl, {
      locale: ctx.locale,
      design: ctx.design,
      geom,
      mass,
      matMap,
      heat: ctx.sim.heat,
      pipedRangeM: ctx.sim.targetRangeM,
      pipedVelMs,
      pipeEnabled: ctx.sim.pipeFromBallistics,
      onTogglePipe: (en) => {
        ctx.sim.pipeFromBallistics = en;
        if (en) ctx.sim.heat.warheadVelocityMs = pipedVelMs;
      },
    });
    return;
  }

  if (activeTab === 'terminal') {
    const sampleVelAt = (rangeM: number) =>
      Math.round(sampleFlightVelocityAtRange(ibPipe, ebPipe, rangeM));

    renderTerminalSubView(bodyEl, {
      locale: ctx.locale,
      design: ctx.design,
      geom,
      mass,
      materials: ctx.materials,
      matMap,
      term: ctx.sim.term,
      heat: ctx.sim.heat,
      maxRangeM: extCfg.maxRangeM,
      targetRangeM: ctx.sim.targetRangeM,
      pipeEnabled: ctx.sim.pipeFromBallistics,
      sampleVelAtRange: sampleVelAt,
      onRangeChange: (r) => {
        ctx.sim.targetRangeM = r;
        if (ctx.sim.pipeFromBallistics) {
          const v = sampleVelAt(r);
          ctx.sim.heat.warheadVelocityMs = v;
          ctx.sim.term.impactVelocityMs = Math.max(50, v);
        }
      },
      onTogglePipe: (en) => {
        ctx.sim.pipeFromBallistics = en;
        if (en) {
          const v = sampleVelAt(ctx.sim.targetRangeM);
          ctx.sim.heat.warheadVelocityMs = v;
          ctx.sim.term.impactVelocityMs = Math.max(50, v);
        }
      },
    });
    return;
  }

  bodyEl.innerHTML = `
      <div class="sim-workspace">
        <div class="sim-col-left">
          <fieldset>
            <legend>${tr('sim_sec_gun')}</legend>
            <div class="sim-form-grid">
              <label>${tr('sim_barrel_len')}
                <span class="sim-input-unit">
                  <input id="sim-barrel-cal" type="number" step="1" min="5" max="150" value="${gun.barrelCalibers}" /> d
                  <span id="sim-barrel-mm" class="sim-hint-val">(${barrelMm} mm)</span>
                </span>
              </label>
              <label>${tr('sim_twist_rate')}
                <span class="sim-input-unit">
                  <input id="sim-twist-cal" type="number" step="1" min="0" max="120" value="${gun.twistCalibers}" /> d
                  <span id="sim-twist-hint" class="sim-hint-val">${gun.twistCalibers === 0 ? tr('sim_smoothbore_tag') : `1:${gun.twistCalibers}d`}</span>
                </span>
              </label>
              <label>${tr('sim_max_range')}
                <span class="sim-input-unit">
                  <input id="sim-max-range" type="number" step="100" min="200" max="10000" value="${extCfg.maxRangeM}" /> m
                  <span class="sim-hint-val">0° ISA</span>
                </span>
              </label>
            </div>
            <div class="sim-note">${tr('sim_ib_assumptions')}</div>
          </fieldset>

          <fieldset>
            <legend>${tr('sim_sec_outputs')}</legend>
            <div id="sim-metrics-grid" class="summary-grid"></div>
          </fieldset>

          <fieldset>
            <legend>${tr('sim_sec_stability')}</legend>
            <div class="row" style="margin-bottom: 4px;">
              <span style="font-size: 11px; color: #333;">▼ ${tr('sim_stab_net')} &nbsp;|&nbsp; △ ${tr('sim_stab_aero_only')}</span>
              <span id="sim-stab-badge" class="stab-badge"></span>
            </div>
            <div class="canvas-frame">
              <canvas id="sim-stability-canvas" style="height: 58px;"></canvas>
            </div>
          </fieldset>

          <fieldset id="sim-rocket-fieldset" style="display: none;">
            <legend>${tr('sim_sec_rockets')}</legend>
            <div id="sim-rocket-table"></div>
          </fieldset>
        </div>

        <div class="sim-col-right">
          <fieldset>
            <legend>${tr('sim_sec_visual_aero')}</legend>
            <div class="canvas-frame">
              <canvas id="sim-round-canvas" style="height: 290px;"></canvas>
            </div>
          </fieldset>

          <div class="sim-charts-row">
            <fieldset>
              <legend>${tr('sim_sec_stitched_curve')}</legend>
              <div class="canvas-frame">
                <canvas id="sim-stitched-canvas" style="height: 215px;"></canvas>
              </div>
            </fieldset>

            <fieldset>
              <legend>${tr('sim_sec_trajectory')}</legend>
              <div class="canvas-frame">
                <canvas id="sim-traj-canvas" style="height: 215px;"></canvas>
              </div>
            </fieldset>
          </div>

          <fieldset>
            <legend>${tr('sim_sec_range_table')}</legend>
            <div id="sim-range-table"></div>
          </fieldset>
        </div>
      </div>
  `;

  function updateSimOutputs(): void {
    ctx.sim.gun = clampGunConfig(ctx.sim.gun);
    ctx.sim.ext = clampExternalConfig(ctx.sim.ext);
    const curGun = ctx.sim.gun;
    const curExt = ctx.sim.ext;

    const ib = simulateInternalBallistics(ctx.design, geom, mass, matMap, curGun);
    const ext = simulateExternalBallistics(ctx.design, geom, mass, matMap, ib, curExt);

    const barrelMmEl = container.querySelector<HTMLElement>('#sim-barrel-mm');
    if (barrelMmEl) barrelMmEl.textContent = `(${Math.round(ib.barrelLengthM * 1000)} mm)`;

    const twistHintEl = container.querySelector<HTMLElement>('#sim-twist-hint');
    if (twistHintEl) {
      twistHintEl.textContent =
        curGun.twistCalibers === 0 ? tr('sim_smoothbore_tag') : `1:${curGun.twistCalibers}d`;
    }

    // Metrics summary
    const metricsEl = container.querySelector<HTMLElement>('#sim-metrics-grid');
    if (metricsEl) {
      if (!ib.valid || !ext.valid) {
        metricsEl.innerHTML = `<div class="diag-error" style="grid-column: 1 / -1;">${escapeHtml(
          tr((ib.errorReason ?? ext.errorReason ?? 'err_sim_l1_blocked') as I18nKey),
        )}</div>`;
      } else {
        const modeLabel =
          ib.mode === 'pure_rocket'
            ? tr('sim_mode_rocket')
            : ib.mode === 'hybrid'
              ? tr('sim_mode_hybrid')
              : tr('sim_mode_gun');
        const spinStr = ib.isSmoothbore
          ? tr('sim_smoothbore_tag')
          : `${Math.round(ib.spinRpm).toLocaleString()} RPM`;
        const riflingStr = ib.isSmoothbore
          ? '0 (0.0%)'
          : `${ib.riflingLossKJ.toFixed(1)} kJ (${ib.riflingLossPct.toFixed(1)}%)`;
        const pPeakStr =
          ib.mode === 'pure_rocket' ? '—' : `${ib.peakBreechPressureMPa.toFixed(1)} MPa`;
        const sgStr =
          ext.gyroStabilitySg === null
            ? `SM +${ext.staticMarginCal.toFixed(2)} d`
            : `Sg = ${ext.gyroStabilitySg.toFixed(2)}`;
        const trimItem =
          ib.mode === 'pure_rocket'
            ? `<div class="summary-item"><span>${tr('sim_out_trim_aoa')}</span><span class="summary-val">${ext.maxTrimAoADeg.toFixed(1)}°</span></div>`
            : `<div class="summary-item"><span>${tr('sim_out_recoil')}</span><span class="summary-val">${ib.recoilImpulseKNs.toFixed(2)} kN·s</span></div>`;

        metricsEl.innerHTML = `
          <div class="summary-item"><span>${tr('sim_out_mode')}</span><span class="summary-val">${modeLabel}</span></div>
          <div class="summary-item"><span>${tr('sim_out_caliber')}</span><span class="summary-val">${ib.caliberMm} mm / L${curGun.barrelCalibers}</span></div>
          <div class="summary-item"><span>${tr('sim_out_v0')}</span><span class="summary-val">${ib.muzzleVelocityMs.toFixed(1)} m/s</span></div>
          <div class="summary-item"><span>${tr('sim_out_vpeak_air')}</span><span class="summary-val">${ext.peakFlightVelocityMs.toFixed(1)} m/s</span></div>
          <div class="summary-item"><span>${tr('sim_out_e0')}</span><span class="summary-val">${ib.flightMuzzleEnergyMJ.toFixed(2)} MJ</span></div>
          <div class="summary-item"><span>${tr('sim_out_ppeak')}</span><span class="summary-val">${pPeakStr}</span></div>
          <div class="summary-item"><span>${tr('sim_out_spin')}</span><span class="summary-val">${spinStr}</span></div>
          <div class="summary-item"><span>${tr('sim_out_rifling_loss')}</span><span class="summary-val">${riflingStr}</span></div>
          <div class="summary-item"><span>${tr('sim_out_cd')}</span><span class="summary-val">${ext.cdTotal.toFixed(3)} (M${ext.evalMach.toFixed(2)})</span></div>
          <div class="summary-item"><span>${tr('sim_out_cd_parts')}</span><span class="summary-val">W:${ext.cdWave.toFixed(2)} F:${ext.cdFriction.toFixed(2)} B:${ext.cdBase.toFixed(2)}</span></div>
          <div class="summary-item"><span>${tr('sim_out_com_cp')}</span><span class="summary-val">${ext.flyComZ.toFixed(0)} / ${ext.cpZ.toFixed(0)} mm</span></div>
          <div class="summary-item"><span>${tr('sim_out_stab')}</span><span class="summary-val">${sgStr}</span></div>
          ${trimItem}
          <div class="summary-item"><span>${tr('sim_out_amax')}</span><span class="summary-val">${Math.round(ib.peakAccelG).toLocaleString()} g</span></div>
        `;
      }
    }

    // Stability badge
    const badgeEl = container.querySelector<HTMLElement>('#sim-stab-badge');
    if (badgeEl) {
      if (!ext.valid) {
        badgeEl.textContent = '';
        badgeEl.className = 'stab-badge';
      } else {
        const key: I18nKey =
          ext.stabilityStatus === 'stable'
            ? 'sim_stab_ok'
            : ext.stabilityStatus === 'marginal'
              ? 'sim_stab_marginal'
              : 'sim_stab_unstable';
        badgeEl.textContent = tr(key);
        badgeEl.className = `stab-badge ${ext.stabilityStatus}`;
      }
    }

    // Rocket stages table
    const rocketFs = container.querySelector<HTMLElement>('#sim-rocket-fieldset');
    const rocketTbl = container.querySelector<HTMLElement>('#sim-rocket-table');
    if (rocketFs && rocketTbl) {
      if (ib.valid && ib.rocketStages.length > 0) {
        rocketFs.style.display = '';
        rocketTbl.innerHTML = `
          <table class="data-table">
            <thead>
              <tr>
                <th>${tr('col_idx')}</th>
                <th>${tr('sim_rkt_mass')}</th>
                <th>${tr('col_burn')}</th>
                <th>Isp (s)</th>
                <th>${tr('sim_rkt_thrust')}</th>
                <th>Δv<sub>vac</sub></th>
              </tr>
            </thead>
            <tbody>
              ${ib.rocketStages
                .map(
                  (st) => `
                <tr>
                  <td>#${st.stageIndex}</td>
                  <td>${formatMass(st.propMassKg)}</td>
                  <td>${st.burnTimeS.toFixed(2)} s</td>
                  <td>${st.ispS.toFixed(0)}</td>
                  <td>${st.thrustKN.toFixed(1)} kN</td>
                  <td>+${st.deltaVMs.toFixed(0)} m/s</td>
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        `;
      } else {
        rocketFs.style.display = 'none';
      }
    }

    // Range table
    const rangeTblEl = container.querySelector<HTMLElement>('#sim-range-table');
    if (rangeTblEl) {
      if (ext.valid && ext.rangeTable.length > 0) {
        const showTrim = ib.mode === 'pure_rocket';
        rangeTblEl.innerHTML = `
          <table class="data-table">
            <thead>
              <tr>
                <th>${tr('sim_rt_range')}</th>
                <th>${tr('sim_rt_vel')}</th>
                <th>Mach</th>
                <th>${tr('sim_rt_drop')}</th>
                <th>${tr('sim_rt_angle')}</th>
                <th>${tr('sim_rt_time')}</th>
                <th>KE (MJ)</th>
                ${showTrim ? `<th>AoA</th>` : ''}
              </tr>
            </thead>
            <tbody>
              ${ext.rangeTable
                .map(
                  (row) => `
                <tr>
                  <td>${row.rangeM} m</td>
                  <td>${row.vMs.toFixed(0)} m/s</td>
                  <td>${row.mach.toFixed(2)}</td>
                  <td>${row.dropM.toFixed(2)} m</td>
                  <td>${row.fallAngleDeg.toFixed(2)}°</td>
                  <td>${row.timeS.toFixed(2)} s</td>
                  <td>${row.energyMJ.toFixed(2)}</td>
                  ${showTrim ? `<td>${row.trimAoADeg.toFixed(1)}°</td>` : ''}
                </tr>
              `,
                )
                .join('')}
            </tbody>
          </table>
        `;
      } else {
        rangeTblEl.innerHTML = '';
      }
    }

    // Canvases
    const roundCanvas = container.querySelector<HTMLCanvasElement>('#sim-round-canvas');
    if (roundCanvas) {
      renderAeroAndRiflingCanvas(roundCanvas, geom, matMap, curGun, ext, ctx.locale);
    }

    const stitchedCanvas = container.querySelector<HTMLCanvasElement>('#sim-stitched-canvas');
    if (stitchedCanvas) {
      renderStitchedVelocityChart(stitchedCanvas, ib, ext, ctx.locale);
    }

    const stabCanvas = container.querySelector<HTMLCanvasElement>('#sim-stability-canvas');
    if (stabCanvas) {
      renderStabilityGaugeCanvas(stabCanvas, ext, ctx.locale);
    }

    const trajCanvas = container.querySelector<HTMLCanvasElement>('#sim-traj-canvas');
    if (trajCanvas) {
      renderTrajectoryChart(trajCanvas, ext, ctx.locale);
    }
  }

  // Bind inputs
  const barrelInp = container.querySelector<HTMLInputElement>('#sim-barrel-cal');
  barrelInp?.addEventListener('input', () => {
    const val = parseInt(barrelInp.value, 10);
    if (Number.isFinite(val)) {
      ctx.sim.gun.barrelCalibers = Math.max(5, Math.min(150, val));
      updateSimOutputs();
    }
  });
  barrelInp?.addEventListener('change', () => {
    ctx.sim.gun = clampGunConfig(ctx.sim.gun);
    barrelInp.value = String(ctx.sim.gun.barrelCalibers);
    updateSimOutputs();
  });

  const twistInp = container.querySelector<HTMLInputElement>('#sim-twist-cal');
  twistInp?.addEventListener('input', () => {
    const val = parseInt(twistInp.value, 10);
    if (Number.isFinite(val)) {
      ctx.sim.gun.twistCalibers = Math.max(0, Math.min(120, val));
      updateSimOutputs();
    }
  });
  twistInp?.addEventListener('change', () => {
    ctx.sim.gun = clampGunConfig(ctx.sim.gun);
    twistInp.value = String(ctx.sim.gun.twistCalibers);
    updateSimOutputs();
  });

  const rangeInp = container.querySelector<HTMLInputElement>('#sim-max-range');
  rangeInp?.addEventListener('input', () => {
    const val = parseInt(rangeInp.value, 10);
    if (Number.isFinite(val)) {
      ctx.sim.ext.maxRangeM = Math.max(200, Math.min(10000, val));
      updateSimOutputs();
    }
  });
  rangeInp?.addEventListener('change', () => {
    ctx.sim.ext = clampExternalConfig(ctx.sim.ext);
    rangeInp.value = String(ctx.sim.ext.maxRangeM);
    updateSimOutputs();
  });

  updateSimOutputs();
}
