import { t, type I18nKey, type Locale } from '../i18n';
import { computeGeometry, type ComputedGeometry } from '../model/geometry';
import { computeMassProperties, type MassProperties } from '../model/mass';
import {
  clampGunConfig,
  simulateInternalBallistics,
  type GunConfig,
  type InternalBallisticsResult,
} from '../model/sim/internalBallistics';
import type { AmmoDesign, Material } from '../model/types';
import { drawRoundAt } from './canvas';
import { escapeHtml, formatMass } from './helpers';

export type SimSubTab = 'internal';
export type CurveXAxis = 'travel' | 'time';

export interface SimViewState {
  subTab: SimSubTab;
  gun: GunConfig;
  curveXAxis: CurveXAxis;
}

export function createSimViewState(): SimViewState {
  return {
    subTab: 'internal',
    gun: {
      barrelCalibers: 48,
      twistCalibers: 25,
      grooveCount: 6,
    },
    curveXAxis: 'travel',
  };
}

export interface SimViewContext {
  locale: Locale;
  design: AmmoDesign;
  materials: Material[];
  sim: SimViewState;
}

const CANVAS_BG = '#eef4f5';

/**
 * Draws the complete round (no grid, no reference lines) with the n-groove
 * sinusoidal rifling projection in the blank area above the round.
 */
