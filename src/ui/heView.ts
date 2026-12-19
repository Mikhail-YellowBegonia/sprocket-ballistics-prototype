import { t, type I18nKey, type Locale } from '../i18n';
import type { ComputedGeometry } from '../model/geometry';
import type { MassProperties } from '../model/mass';
import {
  clampHeConfig,
  simulateHeBlast,
  type FragmentTier,
  type HeBlastResult,
  type HeConfig,
} from '../model/sim/heBlast';
import type { AmmoDesign, Material } from '../model/types';
import { escapeHtml, formatMass } from './helpers';
import { createRng, GLOBAL_VFX_SEED } from './noise';
import { drawRetroChart } from './retroChart';

export function createDefaultHeConfig(): HeConfig {
  return {
    detonationVelocityMs: 0, // static burst by default
    maxRadiusM: 20,
  };
}

function tierLabel(locale: Locale, tier: FragmentTier): string {
  const map: Record<FragmentTier, I18nKey> = {
    fine: 'he_tier_fine',
    medium: 'he_tier_medium',
    heavy: 'he_tier_heavy',
  };
  return t(locale, map[tier]);
}

/**
 * Renders 2D side-view Blast Overpressure Rings + Velocity-Swept 3-Tier Fragment Cone
 * (shell forward axis points RIGHT to align with Spoke 4's left->right Armor Cutaway).
 */
function renderHeBurstCanvas(
  canvas: HTMLCanvasElement,
  res: HeBlastResult,
  locale: Locale,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 290;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#eef4f5';
  ctx.fillRect(0, 0, cssW, cssH);

  if (!res.valid) {
    ctx.fillStyle = '#a00000';
    ctx.font = 'bold 12px Tahoma, sans-serif';
    ctx.fillText(t(locale, (res.errorCode ?? 'err_he_no_explosive') as I18nKey), 16, 30);
    return;
  }

  // Shift origin slightly left when shell has high forward velocity so forward cone fits nicely
  const vBias = Math.min(0.22, (res.detonationVelocityMs / 1200) * 0.22);
  const cx = Math.round(cssW * (0.42 - vBias));
  const cy = Math.round(cssH * 0.52);
  const maxDrawR = Math.min(cssH * 0.44, cssW * 0.52);
  const pxPerM = maxDrawR / Math.max(5, res.maxRadiusM);

  // Subtle range scale rings (every 5m or 10m)
  ctx.save();
  ctx.strokeStyle = '#d0dce0';
  ctx.lineWidth = 1;
  const ringStepM = res.maxRadiusM <= 15 ? 5 : res.maxRadiusM <= 35 ? 10 : 15;
  for (let rm = ringStepM; rm <= res.maxRadiusM; rm += ringStepM) {
    const rPx = rm * pxPerM;
    ctx.beginPath();
    ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#607d8b';
    ctx.font = '9px Tahoma, sans-serif';
    ctx.fillText(`${rm}m`, cx + rPx + 2, cy - 2);
  }

  // Horizontal shell flight axis
  ctx.strokeStyle = '#90a4ae';
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(14, cy);
  ctx.lineTo(cssW - 14, cy);
  ctx.stroke();
  ctx.setLineDash([]);

  // Overpressure zones: 10 kPa (outer), 35 kPa (mid), 100 kPa (inner)
  const zones = [
    { rM: res.radius10kPaM, fill: 'rgba(60, 120, 190, 0.10)', stroke: '#3b6ea5', label: '10 kPa' },
    { rM: res.radius35kPaM, fill: 'rgba(230, 160, 20, 0.16)', stroke: '#b36b00', label: '35 kPa' },
    { rM: res.radius100kPaM, fill: 'rgba(204, 32, 16, 0.22)', stroke: '#cc0000', label: '100 kPa' },
  ];
  for (const z of zones) {
    if (z.rM <= 0.05) continue;
    const rPx = Math.min(cssW, z.rM * pxPerM);
    ctx.fillStyle = z.fill;
    ctx.strokeStyle = z.stroke;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, rPx, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (rPx >= 14 && rPx < cssH * 0.47) {
      ctx.fillStyle = z.stroke;
      ctx.font = 'bold 9px Tahoma, sans-serif';
      ctx.fillText(`${z.label} (${z.rM.toFixed(1)}m)`, cx + 3, cy - rPx + 10);
    }
  }

  // Deterministic 3-tier fragment velocity rays (vector sum: v_gurney(theta) + v_shell)
  if (res.fragments.length > 0 && res.gurneyVelMs > 30) {
    const rng = createRng(GLOBAL_VFX_SEED ^ 0x484535);
    const tierStyles: Record<FragmentTier, { rays: number; color: string; width: number; reachMul: number }> = {
      fine: { rays: 34, color: 'rgba(60, 95, 135, 0.55)', width: 0.9, reachMul: 0.55 },
      medium: { rays: 28, color: 'rgba(0, 0, 128, 0.78)', width: 1.35, reachMul: 0.85 },
      heavy: { rays: 14, color: 'rgba(160, 0, 0, 0.90)', width: 2.0, reachMul: 1.05 },
    };

    const maxSpeedRef = Math.max(100, res.gurneyVelMs + res.detonationVelocityMs);
    const vShell = res.detonationVelocityMs;

    for (const fg of res.fragments) {
      const st = tierStyles[fg.tier];
      ctx.strokeStyle = st.color;
      ctx.lineWidth = st.width;

      for (let i = 0; i < st.rays; i++) {
        // Cylindrical shell sprays mostly laterally (theta near ±90° in shell frame) + minor nose/base scatter
        const sign = i % 2 === 0 ? 1 : -1;
        const u = rng();
        const thetaLocal =
          u < 0.78
            ? sign * (Math.PI * 0.5 + (rng() - 0.5) * 0.65) // main cylindrical side spray
            : sign * (rng() * Math.PI * 0.95); // nose & base fragments

        const vLoc = fg.gurneyVelMs * (0.85 + 0.3 * rng());
        const vx = vLoc * Math.cos(thetaLocal) + vShell;
        const vy = vLoc * Math.sin(thetaLocal);
        const speed = Math.hypot(vx, vy);
        const angle = Math.atan2(vy, vx);

        // Visual ray length proportional to resultant velocity & fragment tier retention
        const lenPx = Math.min(
          maxDrawR * 1.12,
          (speed / maxSpeedRef) * maxDrawR * st.reachMul * (0.78 + 0.35 * rng()),
        );
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(angle) * lenPx, cy + Math.sin(angle) * lenPx);
        ctx.stroke();
      }
    }
  }

  // Center detonation shell icon (pointing RIGHT)
  ctx.fillStyle = '#000000';
  ctx.beginPath();
  ctx.moveTo(cx + 10, cy);
  ctx.lineTo(cx - 7, cy - 4);
  ctx.lineTo(cx - 7, cy + 4);
  ctx.closePath();
  ctx.fill();

  // Top-left legend & direction caption
  ctx.fillStyle = '#000000';
  ctx.font = '10px Tahoma, sans-serif';
  ctx.fillText(
    t(locale, 'he_burst_caption', {
      v: res.detonationVelocityMs,
      ang: res.sprayAngleDeg.toFixed(0),
    }),
    10,
    15,
  );
  ctx.restore();
}

