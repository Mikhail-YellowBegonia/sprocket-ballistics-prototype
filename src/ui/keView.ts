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

/**
 * Renders a utilitarian 2D cutaway of the formatted armor stack (plates tilted at obliquity,
 * auto-inserted Void air gaps, active trigram effect tags, and penetrator path).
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

  // Compute total horizontal LOS extent of all formatted layers
  const layerSpanMm = layers.map((l) =>
    l.isVoid
      ? l.thicknessMm
      : l.thicknessMm / Math.max(0.2, Math.cos((l.obliquityDeg * Math.PI) / 180)),
  );
  const totalLosMm = Math.max(40, layerSpanMm.reduce((a, b) => a + b, 0));

  const padL = 70;
  const padR = 54;
  const padT = 36;
  const padB = 34;
  const availW = Math.max(120, cssW - padL - padR);
  const plateH = Math.max(80, cssH - padT - padB);
  const centerY = padT + plateH * 0.5;
  const scaleX = availW / totalLosMm;

  // Draw each formatted layer left -> right
  let curX = padL;
  const layerRects: { x0: number; x1: number }[] = [];

  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    const wPx = Math.max(l.isVoid ? 6 : 8, layerSpanMm[i] * scaleX);
    const x0 = curX;
    const x1 = curX + wPx;
    layerRects.push({ x0, x1 });

    if (l.isVoid) {
      // Auto-inserted Air Gap
      ctx.save();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.fillRect(x0, padT, wPx, plateH);
      ctx.strokeStyle = '#90a4ae';
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(x0 + 0.5, padT + 0.5, wPx - 1, plateH - 1);
      ctx.fillStyle = '#607d8b';
      ctx.font = '10px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${l.thicknessMm}mm`, (x0 + x1) * 0.5, padT + plateH + 14);
      ctx.restore();
    } else {
      // Parallelogram representing tilted plate at obliquityDeg
      const slantPx = Math.min(plateH * 0.42, Math.tan((l.obliquityDeg * Math.PI) / 180) * (plateH * 0.25));
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x0 + slantPx, padT);
      ctx.lineTo(x1 + slantPx, padT);
      ctx.lineTo(x1 - slantPx, padT + plateH);
      ctx.lineTo(x0 - slantPx, padT + plateH);
      ctx.closePath();
      ctx.fillStyle = l.color;
      ctx.fill();
      ctx.strokeStyle = '#111111';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Bottom dimension label
      ctx.fillStyle = '#111111';
      ctx.font = '10px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${l.thicknessMm}@${l.obliquityDeg}°`, (x0 + x1) * 0.5, padT + plateH + 14);

      // Top trigram effect badge if any
      if (l.trigramEffects.length > 0) {
        const tag = effectLabel(locale, l.trigramEffects[0].kind);
        ctx.fillStyle = '#000080';
        ctx.font = 'bold 9px Tahoma, sans-serif';
        ctx.fillText(tag, (x0 + x1) * 0.5, padT - 6 - (i % 2) * 11);
      }
      ctx.restore();
    }

    curX = x1;
  }

  // Draw incoming penetrator arrow on the left
  ctx.save();
  ctx.strokeStyle = '#cc0000';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(14, centerY);
  ctx.lineTo(padL, centerY);
  ctx.stroke();
  // Arrowhead
  ctx.fillStyle = '#cc0000';
  ctx.beginPath();
  ctx.moveTo(padL, centerY);
  ctx.lineTo(padL - 8, centerY - 4);
  ctx.lineTo(padL - 8, centerY + 4);
  ctx.closePath();
  ctx.fill();

  // Trace penetration path through primaryPath nodes
  let curY = centerY;
  for (const node of res.primaryPath) {
    const r = layerRects[node.layerIndex];
    if (!r) continue;
    const wPx = r.x1 - r.x0;
    const frac =
      node.effectiveThicknessMm > 0
        ? Math.max(0, Math.min(1, node.depthPenetratedMm / node.effectiveThicknessMm))
        : 1;
    const endX = r.x0 + wPx * frac;

    if (node.outcome === 'ricochet') {
      // Deflected upward ricochet ray
      ctx.strokeStyle = '#cc0000';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 2]);
      ctx.beginPath();
      ctx.moveTo(r.x0, curY);
      ctx.lineTo(r.x0 - 28, curY - 40);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#a00000';
      ctx.font = 'bold 10px Tahoma, sans-serif';
      ctx.fillText(outcomeLabel(locale, 'ricochet'), r.x0 - 24, curY - 44);
      break;
    }

    ctx.strokeStyle = node.isVoid ? '#cc6600' : '#cc0000';
    ctx.lineWidth = node.isVoid ? 1.5 : 3;
    if (node.isVoid) ctx.setLineDash([4, 3]);
    else ctx.setLineDash([]);

    ctx.beginPath();
    ctx.moveTo(r.x0, curY);
    ctx.lineTo(endX, curY);
    ctx.stroke();

    if (node.outcome === 'stopped' || node.outcome === 'shattered') {
      ctx.setLineDash([]);
      ctx.fillStyle = '#cc0000';
      ctx.beginPath();
      ctx.arc(endX, curY, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1;
      ctx.stroke();
      break;
    }
  }

  // Exit arrow if defeated all plates
  if (res.defeatedAll) {
    ctx.setLineDash([]);
    ctx.strokeStyle = '#008000';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(curX, curY);
    ctx.lineTo(curX + 34, curY);
    ctx.stroke();
    ctx.fillStyle = '#008000';
    ctx.beginPath();
    ctx.moveTo(curX + 38, curY);
    ctx.lineTo(curX + 30, curY - 4);
    ctx.lineTo(curX + 30, curY + 4);
    ctx.closePath();
    ctx.fill();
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