function renderRoundAndRiflingCanvas(
  canvas: HTMLCanvasElement,
  geom: ComputedGeometry,
  materialMap: Map<string, Material>,
  gun: GunConfig,
  locale: Locale,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 300;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = CANVAS_BG;
  ctx.fillRect(0, 0, cssW, cssH);

  const { zMin, zMax, rMax } = geom.bounds;
  const spanZ = Math.max(10, zMax - zMin);
  const caliberMm = Math.max(1, geom.summary.warheadMaxDiameter);
  const boreRadiusMm = caliberMm / 2;

  // Allocate upper strip for rifling projection and lower area for complete round
  const padX = 28;
  const padTop = 26;
  const padBottom = 20;
  const gapBetween = 18;
  const availW = Math.max(80, cssW - padX * 2);
  const availH = Math.max(80, cssH - padTop - padBottom - gapBetween);

  // Total vertical world span: bore diameter (rifling strip) + round max diameter
  const totalWorldH = Math.max(20, boreRadiusMm * 2 + rMax * 2);
  const scale = Math.min(availW / spanZ, availH / totalWorldH);

  const drawW = spanZ * scale;
  const startX = padX + (availW - drawW) / 2;

  const riflingHalfH = Math.max(14, Math.min(availH * 0.34, boreRadiusMm * scale));
  const roundHalfH = Math.max(10, rMax * scale);
  const contentH = riflingHalfH * 2 + gapBetween + roundHalfH * 2;
  const topY = padTop + Math.max(0, (availH - contentH) * 0.5);

  const riflingCenterY = topY + riflingHalfH;
  const roundCenterY = topY + riflingHalfH * 2 + gapBetween + roundHalfH;

  // --- 1. Upper Rifling Projection (parallel to round axis) ---
  const stripLeft = padX;
  const stripRight = cssW - padX;
  const nGrooves = gun.grooveCount;
  const isSmoothbore = gun.twistCalibers === 0;

  // Subtle bore background band
  ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.fillRect(stripLeft, riflingCenterY - riflingHalfH, stripRight - stripLeft, riflingHalfH * 2);

  // Bore wall lines
  ctx.strokeStyle = '#334e68';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(stripLeft, riflingCenterY - riflingHalfH);
  ctx.lineTo(stripRight, riflingCenterY - riflingHalfH);
  ctx.moveTo(stripLeft, riflingCenterY + riflingHalfH);
  ctx.lineTo(stripRight, riflingCenterY + riflingHalfH);
  ctx.stroke();

  if (isSmoothbore) {
    // Limit pitch -> infinity: straight parallel horizontal lines
    ctx.save();
    ctx.strokeStyle = 'rgba(42, 82, 118, 0.35)';
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    for (let k = 0; k < nGrooves; k++) {
      const y = riflingCenterY + riflingHalfH * Math.sin((2 * Math.PI * k) / nGrooves);
      ctx.beginPath();
      ctx.moveTo(stripLeft, y);
      ctx.lineTo(stripRight, y);
      ctx.stroke();
    }
    ctx.restore();
  } else {
    // 10x visual exaggeration: e.g. 25d -> 2.5d
    const visualPitchMm = (gun.twistCalibers / 10) * caliberMm;
    const visualPitchPx = Math.max(10, visualPitchMm * scale);
    const omega = (2 * Math.PI) / visualPitchPx;
    const sampleStepPx = 2;

    // Two passes: back-side (cos < 0) faint dashed, then front-side (cos >= 0) crisp solid
    for (const pass of ['back', 'front'] as const) {
      ctx.save();
      if (pass === 'back') {
        ctx.strokeStyle = 'rgba(65, 95, 120, 0.32)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
      } else {
        ctx.strokeStyle = '#1b4965';
        ctx.lineWidth = 1.35;
      }

      for (let k = 0; k < nGrooves; k++) {
        const phase = (2 * Math.PI * k) / nGrooves;
        let drawing = false;
        ctx.beginPath();
        for (let px = stripLeft; px <= stripRight; px += sampleStepPx) {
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

  // Strip caption
  ctx.fillStyle = '#243b53';
  ctx.font = '11px Tahoma, sans-serif';
  const caption = isSmoothbore
    ? t(locale, 'sim_rifling_smoothbore')
    : t(locale, 'sim_rifling_caption', {
        twist: gun.twistCalibers,
        vis: (gun.twistCalibers / 10).toFixed(1),
        n: nGrooves,
      });
  ctx.fillText(caption, stripLeft, Math.max(13, riflingCenterY - riflingHalfH - 6));

  // --- 2. Complete Round (no grid, no reference lines) ---
  const toX = (z: number) => startX + (zMax - z) * scale;
  const toY = (r: number) => roundCenterY - r * scale;
  drawRoundAt(ctx, geom, materialMap, toX, toY);
}

/**
 * Draws the Gun Bore Pressure & Velocity vs Travel/Time curve.
 */
function renderBoreCurveCanvas(
  canvas: HTMLCanvasElement,
  res: InternalBallisticsResult,
  xAxis: CurveXAxis,
  locale: Locale,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 220;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cssW, cssH);

  const padL = 52;
  const padR = 54;
  const padT = 24;
  const padB = 30;
  const plotW = Math.max(40, cssW - padL - padR);
  const plotH = Math.max(40, cssH - padT - padB);

  if (!res.valid) {
    ctx.fillStyle = '#8b1e1e';
    ctx.font = '12px Tahoma, sans-serif';
    ctx.fillText(t(locale, (res.errorReason ?? 'err_sim_l1_blocked') as I18nKey), padL, padT + 20);
    return;
  }

  // Plot frame & subtle horizontal ticks
  ctx.strokeStyle = '#d8dee2';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padT + (plotH * i) / 4;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
  }
  ctx.strokeStyle = '#666666';
  ctx.strokeRect(padL, padT, plotW, plotH);

  const pts = res.boreSamples;
  if (pts.length < 2) return;

  const getX = (p: (typeof pts)[number]) => (xAxis === 'travel' ? p.xM : p.tMs);
  const xMax = Math.max(1e-4, getX(pts[pts.length - 1]));
  const pMax = Math.max(10, res.peakBreechPressureMPa) * 1.15;
  const vMax = Math.max(10, res.muzzleVelocityMs) * 1.15;

  const toPx = (val: number) => padL + (val / xMax) * plotW;
  const toPyP = (p: number) => padT + plotH - (p / pMax) * plotH;
  const toPyV = (v: number) => padT + plotH - (v / vMax) * plotH;

  // Burnout vertical line (if complete before muzzle)
  if (res.burnoutTravelM !== null) {
    const burnoutSample = pts.find((p) => p.burnFrac >= 0.999);
    const bx = burnoutSample ? getX(burnoutSample) : res.burnoutTravelM;
    if (bx > 0 && bx < xMax) {
      const px = toPx(bx);
      ctx.save();
      ctx.strokeStyle = '#7c8b95';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(px, padT);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = '#52606d';
      ctx.font = '10px Tahoma, sans-serif';
      ctx.fillText(t(locale, 'sim_burnout'), px + 3, padT + 12);
      ctx.restore();
    }
  }

  // Base pressure (dashed lighter red)
  ctx.save();
  ctx.strokeStyle = '#e57373';
  ctx.lineWidth = 1.3;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  pts.forEach((p, idx) => {
    const px = toPx(getX(p));
    const py = toPyP(p.pBaseMPa);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();
  ctx.restore();

  // Breech pressure (solid crimson)
  ctx.strokeStyle = '#c62828';
  ctx.lineWidth = 2;
  ctx.beginPath();
  pts.forEach((p, idx) => {
    const px = toPx(getX(p));
    const py = toPyP(p.pBreechMPa);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();

  // Velocity (solid blue)
  ctx.strokeStyle = '#1565c0';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  pts.forEach((p, idx) => {
    const px = toPx(getX(p));
    const py = toPyV(p.vMs);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();

  // Peak pressure dot & label
  const peakXVal = xAxis === 'travel' ? res.peakPressureAtM : res.peakPressureAtMs;
  const peakPx = toPx(peakXVal);
  const peakPy = toPyP(res.peakBreechPressureMPa);
  ctx.fillStyle = '#c62828';
  ctx.beginPath();
  ctx.arc(peakPx, peakPy, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = '10px Tahoma, sans-serif';
  const peakText = `${res.peakBreechPressureMPa.toFixed(0)} MPa`;
  ctx.fillText(peakText, Math.min(padL + plotW - 64, peakPx + 6), Math.max(padT + 11, peakPy - 4));

  drawAxisLabels(ctx, padL, padT, plotW, plotH, {
    leftMax: pMax,
    leftUnit: 'MPa',
    leftColor: '#c62828',
    rightMax: vMax,
    rightUnit: 'm/s',
    rightColor: '#1565c0',
    xMax,
    xUnit: xAxis === 'travel' ? 'm' : 'ms',
    legend: `${t(locale, 'sim_legend_pbreech')}  |  ${t(locale, 'sim_legend_pbase')}  |  ${t(locale, 'sim_legend_vel')}`,
  });
}

/**
 * Draws the Rocket Boost Velocity (m/s) & Acceleration (g) vs Time (s) curve.
 */
function renderRocketCurveCanvas(
  canvas: HTMLCanvasElement,
  res: InternalBallisticsResult,
  locale: Locale,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 200;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cssW, cssH);

  const padL = 52;
  const padR = 54;
  const padT = 24;
  const padB = 30;
  const plotW = Math.max(40, cssW - padL - padR);
  const plotH = Math.max(40, cssH - padT - padB);

  const pts = res.rocketSamples;
  if (!res.valid || pts.length < 2) return;

  ctx.strokeStyle = '#d8dee2';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padT + (plotH * i) / 4;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
  }
  ctx.strokeStyle = '#666666';
  ctx.strokeRect(padL, padT, plotW, plotH);

  const xMax = Math.max(1e-4, pts[pts.length - 1].tS);
  const vMax = Math.max(10, ...pts.map((p) => p.vMs)) * 1.12;
  const aMax = Math.max(1, ...pts.map((p) => p.accelG)) * 1.15;

  const toPx = (x: number) => padL + (x / xMax) * plotW;
  const toPyV = (v: number) => padT + plotH - (v / vMax) * plotH;
  const toPyA = (a: number) => padT + plotH - (a / aMax) * plotH;

  // Velocity curve (blue)
  ctx.strokeStyle = '#1565c0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  pts.forEach((p, idx) => {
    const px = toPx(p.tS);
    const py = toPyV(p.vMs);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();

  // Acceleration curve (orange-red dashed)
  ctx.save();
  ctx.strokeStyle = '#d84315';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  pts.forEach((p, idx) => {
    const px = toPx(p.tS);
    const py = toPyA(p.accelG);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.stroke();
  ctx.restore();

  drawAxisLabels(ctx, padL, padT, plotW, plotH, {
    leftMax: vMax,
    leftUnit: 'm/s',
    leftColor: '#1565c0',
    rightMax: aMax,
    rightUnit: 'g',
    rightColor: '#d84315',
    xMax,
    xUnit: 's',
    legend: `${t(locale, 'sim_legend_rocket_v')}  |  ${t(locale, 'sim_legend_rocket_a')}`,
  });
}

function drawAxisLabels(
  ctx: CanvasRenderingContext2D,
  padL: number,
  padT: number,
  plotW: number,
  plotH: number,
  cfg: {
    leftMax: number;
    leftUnit: string;
    leftColor: string;
    rightMax: number;
    rightUnit: string;
    rightColor: string;
    xMax: number;
    xUnit: string;
    legend: string;
  },
): void {
  ctx.font = '10px Tahoma, sans-serif';

  // Left Y ticks
  ctx.fillStyle = cfg.leftColor;
  ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const val = (cfg.leftMax * (4 - i)) / 4;
    const y = padT + (plotH * i) / 4 + 3;
    ctx.fillText(val >= 100 ? val.toFixed(0) : val.toFixed(1), padL - 5, y);
  }
  ctx.textAlign = 'left';
  ctx.fillText(cfg.leftUnit, 4, padT - 7);

  // Right Y ticks
  ctx.fillStyle = cfg.rightColor;
  for (let i = 0; i <= 4; i++) {
    const val = (cfg.rightMax * (4 - i)) / 4;
    const y = padT + (plotH * i) / 4 + 3;
    ctx.fillText(val >= 100 ? val.toFixed(0) : val.toFixed(1), padL + plotW + 5, y);
  }
  ctx.textAlign = 'right';
  ctx.fillText(cfg.rightUnit, padL + plotW + 48, padT - 7);

  // X ticks
  ctx.fillStyle = '#333333';
  ctx.textAlign = 'center';
  for (let i = 0; i <= 4; i++) {
    const val = (cfg.xMax * i) / 4;
    const x = padL + (plotW * i) / 4;
    ctx.fillText(`${val.toFixed(2)} ${cfg.xUnit}`, x, padT + plotH + 15);
  }

  // Top legend
  ctx.fillStyle = '#222222';
  ctx.textAlign = 'center';
  ctx.fillText(cfg.legend, padL + plotW / 2, padT - 7);
  ctx.textAlign = 'left';
}

export function renderSimulationView(container: HTMLElement, ctx: SimViewContext): void {
  const tr = (key: I18nKey, params?: Record<string, string | number>) =>
    t(ctx.locale, key, params);

  const matMap = new Map<string, Material>();
  for (const m of ctx.materials) matMap.set(m.id, m);

  const geom = computeGeometry(ctx.design);
  const mass: MassProperties = computeMassProperties(ctx.design, geom, matMap);
  const gun = clampGunConfig(ctx.sim.gun);
  ctx.sim.gun = gun;

  const barrelMm = Math.round(gun.barrelCalibers * geom.summary.warheadMaxDiameter);

  container.innerHTML = `
    <div class="sim-shell">
      <div class="sim-subtabs">
        <button class="sim-subtab active" data-subtab="internal">${tr('sim_tab_internal')}</button>
        <button class="sim-subtab" disabled title="${tr('sim_coming_soon')}">${tr('sim_tab_external')}</button>
        <button class="sim-subtab" disabled title="${tr('sim_coming_soon')}">${tr('sim_tab_heat')}</button>
        <button class="sim-subtab" disabled title="${tr('sim_coming_soon')}">${tr('sim_tab_ke')}</button>
        <button class="sim-subtab" disabled title="${tr('sim_coming_soon')}">${tr('sim_tab_he')}</button>
      </div>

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
            </div>
            <div class="sim-note">${tr('sim_ib_assumptions')}</div>
          </fieldset>

          <fieldset>
            <legend>${tr('sim_sec_outputs')}</legend>
            <div id="sim-metrics-grid" class="summary-grid"></div>
          </fieldset>

          <fieldset id="sim-rocket-fieldset" style="display: none;">
            <legend>${tr('sim_sec_rockets')}</legend>
            <div id="sim-rocket-table"></div>
          </fieldset>
        </div>

        <div class="sim-col-right">
          <fieldset>
            <legend>${tr('sim_sec_visual')}</legend>
            <div class="canvas-frame">
              <canvas id="sim-round-canvas" style="height: 290px;"></canvas>
            </div>
          </fieldset>

          <fieldset id="sim-bore-curve-fs">
            <legend>${tr('sim_sec_curve')}</legend>
            <div class="row" id="sim-curve-toolbar">
              <span>${tr('sim_xaxis')}:</span>
              <label><input type="radio" name="sim-xaxis" value="travel" ${ctx.sim.curveXAxis === 'travel' ? 'checked' : ''} /> ${tr('sim_xaxis_travel')}</label>
              <label><input type="radio" name="sim-xaxis" value="time" ${ctx.sim.curveXAxis === 'time' ? 'checked' : ''} /> ${tr('sim_xaxis_time')}</label>
            </div>
            <div class="canvas-frame">
              <canvas id="sim-curve-canvas" style="height: 220px;"></canvas>
            </div>
          </fieldset>

          <fieldset id="sim-rocket-curve-fs" style="display: none;">
            <legend>${tr('sim_sec_rocket_curve')}</legend>
            <div class="canvas-frame">
              <canvas id="sim-rocket-curve-canvas" style="height: 200px;"></canvas>
            </div>
          </fieldset>
        </div>
      </div>
    </div>
  `;

  function updateSimOutputs(): void {
    const curGun = clampGunConfig(ctx.sim.gun);
    ctx.sim.gun = curGun;
    const res = simulateInternalBallistics(ctx.design, geom, mass, matMap, curGun);

    const barrelMmEl = container.querySelector<HTMLElement>('#sim-barrel-mm');
    if (barrelMmEl) {
      barrelMmEl.textContent = `(${Math.round(res.barrelLengthM * 1000)} mm)`;
    }
    const twistHintEl = container.querySelector<HTMLElement>('#sim-twist-hint');
    if (twistHintEl) {
      twistHintEl.textContent = curGun.twistCalibers === 0
        ? tr('sim_smoothbore_tag')
        : `1:${curGun.twistCalibers}d`;
    }

    const metricsEl = container.querySelector<HTMLElement>('#sim-metrics-grid');
    if (metricsEl) {
      if (!res.valid) {
        metricsEl.innerHTML = `<div class="diag-error" style="grid-column: 1 / -1;">${escapeHtml(
          tr((res.errorReason ?? 'err_sim_l1_blocked') as I18nKey),
        )}</div>`;
      } else {
        const modeLabel =
          res.mode === 'pure_rocket'
            ? tr('sim_mode_rocket')
            : res.mode === 'hybrid'
              ? tr('sim_mode_hybrid')
              : tr('sim_mode_gun');
        const spinStr = res.isSmoothbore
          ? tr('sim_smoothbore_tag')
          : `${Math.round(res.spinRpm).toLocaleString()} RPM`;
        const riflingStr = res.isSmoothbore
          ? '0 (0.0%)'
          : `${res.riflingLossKJ.toFixed(1)} kJ (${res.riflingLossPct.toFixed(1)}%)`;
        const pPeakStr =
          res.mode === 'pure_rocket'
            ? '—'
            : `${res.peakBreechPressureMPa.toFixed(1)} MPa`;
        const burnoutStr =
          res.mode === 'pure_rocket'
            ? '—'
            : `${(res.burnoutFrac * 100).toFixed(0)}%${
                res.burnoutTravelM !== null ? ` @ ${res.burnoutTravelM.toFixed(2)} m` : ''
              }`;

        metricsEl.innerHTML = `
          <div class="summary-item"><span>${tr('sim_out_mode')}</span><span class="summary-val">${modeLabel}</span></div>
          <div class="summary-item"><span>${tr('sim_out_caliber')}</span><span class="summary-val">${res.caliberMm} mm / L${curGun.barrelCalibers}</span></div>
          <div class="summary-item"><span>${tr('sim_out_v0')}</span><span class="summary-val">${res.muzzleVelocityMs.toFixed(1)} m/s</span></div>
          <div class="summary-item"><span>${tr('sim_out_vpeak')}</span><span class="summary-val">${res.peakVelocityMs.toFixed(1)} m/s</span></div>
          <div class="summary-item"><span>${tr('sim_out_e0')}</span><span class="summary-val">${res.flightMuzzleEnergyMJ.toFixed(2)} MJ</span></div>
          <div class="summary-item"><span>${tr('sim_out_ppeak')}</span><span class="summary-val">${pPeakStr}</span></div>
          <div class="summary-item"><span>${tr('sim_out_amax')}</span><span class="summary-val">${Math.round(res.peakAccelG).toLocaleString()} g</span></div>
          <div class="summary-item"><span>${tr('sim_out_bore_t')}</span><span class="summary-val">${res.mode === 'pure_rocket' ? `${res.totalRocketBurnS.toFixed(2)} s` : `${res.boreTimeMs.toFixed(2)} ms`}</span></div>
          <div class="summary-item"><span>${tr('sim_out_spin')}</span><span class="summary-val">${spinStr}</span></div>
          <div class="summary-item"><span>${tr('sim_out_rifling_loss')}</span><span class="summary-val">${riflingStr}</span></div>
          <div class="summary-item"><span>${tr('sim_out_recoil')}</span><span class="summary-val">${res.recoilImpulseKNs.toFixed(2)} kN·s</span></div>
          <div class="summary-item"><span>${tr('sim_out_burnout')}</span><span class="summary-val">${burnoutStr}</span></div>
          <div class="summary-item"><span>${tr('sim_out_inbore_m')}</span><span class="summary-val">${formatMass(res.inBoreMassKg)}</span></div>
          <div class="summary-item"><span>${tr('sim_out_prop_m')}</span><span class="summary-val">${formatMass(res.gunPropellantMassKg)} / ${formatMass(res.rocketPropellantMassKg)}</span></div>
        `;
      }
    }

    const rocketFs = container.querySelector<HTMLElement>('#sim-rocket-fieldset');
    const rocketTbl = container.querySelector<HTMLElement>('#sim-rocket-table');
    if (rocketFs && rocketTbl) {
      if (res.valid && res.rocketStages.length > 0) {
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
                <th>Δv (m/s)</th>
                <th>v<sub>end</sub> (m/s)</th>
              </tr>
            </thead>
            <tbody>
              ${res.rocketStages
                .map(
                  (st) => `
                <tr>
                  <td>#${st.stageIndex}</td>
                  <td>${formatMass(st.propMassKg)}</td>
                  <td>${st.burnTimeS.toFixed(2)}</td>
                  <td>${st.ispS.toFixed(0)}</td>
                  <td>${st.thrustKN.toFixed(1)} kN</td>
                  <td>+${st.deltaVMs.toFixed(1)}</td>
                  <td>${st.vAfterMs.toFixed(1)}</td>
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

    const boreCurveFs = container.querySelector<HTMLElement>('#sim-bore-curve-fs');
    const rocketCurveFs = container.querySelector<HTMLElement>('#sim-rocket-curve-fs');
    const showBoreCurve = !res.valid || res.mode !== 'pure_rocket';
    const showRocketCurve = res.valid && res.rocketSamples.length >= 2;
    if (boreCurveFs) boreCurveFs.style.display = showBoreCurve ? '' : 'none';
    if (rocketCurveFs) rocketCurveFs.style.display = showRocketCurve ? '' : 'none';

    const roundCanvas = container.querySelector<HTMLCanvasElement>('#sim-round-canvas');
    if (roundCanvas) {
      renderRoundAndRiflingCanvas(roundCanvas, geom, matMap, curGun, ctx.locale);
    }

    const curveCanvas = container.querySelector<HTMLCanvasElement>('#sim-curve-canvas');
    if (curveCanvas && showBoreCurve) {
      renderBoreCurveCanvas(curveCanvas, res, ctx.sim.curveXAxis, ctx.locale);
    }

    const rocketCurveCanvas = container.querySelector<HTMLCanvasElement>('#sim-rocket-curve-canvas');
    if (rocketCurveCanvas && showRocketCurve) {
      renderRocketCurveCanvas(rocketCurveCanvas, res, ctx.locale);
    }
  }

  // Bind inputs (integer clamping on change/input)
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

  container.querySelectorAll<HTMLInputElement>('input[name="sim-xaxis"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        ctx.sim.curveXAxis = radio.value === 'time' ? 'time' : 'travel';
        updateSimOutputs();
      }
    });
  });

  updateSimOutputs();
}