/** Plots Incident Air Overpressure P_so and Rigid-Wall Reflected P_r vs Distance R. */
function renderBlastCurveCanvas(
  canvas: HTMLCanvasElement,
  res: HeBlastResult,
  locale: Locale,
): void {
  if (!res.valid || res.blastSamples.length < 2) {
    drawRetroChart(canvas, {
      xMax: res.maxRadiusM,
      xUnit: 'm',
      leftMax: 200,
      leftUnit: 'kPa',
      leftColor: '#000080',
      series: [],
      emptyMessage: t(locale, (res.errorCode ?? 'err_he_no_explosive') as I18nKey),
    });
    return;
  }

  // Cap Y ceiling at 600 kPa so lethal mid-field 10..300 kPa region stays clearly legible
  const rawMax = Math.max(...res.blastSamples.map((s) => s.incidentKPa));
  const yCeiling = Math.min(600, Math.max(120, rawMax * 1.1));

  drawRetroChart(canvas, {
    xMin: 0,
    xMax: res.maxRadiusM,
    xUnit: 'm',
    xDecimals: 1,
    leftMin: 0,
    leftMax: yCeiling,
    leftUnit: 'kPa',
    leftColor: '#000080',
    series: [
      {
        label: t(locale, 'he_leg_incident'),
        axis: 'left',
        color: '#000080',
        lineWidth: 1.8,
        points: res.blastSamples.map((s) => ({
          x: s.distanceM,
          y: Math.min(yCeiling, s.incidentKPa),
        })),
      },
      {
        label: t(locale, 'he_leg_reflected'),
        axis: 'left',
        color: '#cc0000',
        dashed: true,
        lineWidth: 1.5,
        points: res.blastSamples.map((s) => ({
          x: s.distanceM,
          y: Math.min(yCeiling, s.reflectedKPa),
        })),
      },
    ],
    vLines:
      res.radius35kPaM > 0.2 && res.radius35kPaM < res.maxRadiusM
        ? [{ x: res.radius35kPaM, label: `35kPa (${res.radius35kPaM.toFixed(1)}m)`, color: '#8a5a00' }]
        : undefined,
  });
}

