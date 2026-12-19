import { t, type I18nKey, type Locale } from '../i18n';
import type { ComputedGeometry } from '../model/geometry';
import type { MassProperties } from '../model/mass';
import { VOID_MATERIAL_ID } from '../model/materials';
import {
  ARMOR_PRESETS,
  extractKineticPenetrator,
  formatAndConvolveArmorStack,
  MAX_ARMOR_PLATES,
  penetratorFromHeat,
  simulateKePenetration,
  type ArmorEffectKind,
  type KePenetrationResult,
  type KeSimConfig,
  type PenetrationNode,
  type PenetratorSnapshot,
} from '../model/sim/kePenetration';
import { simulateShapedCharge, type HeatConfig } from '../model/sim/shapedCharge';
import type { AmmoDesign, Material } from '../model/types';
import { escapeHtml, formatMass } from './helpers';

export function createDefaultKeConfig(): KeSimConfig {
  return {
    sourceMode: 'kinetic',
    impactVelocityMs: 850,
    plates: ARMOR_PRESETS[2].plates.map((p) => ({ ...p })), // Steel + Ceramic + Steel default showcase
  };
}

function effectLabel(locale: Locale, kind: ArmorEffectKind): string {
  const map: Record<ArmorEffectKind, I18nKey> = {
    backed_brittle: 'ke_eff_backed',
    unbacked_brittle: 'ke_eff_unbacked',
    nera_sandwich: 'ke_eff_nera',
    spaced_gap: 'ke_eff_gap',
    hard_face: 'ke_eff_hardface',
  };
  return t(locale, map[kind]);
}

function outcomeLabel(locale: Locale, outcome: string): string {
  const map: Record<string, I18nKey> = {
    penetrated: 'ke_out_penetrated',
    stopped: 'ke_out_stopped',
    ricochet: 'ke_out_ricochet',
    shattered: 'ke_out_shattered',
    traversed_gap: 'ke_out_gap',
  };
  return t(locale, map[outcome] ?? 'ke_out_stopped');
}

/** Destructive potential index: geometric mean of KE and momentum = sqrt(Ek * p) ∝ m * v^1.5. */
function destructivePotential(pen: PenetratorSnapshot): number {
  const ek = 0.5 * pen.massKg * pen.velocityMs * pen.velocityMs;
  const p = pen.massKg * pen.velocityMs;
  return Math.sqrt(Math.max(0, ek * p)) * Math.max(0.1, pen.coherence);
}

/**
 * Renders a 2D cutaway of the formatted armor stack:
 * - Solid plates tilted at obliquityDeg; auto-inserted Void gaps rendered as general trapezoids
 *   matching the exact faces of adjacent plates (no upright rectangle mismatch).
 * - Tree-driven Sankey flow ribbon whose thickness scales with destructive potential sqrt(Ek * p),
 *   ready to fork automatically when node.children contains shatter/spall branches.
 */