export function renderHeSubView(
  container: HTMLElement,
  opts: {
    locale: Locale;
    design: AmmoDesign;
    geom: ComputedGeometry;
    mass: MassProperties;
    matMap: Map<string, Material>;
    he: HeConfig;
    ballisticsV0Ms: number;
    ballisticsV1000Ms: number;
  },
): void {
  const tr = (key: I18nKey, params?: Record<string, string | number>) =>
    t(opts.locale, key, params);

  opts.he = clampHeConfig(opts.he);

  container.innerHTML = `
    <div class="sim-workspace">
      <div class="sim-col-left">
        <fieldset>
          <legend>${tr('he_sec_params')}</legend>
          <div class="sim-form-grid">
            <label>${tr('he_det_vel')}
              <span class="sim-input-unit">
                <input id="he-vel-inp" type="number" step="10" min="0" max="2500" value="${opts.he.detonationVelocityMs}" /> m/s
                <button id="he-btn-static" class="small-btn">0</button>
                <button id="he-btn-v0" class="small-btn">0m (${Math.round(opts.ballisticsV0Ms)})</button>
                <button id="he-btn-v1k" class="small-btn">1km (${Math.round(opts.ballisticsV1000Ms)})</button>
              </span>
            </label>
            <label>${tr('he_max_radius')}
              <span class="sim-input-unit">
                <input id="he-rad-inp" type="number" step="5" min="5" max="60" value="${opts.he.maxRadiusM}" /> m
              </span>
            </label>
          </div>
          <div class="sim-note">${tr('he_note')}</div>
        </fieldset>

        <fieldset>
          <legend>${tr('he_sec_summary')}</legend>
          <div id="he-metrics-grid" class="summary-grid"></div>
        </fieldset>

        <fieldset>
          <legend>${tr('he_sec_frags')}</legend>
          <div id="he-frag-table" class="table-wrap"></div>
        </fieldset>
      </div>

      <div class="sim-col-right">
        <fieldset>
          <legend>${tr('he_sec_burst_vis')}</legend>
          <div class="canvas-frame">
            <canvas id="he-burst-canvas" style="height: 290px;"></canvas>
          </div>
        </fieldset>

        <fieldset>
          <legend>${tr('he_sec_blast_curve')}</legend>
          <div class="canvas-frame">
            <canvas id="he-curve-canvas" style="height: 215px;"></canvas>
          </div>
        </fieldset>
      </div>
    </div>
  `;

  function updateHe(): void {
    opts.he = clampHeConfig(opts.he);
    const res = simulateHeBlast(opts.design, opts.geom, opts.mass, opts.matMap, opts.he);

    const metricsEl = container.querySelector<HTMLElement>('#he-metrics-grid');
    const fragTblEl = container.querySelector<HTMLElement>('#he-frag-table');

    if (metricsEl && fragTblEl) {
      if (!res.valid) {
        metricsEl.innerHTML = `<div class="diag-error" style="grid-column: 1 / -1;">${escapeHtml(
          tr((res.errorCode ?? 'err_he_no_explosive') as I18nKey),
        )}</div>`;
        fragTblEl.innerHTML = '';
      } else {
        metricsEl.innerHTML = `
          <div class="summary-item"><span>${tr('he_out_charge')}</span><span class="summary-val">${formatMass(res.explosiveMassKg)} (${formatMass(res.tntEquivalentKg)} TNT)</span></div>
          <div class="summary-item"><span>${tr('he_out_casing')}</span><span class="summary-val">${formatMass(res.casingMassKg)} (${escapeHtml(res.casingMaterialName)})</span></div>
          <div class="summary-item"><span>${tr('he_out_cm')}</span><span class="summary-val">${res.chargeToCaseRatio.toFixed(2)} (wall ${res.meanWallThicknessMm.toFixed(1)} mm)</span></div>
          <div class="summary-item"><span>${tr('he_out_gurney')}</span><span class="summary-val">${Math.round(res.gurneyVelMs)} m/s (${res.sprayAngleDeg.toFixed(0)}°)</span></div>
          <div class="summary-item"><span>${tr('he_out_frag_tot')}</span><span class="summary-val">${res.totalFragmentCount.toLocaleString()}</span></div>
          <div class="summary-item"><span>${tr('he_out_contact')}</span><span class="summary-val">${res.contactBreachRhaMm.toFixed(0)} / ${res.contactSpallRhaMm.toFixed(0)} mm RHA</span></div>
          <div class="summary-item"><span>${tr('he_out_r100')}</span><span class="summary-val">${res.radius100kPaM.toFixed(1)} m</span></div>
          <div class="summary-item"><span>${tr('he_out_r35')}</span><span class="summary-val">${res.radius35kPaM.toFixed(1)} m</span></div>
        `;

        if (res.fragments.length === 0) {
          fragTblEl.innerHTML = `<div style="color:#555; padding:4px;">${tr('he_no_casing')}</div>`;
        } else {
          fragTblEl.innerHTML = `
            <table class="data-table">
              <thead>
                <tr>
                  <th>${tr('he_col_tier')}</th>
                  <th>${tr('he_col_count')}</th>
                  <th>${tr('he_col_mass')}</th>
                  <th>${tr('he_col_vel')}</th>
                  <th>${tr('he_col_pen0')}</th>
                  <th>${tr('he_col_pen5')}</th>
                </tr>
              </thead>
              <tbody>
                ${res.fragments
                  .map(
                    (f) => `
                  <tr>
                    <td>${tierLabel(opts.locale, f.tier)}</td>
                    <td>${f.count.toLocaleString()}</td>
                    <td>${f.meanMassG.toFixed(1)} g</td>
                    <td>${Math.round(f.forwardVelMs)} m/s</td>
                    <td>${f.rhaPen0mMm.toFixed(1)} mm</td>
                    <td>${f.rhaPen5mMm.toFixed(1)} mm</td>
                  </tr>
                `,
                  )
                  .join('')}
              </tbody>
            </table>
          `;
        }
      }
    }

    const burstCanvas = container.querySelector<HTMLCanvasElement>('#he-burst-canvas');
    if (burstCanvas) renderHeBurstCanvas(burstCanvas, res, opts.locale);

    const curveCanvas = container.querySelector<HTMLCanvasElement>('#he-curve-canvas');
    if (curveCanvas) renderBlastCurveCanvas(curveCanvas, res, opts.locale);
  }

  // Bind controls
  const velInp = container.querySelector<HTMLInputElement>('#he-vel-inp');
  velInp?.addEventListener('input', () => {
    const v = parseInt(velInp.value, 10);
    if (Number.isFinite(v)) {
      opts.he.detonationVelocityMs = Math.max(0, Math.min(2500, v));
      updateHe();
    }
  });
  container.querySelector('#he-btn-static')?.addEventListener('click', () => {
    opts.he.detonationVelocityMs = 0;
    if (velInp) velInp.value = '0';
    updateHe();
  });
  container.querySelector('#he-btn-v0')?.addEventListener('click', () => {
    opts.he.detonationVelocityMs = Math.max(0, Math.round(opts.ballisticsV0Ms));
    if (velInp) velInp.value = String(opts.he.detonationVelocityMs);
    updateHe();
  });
  container.querySelector('#he-btn-v1k')?.addEventListener('click', () => {
    opts.he.detonationVelocityMs = Math.max(0, Math.round(opts.ballisticsV1000Ms));
    if (velInp) velInp.value = String(opts.he.detonationVelocityMs);
    updateHe();
  });

  const radInp = container.querySelector<HTMLInputElement>('#he-rad-inp');
  radInp?.addEventListener('input', () => {
    const v = parseInt(radInp.value, 10);
    if (Number.isFinite(v)) {
      opts.he.maxRadiusM = Math.max(5, Math.min(60, v));
      updateHe();
    }
  });
  radInp?.addEventListener('change', () => {
    opts.he = clampHeConfig(opts.he);
    radInp.value = String(opts.he.maxRadiusM);
    updateHe();
  });

  updateHe();
}