function renderKeCutawayCanvas(
  canvas: HTMLCanvasElement,
  res: KePenetrationResult | null,
  errorMsg: string | null,
  locale: Locale,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 260;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#eef4f5';
  ctx.fillRect(0, 0, cssW, cssH);

  if (errorMsg || !res) {
    ctx.fillStyle = '#a00000';
    ctx.font = 'bold 12px Tahoma, sans-serif';
    ctx.fillText(errorMsg ?? 'Invalid state', 16, 30);
    return;
  }

  const layers = res.stack.layers;
  if (layers.length === 0) return;

  const layerSpanMm = layers.map((l) =>
    l.isVoid
      ? l.thicknessMm
      : l.thicknessMm / Math.max(0.2, Math.cos((l.obliquityDeg * Math.PI) / 180)),
  );
  const totalLosMm = Math.max(40, layerSpanMm.reduce((a, b) => a + b, 0));

  const padL = 70;
  const padR = 64;
  const padT = 36;
  const padB = 34;
  const availW = Math.max(120, cssW - padL - padR);
  const plateH = Math.max(80, cssH - padT - padB);
  const centerY = padT + plateH * 0.5;
  const scaleX = availW / totalLosMm;

  const slantOf = (deg: number) =>
    Math.min(plateH * 0.36, Math.tan((deg * Math.PI) / 180) * (plateH * 0.24));

  // Precompute centerline x0..x1 and top/bottom quad corners for every layer
  // Void gaps inherit left face slant from prev solid plate and right face slant from next solid plate
  interface LayerQuad {
    x0: number;
    x1: number;
    tlX: number;
    trX: number;
    brX: number;
    blX: number;
  }
  const quads: LayerQuad[] = [];
  let curX = padL;

  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    const wPx = Math.max(l.isVoid ? 6 : 8, layerSpanMm[i] * scaleX);
    const x0 = curX;
    const x1 = curX + wPx;

    if (!l.isVoid) {
      const s = slantOf(l.obliquityDeg);
      quads.push({ x0, x1, tlX: x0 + s, trX: x1 + s, brX: x1 - s, blX: x0 - s });
    } else {
      // General trapezoid: left edge hugs previous plate's right face, right edge hugs next plate's left face
      const prevDeg = i > 0 && !layers[i - 1].isVoid ? layers[i - 1].obliquityDeg : 0;
      const nextDeg = i < layers.length - 1 && !layers[i + 1].isVoid ? layers[i + 1].obliquityDeg : prevDeg;
      const sL = slantOf(prevDeg);
      const sR = slantOf(nextDeg);
      // Ensure non-crossing trapezoid edges if angles differ sharply on a narrow gap
      const tlX = x0 + sL;
      const blX = x0 - sL;
      const trX = Math.max(tlX + 2, x1 + sR);
      const brX = Math.max(blX + 2, x1 - sR);
      quads.push({ x0, x1, tlX, trX, brX, blX });
    }
    curX = x1;
  }

  // Draw formatted layers
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    const q = quads[i];
    const midX = (q.x0 + q.x1) * 0.5;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(q.tlX, padT);
    ctx.lineTo(q.trX, padT);
    ctx.lineTo(q.brX, padT + plateH);
    ctx.lineTo(q.blX, padT + plateH);
    ctx.closePath();

    if (l.isVoid) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.fill();
      ctx.strokeStyle = '#78909c';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#546e7a';
      ctx.font = '10px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${l.thicknessMm}mm`, midX, padT + plateH + 14);
    } else {
      ctx.fillStyle = l.color;
      ctx.fill();
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#111111';
      ctx.font = '10px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${l.thicknessMm}@${l.obliquityDeg}°`, midX, padT + plateH + 14);

      if (l.trigramEffects.length > 0) {
        const tag = effectLabel(locale, l.trigramEffects[0].kind);
        ctx.fillStyle = '#000080';
        ctx.font = 'bold 9px Tahoma, sans-serif';
        ctx.fillText(tag, midX, padT - 6 - (i % 2) * 11);
      }
    }
    ctx.restore();
  }

  // --- Sankey Flow Ribbon (recursive over PenetrationNode tree) ---
  const phi0 = Math.max(1e-6, destructivePotential(res.initialPenetrator));
  const MAX_HALF_W = 11; // full incoming ribbon width = 22px
  const halfWOf = (pen: PenetratorSnapshot | null): number => {
    if (!pen) return 0;
    const ratio = Math.max(0, Math.min(1, destructivePotential(pen) / phi0));
    return ratio <= 0.005 ? 0 : Math.max(1.5, ratio * MAX_HALF_W);
  };

  // Helper: x-coordinate along a tilted layer face (tlX at padT, blX at padT + plateH) at arbitrary y
  const faceXAtY = (topX: number, botX: number, y: number): number => {
    const t = (y - padT) / Math.max(1, plateH);
    return topX + t * (botX - topX);
  };

  // Incoming ribbon segment on the left (right edge hugs first layer's tilted left face)
  const firstQ = quads[0];
  ctx.save();
  ctx.fillStyle = 'rgba(204, 24, 16, 0.72)';
  ctx.strokeStyle = '#800000';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(14, centerY - MAX_HALF_W);
  ctx.lineTo(faceXAtY(firstQ.tlX, firstQ.blX, centerY - MAX_HALF_W), centerY - MAX_HALF_W);
  ctx.lineTo(faceXAtY(firstQ.tlX, firstQ.blX, centerY + MAX_HALF_W), centerY + MAX_HALF_W);
  ctx.lineTo(14, centerY + MAX_HALF_W);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  const drawSankeyNode = (node: PenetrationNode, yCenter: number) => {
    const q = quads[node.layerIndex];
    if (!q) return;
    const hwIn = halfWOf(node.stateIn);
    const hwOut = halfWOf(node.stateOut);
    const frac =
      node.effectiveThicknessMm > 0
        ? Math.max(0, Math.min(1, node.depthPenetratedMm / node.effectiveThicknessMm))
        : 1;

    const yInTop = yCenter - hwIn;
    const yInBot = yCenter + hwIn;
    const xLTop = faceXAtY(q.tlX, q.blX, yInTop);
    const xLBot = faceXAtY(q.tlX, q.blX, yInBot);

    if (node.outcome === 'ricochet') {
      // Deflected upward ribbon at tilted plate entry face
      const xHit = faceXAtY(q.tlX, q.blX, yCenter);
      ctx.save();
      ctx.fillStyle = 'rgba(204, 24, 16, 0.45)';
      ctx.strokeStyle = '#800000';
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(xLTop, yInTop);
      ctx.lineTo(xHit - 26, yCenter - 40 - hwIn * 0.6);
      ctx.lineTo(xHit - 26, yCenter - 40 + hwIn * 0.6);
      ctx.lineTo(xLBot, yInBot);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#a00000';
      ctx.font = 'bold 10px Tahoma, sans-serif';
      ctx.fillText(outcomeLabel(locale, 'ricochet'), xHit - 24, yCenter - 46);
      ctx.restore();
      return;
    }

    // Tapered Sankey quad: left & right edges conform to the layer's tilted faces
    const stopped = node.outcome === 'stopped' || node.outcome === 'shattered';
    const hwEnd = stopped ? 0.5 : hwOut;
    const yOutTop = yCenter - hwEnd;
    const yOutBot = yCenter + hwEnd;

    const xRTopFull = faceXAtY(q.trX, q.brX, yOutTop);
    const xRBotFull = faceXAtY(q.trX, q.brX, yOutBot);
    const xRTop = stopped ? xLTop + (xRTopFull - xLTop) * frac : xRTopFull;
    const xRBot = stopped ? xLBot + (xRBotFull - xLBot) * frac : xRBotFull;

    ctx.fillStyle = node.isVoid
      ? 'rgba(210, 110, 20, 0.35)'
      : 'rgba(204, 24, 16, 0.68)';
    ctx.strokeStyle = node.isVoid ? '#b35900' : '#800000';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(xLTop, yInTop);
    ctx.lineTo(xRTop, yOutTop);
    ctx.lineTo(xRBot, yOutBot);
    ctx.lineTo(xLBot, yInBot);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    if (stopped) {
      const stopX = (xRTop + xRBot) * 0.5;
      ctx.fillStyle = '#cc0000';
      ctx.beginPath();
      ctx.arc(stopX, yCenter, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#000000';
      ctx.stroke();
      return;
    }

    // Recurse into children (supports future shatter / spall tree branching)
    const count = node.children.length;
    if (count === 1) {
      drawSankeyNode(node.children[0], yCenter);
    } else if (count > 1) {
      const spread = 24;
      node.children.forEach((child, idx) => {
        const offset = ((idx / (count - 1)) - 0.5) * spread;
        drawSankeyNode(child, yCenter + offset);
      });
    } else if (res.defeatedAll && node.stateOut) {
      // Surviving residual Sankey arrow exiting the final plate's tilted right face
      const exitHw = Math.max(2, hwOut);
      const exTop = faceXAtY(q.trX, q.brX, yCenter - exitHw);
      const exBot = faceXAtY(q.trX, q.brX, yCenter + exitHw);
      const tipBase = Math.max(exTop, exBot) + 22;
      const ratioPct = Math.round((destructivePotential(node.stateOut) / phi0) * 100);
      ctx.fillStyle = 'rgba(0, 138, 0, 0.72)';
      ctx.strokeStyle = '#005000';
      ctx.beginPath();
      ctx.moveTo(exTop, yCenter - exitHw);
      ctx.lineTo(tipBase, yCenter - exitHw);
      ctx.lineTo(tipBase, yCenter - exitHw - 4);
      ctx.lineTo(tipBase + 12, yCenter);
      ctx.lineTo(tipBase, yCenter + exitHw + 4);
      ctx.lineTo(tipBase, yCenter + exitHw);
      ctx.lineTo(exBot, yCenter + exitHw);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#006400';
      ctx.font = 'bold 10px Tahoma, sans-serif';
      ctx.fillText(`${ratioPct}%`, exTop + 4, yCenter - exitHw - 6);
    }
  };

  if (res.root) {
    drawSankeyNode(res.root, centerY);
  }
  ctx.restore();
}

export function renderKeSubView(
  container: HTMLElement,
  opts: {
    locale: Locale;
    design: AmmoDesign;
    geom: ComputedGeometry;
    mass: MassProperties;
    materials: Material[];
    matMap: Map<string, Material>;
    ke: KeSimConfig;
    heat: HeatConfig;
    ballisticsV0Ms: number;
    ballisticsV1000Ms: number;
  },
): void {
  const tr = (key: I18nKey, params?: Record<string, string | number>) =>
    t(opts.locale, key, params);

  const solidMaterials = opts.materials.filter((m) => !m.isVoid && m.id !== VOID_MATERIAL_ID && m.density > 0);
  const renderSolidMatOpts = (selectedId: string) =>
    solidMaterials
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}" ${m.id === selectedId ? 'selected' : ''}>${escapeHtml(m.name)}</option>`,
      )
      .join('');

  container.innerHTML = `
    <div class="sim-workspace">
      <div class="sim-col-left">
        <fieldset>
          <legend>${tr('ke_sec_source')}</legend>
          <div class="sim-form-grid">
            <div class="row">
              <label><input type="radio" name="ke-src" value="kinetic" ${opts.ke.sourceMode === 'kinetic' ? 'checked' : ''} /> ${tr('ke_src_kinetic')}</label>
              <label><input type="radio" name="ke-src" value="heat_transposed" ${opts.ke.sourceMode === 'heat_transposed' ? 'checked' : ''} /> ${tr('ke_src_heat')}</label>
            </div>
            <label id="ke-vel-row" style="${opts.ke.sourceMode === 'heat_transposed' ? 'display:none;' : ''}">${tr('ke_impact_vel')}
              <span class="sim-input-unit">
                <input id="ke-vel-inp" type="number" step="10" min="50" max="3000" value="${opts.ke.impactVelocityMs}" /> m/s
                <button id="ke-btn-v0" class="small-btn" title="Copy Muzzle v0">0m (${Math.round(opts.ballisticsV0Ms)})</button>
                <button id="ke-btn-v1k" class="small-btn" title="Copy 1000m v">1km (${Math.round(opts.ballisticsV1000Ms)})</button>
              </span>
            </label>
          </div>
          <div id="ke-pen-summary" class="summary-grid" style="margin-top: 6px;"></div>
        </fieldset>

        <fieldset>
          <legend>${tr('ke_sec_armor')}</legend>
          <div class="row">
            <select id="ke-armor-preset">
              <option value="">${tr('ke_preset_pick')}</option>
              ${ARMOR_PRESETS.map((p) => `<option value="${p.id}">${tr(p.labelKey as I18nKey)}</option>`).join('')}
            </select>
            <button id="ke-add-plate" class="small-btn" ${opts.ke.plates.length >= MAX_ARMOR_PLATES ? 'disabled' : ''}>${tr('ke_btn_add_plate')}</button>
          </div>
          <div class="table-wrap">
            <table class="data-table" id="ke-armor-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>${tr('col_material')}</th>
                  <th>${tr('ke_col_thick')}</th>
                  <th>${tr('ke_col_angle')}</th>
                  <th>${tr('ke_col_gap')}</th>
                  <th>${tr('col_actions')}</th>
                </tr>
              </thead>
              <tbody>
                ${opts.ke.plates
                  .map(
                    (pl, idx) => `
                  <tr data-plate="${idx}">
                    <td>${idx + 1}</td>
                    <td><select data-afield="materialId">${renderSolidMatOpts(pl.materialId)}</select></td>
                    <td><input class="num-xs" type="number" step="1" min="1" max="1000" data-afield="thicknessMm" value="${pl.thicknessMm}" /></td>
                    <td><input class="num-xs" type="number" step="1" min="0" max="80" data-afield="obliquityDeg" value="${pl.obliquityDeg}" /></td>
                    <td>${
                      idx < opts.ke.plates.length - 1
                        ? `<input class="num-xs" type="number" step="1" min="0" max="1000" data-afield="gapAfterMm" value="${pl.gapAfterMm}" />`
                        : '—'
                    }</td>
                    <td>
                      <button class="small-btn" data-aact="del" ${opts.ke.plates.length <= 1 ? 'disabled' : ''}>✕</button>
                    </td>
                  </tr>
                `,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
          <div id="ke-wedge-note" class="sim-note" style="display:none;"></div>
        </fieldset>
      </div>

      <div class="sim-col-right">
        <fieldset>
          <legend>${tr('ke_sec_cutaway')}</legend>
          <div class="canvas-frame">
            <canvas id="ke-cutaway-canvas" style="height: 255px;"></canvas>
          </div>
        </fieldset>

        <fieldset>
          <legend>${tr('ke_sec_result')}</legend>
          <div id="ke-result-grid" class="summary-grid" style="margin-bottom: 6px;"></div>
          <div id="ke-tree-table" class="table-wrap"></div>
        </fieldset>
      </div>
    </div>
  `;

  function evaluateAndDraw(): void {
    const stack = formatAndConvolveArmorStack(opts.ke.plates, opts.matMap);

    // Sync wedge-enforced gapAfterMm back to inputs if any
    const wedgeEl = container.querySelector<HTMLElement>('#ke-wedge-note');
    if (wedgeEl) {
      if (stack.wedgeGapFixes.length > 0) {
        wedgeEl.style.display = '';
        wedgeEl.textContent = tr('ke_wedge_fix_note', {
          plates: stack.wedgeGapFixes.join(', '),
        });
      } else {
        wedgeEl.style.display = 'none';
      }
    }

    let errorMsg: string | null = null;
    let res: KePenetrationResult | null = null;

    if (opts.ke.sourceMode === 'heat_transposed') {
      const heatRes = simulateShapedCharge(opts.design, opts.geom, opts.mass, opts.matMap, opts.heat);
      if (!heatRes.valid || !heatRes.penetrator) {
        errorMsg = tr((heatRes.errorCode ?? 'err_heat_none') as I18nKey);
      } else {
        const pen = penetratorFromHeat(heatRes.penetrator);
        res = simulateKePenetration(pen, stack, 'heat_transposed');
      }
    } else {
      const pen = extractKineticPenetrator(
        opts.design,
        opts.geom,
        opts.mass,
        opts.matMap,
        opts.ke.impactVelocityMs,
      );
      if (!pen) {
        errorMsg = tr('err_sim_l1_blocked');
      } else {
        res = simulateKePenetration(pen, stack, 'kinetic');
      }
    }

    const penSumEl = container.querySelector<HTMLElement>('#ke-pen-summary');
    if (penSumEl) {
      if (!res) {
        penSumEl.innerHTML = `<div class="diag-error" style="grid-column: 1 / -1;">${escapeHtml(errorMsg ?? '')}</div>`;
      } else {
        const p = res.initialPenetrator;
        penSumEl.innerHTML = `
          <div class="summary-item"><span>${tr('ke_pen_regime')}</span><span class="summary-val">${p.regime}</span></div>
          <div class="summary-item"><span>${tr('ke_pen_ld')}</span><span class="summary-val">${p.lengthMm.toFixed(0)} × Ø${p.diameterMm.toFixed(1)} mm</span></div>
          <div class="summary-item"><span>${tr('ke_pen_mass')}</span><span class="summary-val">${formatMass(p.massKg)} (ρ=${p.densityGcm3.toFixed(1)})</span></div>
          <div class="summary-item"><span>${tr('ke_pen_vel')}</span><span class="summary-val">${Math.round(p.velocityMs)} m/s</span></div>
        `;
      }
    }

    const resGridEl = container.querySelector<HTMLElement>('#ke-result-grid');
    const treeTblEl = container.querySelector<HTMLElement>('#ke-tree-table');
    if (resGridEl && treeTblEl) {
      if (!res) {
        resGridEl.innerHTML = '';
        treeTblEl.innerHTML = '';
      } else {
        const verdictCls = res.defeatedAll ? 'diag-ok' : 'diag-error';
        const verdictText = res.defeatedAll
          ? tr('ke_verdict_pen')
          : `${tr('ke_verdict_fail')} (${outcomeLabel(opts.locale, res.finalOutcome)})`;
        resGridEl.innerHTML = `
          <div class="summary-item" style="grid-column: 1 / -1;"><span>${tr('ke_verdict')}</span><span class="${verdictCls}">${verdictText}</span></div>
          <div class="summary-item"><span>${tr('ke_res_vel')}</span><span class="summary-val">${Math.round(res.residualVelocityMs)} m/s</span></div>
          <div class="summary-item"><span>${tr('ke_res_ke')}</span><span class="summary-val">${res.residualEnergyKJ.toFixed(1)} kJ</span></div>
          <div class="summary-item"><span>${tr('ke_total_solid')}</span><span class="summary-val">${res.totalSolidPenetratedMm.toFixed(0)} mm LOS</span></div>
          <div class="summary-item"><span>${tr('ke_rha_ref')}</span><span class="summary-val">${Math.round(res.rhaRef0Mm)} / ${Math.round(res.rhaRef30Mm)} / ${Math.round(res.rhaRef60Mm)} mm</span></div>
        `;

        treeTblEl.innerHTML = `
          <table class="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>${tr('col_material')}</th>
                <th>${tr('ke_col_los')}</th>
                <th>${tr('ke_col_effects')}</th>
                <th>v<sub>in</sub> → v<sub>out</sub></th>
                <th>${tr('ke_col_outcome')}</th>
              </tr>
            </thead>
            <tbody>
              ${res.primaryPath
                .map((n) => {
                  const effStr =
                    n.activeEffects.length > 0
                      ? n.activeEffects.map((e) => effectLabel(opts.locale, e.kind)).join(', ')
                      : '—';
                  const vOut = n.stateOut ? `${Math.round(n.stateOut.velocityMs)}` : '0';
                  return `
                    <tr>
                      <td>${n.layerIndex + 1}</td>
                      <td>${escapeHtml(n.materialName)}</td>
                      <td>${n.thicknessMm}@${n.obliquityDeg}° (${n.effectiveThicknessMm.toFixed(0)}mm)</td>
                      <td>${escapeHtml(effStr)}</td>
                      <td>${Math.round(n.stateIn.velocityMs)} → ${vOut}</td>
                      <td>${outcomeLabel(opts.locale, n.outcome)}</td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        `;
      }
    }

    const canvas = container.querySelector<HTMLCanvasElement>('#ke-cutaway-canvas');
    if (canvas) {
      renderKeCutawayCanvas(canvas, res, errorMsg, opts.locale);
    }
  }

  // Bind source mode radios
  container.querySelectorAll<HTMLInputElement>('input[name="ke-src"]').forEach((r) => {
    r.addEventListener('change', () => {
      if (!r.checked) return;
      opts.ke.sourceMode = r.value === 'heat_transposed' ? 'heat_transposed' : 'kinetic';
      const velRow = container.querySelector<HTMLElement>('#ke-vel-row');
      if (velRow) velRow.style.display = opts.ke.sourceMode === 'heat_transposed' ? 'none' : '';
      evaluateAndDraw();
    });
  });

  const velInp = container.querySelector<HTMLInputElement>('#ke-vel-inp');
  velInp?.addEventListener('input', () => {
    const v = parseInt(velInp.value, 10);
    if (Number.isFinite(v)) {
      opts.ke.impactVelocityMs = Math.max(50, Math.min(3000, v));
      evaluateAndDraw();
    }
  });
  container.querySelector('#ke-btn-v0')?.addEventListener('click', () => {
    opts.ke.impactVelocityMs = Math.max(50, Math.round(opts.ballisticsV0Ms));
    if (velInp) velInp.value = String(opts.ke.impactVelocityMs);
    evaluateAndDraw();
  });
  container.querySelector('#ke-btn-v1k')?.addEventListener('click', () => {
    opts.ke.impactVelocityMs = Math.max(50, Math.round(opts.ballisticsV1000Ms));
    if (velInp) velInp.value = String(opts.ke.impactVelocityMs);
    evaluateAndDraw();
  });

  // Armor preset loader
  container.querySelector<HTMLSelectElement>('#ke-armor-preset')?.addEventListener('change', (e) => {
    const id = (e.target as HTMLSelectElement).value;
    const preset = ARMOR_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    opts.ke.plates = preset.plates.map((p) => ({ ...p }));
    renderKeSubView(container, opts);
  });

  container.querySelector('#ke-add-plate')?.addEventListener('click', () => {
    if (opts.ke.plates.length >= MAX_ARMOR_PLATES) return;
    const last = opts.ke.plates[opts.ke.plates.length - 1];
    opts.ke.plates.push({
      materialId: 'Steel_RHA',
      thicknessMm: 50,
      obliquityDeg: last ? last.obliquityDeg : 30,
      gapAfterMm: 0,
    });
    renderKeSubView(container, opts);
  });

  // Armor table bindings
  const tbl = container.querySelector('#ke-armor-table');
  tbl?.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const trEl = el.closest('tr[data-plate]') as HTMLElement | null;
    if (!trEl || !el.dataset.afield) return;
    const idx = Number(trEl.dataset.plate);
    const pl = opts.ke.plates[idx];
    if (!pl) return;
    const field = el.dataset.afield;
    if (field === 'materialId') pl.materialId = el.value;
    else if (field === 'thicknessMm') pl.thicknessMm = Math.max(1, Math.round(Number(el.value) || 1));
    else if (field === 'obliquityDeg') pl.obliquityDeg = Math.max(0, Math.min(80, Math.round(Number(el.value) || 0)));
    else if (field === 'gapAfterMm') pl.gapAfterMm = Math.max(0, Math.round(Number(el.value) || 0));
    evaluateAndDraw();
  });

  tbl?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-aact="del"]');
    if (!btn) return;
    const trEl = btn.closest('tr[data-plate]') as HTMLElement | null;
    if (!trEl || opts.ke.plates.length <= 1) return;
    opts.ke.plates.splice(Number(trEl.dataset.plate), 1);
    renderKeSubView(container, opts);
  });

  evaluateAndDraw();
}
