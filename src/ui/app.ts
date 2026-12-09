import { t, type I18nKey, type Locale } from '../i18n';
import { computeGeometry } from '../model/geometry';
import { cloneMaterials, DEFAULT_MATERIALS } from '../model/materials';
import { AMMO_PRESETS, cloneDesign } from '../model/presets';
import type {
  AmmoDesign,
  FuzeType,
  HatchPattern,
  Material,
  PropulsionType,
  WarheadLayer,
} from '../model/types';
import { renderAmmoCanvas } from './canvas';

const HATCH_OPTIONS: HatchPattern[] = ['solid', 'diagonal', 'cross', 'dots'];
const FUZE_OPTIONS: FuzeType[] = ['none', 'impact', 'base_delay', 'timed', 'proximity'];

interface AppState {
  locale: Locale;
  design: AmmoDesign;
  materials: Material[];
  selectedPresetId: string;
  zoom: number;
  showGrid: boolean;
  showDimensions: boolean;
  statusMessage: string;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeImportedDesign(raw: unknown, materials: Material[]): {
  design: AmmoDesign;
  materials: Material[];
} {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Root must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const base = cloneDesign(AMMO_PRESETS[0].design);
  const nextMaterials = cloneMaterials(materials);

  // Merge customMaterials if present
  if (Array.isArray(obj.customMaterials)) {
    for (const cm of obj.customMaterials) {
      if (cm && typeof cm === 'object' && typeof (cm as Material).id === 'string') {
        const m = cm as Material;
        const idx = nextMaterials.findIndex((x) => x.id === m.id);
        const clean: Material = {
          id: m.id,
          name: String(m.name ?? m.id),
          density: Number(m.density) || 0,
          strength: Number(m.strength) || 0,
          ductility: Number(m.ductility) || 0,
          tntEquivalent: Number(m.tntEquivalent) || 0,
          detonationVelocity: Number(m.detonationVelocity) || 0,
          insensitivity: Number(m.insensitivity) || 1,
          color: typeof m.color === 'string' ? m.color : '#888888',
          hatch: HATCH_OPTIONS.includes(m.hatch) ? m.hatch : 'solid',
        };
        if (idx >= 0) nextMaterials[idx] = clean;
        else nextMaterials.push(clean);
      }
    }
  }

  const parseLayer = (src: unknown, fallback: WarheadLayer): WarheadLayer => {
    if (!src || typeof src !== 'object') return fallback;
    const s = src as Record<string, unknown>;
    const tail = (s.tail ?? s.Tail ?? {}) as Record<string, unknown>;
    const body = (s.body ?? s.Body ?? {}) as Record<string, unknown>;
    const head = (s.head ?? s.Head ?? {}) as Record<string, unknown>;
    return {
      enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
      start: Number(s.start ?? s.Start ?? fallback.start) || 0,
      tail: {
        length: Number(tail.length ?? tail.Length ?? fallback.tail.length) || 0,
        shape: Number(tail.shape ?? tail.Shape ?? fallback.tail.shape) || 1,
      },
      body: {
        length: Number(body.length ?? body.Length ?? fallback.body.length) || 0,
        diameter: Number(body.diameter ?? body.Diameter ?? fallback.body.diameter) || 0,
      },
      head: {
        length: Number(head.length ?? head.Length ?? fallback.head.length) || 0,
        shape: Number(head.shape ?? head.Shape ?? fallback.head.shape) || 0,
      },
      material: String(s.material ?? s.Material ?? fallback.material),
    };
  };

  // Support both full AmmoDesign JSON and draft-style { Shell, Core, Filling } JSON
  const whSrc = (obj.warhead ?? obj) as Record<string, unknown>;
  const hasDraftKeys = 'Shell' in whSrc || 'Core' in whSrc || 'Filling' in whSrc;

  const shellRaw = whSrc.shell ?? whSrc.Shell;
  const coreRaw = whSrc.core ?? whSrc.Core;
  const fillingRaw = whSrc.filling ?? whSrc.Filling;

  const design: AmmoDesign = {
    name: typeof obj.name === 'string' ? obj.name : base.name,
    seatingDepth:
      typeof obj.seatingDepth === 'number' ? obj.seatingDepth : base.seatingDepth,
    warhead: {
      shell: shellRaw
        ? parseLayer(shellRaw, base.warhead.shell)
        : { ...base.warhead.shell, enabled: !hasDraftKeys },
      core: coreRaw
        ? parseLayer(coreRaw, base.warhead.core)
        : { ...base.warhead.core, enabled: false },
      filling: fillingRaw
        ? parseLayer(fillingRaw, base.warhead.filling)
        : { ...base.warhead.filling, enabled: false },
    },
    propulsion: Array.isArray(obj.propulsion)
      ? obj.propulsion.map((st) => {
          const item = (st ?? {}) as Record<string, unknown>;
          const type: PropulsionType = item.type === 'rocket' ? 'rocket' : 'propellant';
          return {
            type,
            diameter: Number(item.diameter) || 75,
            length: Number(item.length) || 100,
            material: String(
              item.material ??
                (type === 'rocket' ? 'Solid_Rocket_Fuel' : 'Double_Base_Propellant'),
            ),
            burnTime: type === 'rocket' ? Number(item.burnTime) || 1.0 : undefined,
          };
        })
      : base.propulsion,
    traits:
      obj.traits && typeof obj.traits === 'object'
        ? {
            ...base.traits,
            ...(obj.traits as Partial<AmmoDesign['traits']>),
          }
        : base.traits,
  };

  return { design, materials: nextMaterials };
}

export function mountApp(root: HTMLElement): void {
  const state: AppState = {
    locale: 'en',
    design: cloneDesign(AMMO_PRESETS[0].design),
    materials: cloneMaterials(DEFAULT_MATERIALS),
    selectedPresetId: AMMO_PRESETS[0].id,
    zoom: 1,
    showGrid: true,
    showDimensions: true,
    statusMessage: '',
  };

  function tr(key: I18nKey, params?: Record<string, string | number>): string {
    return t(state.locale, key, params);
  }

  function getMaterialMap(): Map<string, Material> {
    const map = new Map<string, Material>();
    for (const m of state.materials) map.set(m.id, m);
    return map;
  }

  function buildTraitLabels(): string[] {
    const tags: string[] = [];
    const trt = state.design.traits;
    if (trt.sabot) tags.push(tr('trait_sabot'));
    if (trt.ballisticCap) tags.push(tr('trait_ballistic_cap'));
    if (trt.apCap) tags.push(tr('trait_ap_cap'));
    if (trt.tracer) tags.push(tr('trait_tracer'));
    if (trt.smoke) tags.push(tr('trait_smoke'));
    if (trt.finStabilized) tags.push(tr('trait_fin'));
    if (trt.fuze !== 'none') {
      tags.push(`${tr('trait_fuze')}: ${tr(`fuze_${trt.fuze}` as I18nKey)}`);
    }
    return tags;
  }

  /** Fast path: updates canvas, geometry summary, and diagnostics without rebuilding inputs. */
  function refreshPreviewOnly(): void {
    const geom = computeGeometry(state.design);
    const canvas = root.querySelector<HTMLCanvasElement>('#ammo-canvas');
    if (canvas) {
      renderAmmoCanvas(canvas, state.design, geom, getMaterialMap(), {
        zoom: state.zoom,
        showGrid: state.showGrid,
        showDimensions: state.showDimensions,
        traitLabels: buildTraitLabels(),
        datumLabel: tr('canvas_datum'),
        tipLabel: tr('canvas_tip'),
        breechLabel: tr('canvas_breech'),
      });
    }

    const summaryEl = root.querySelector<HTMLElement>('#summary-grid');
    if (summaryEl) {
      const cased = geom.propulsionStages.find((s) => s.renderMode === 'cased');
      const shoulderStr =
        cased && cased.shoulderAngleDeg && cased.shoulderAngleDeg > 0
          ? `${cased.shoulderAngleDeg.toFixed(1)}°`
          : '—';
      summaryEl.innerHTML = `
        <div class="summary-item"><span>${tr('sum_total_l')}</span><span class="summary-val">${geom.summary.totalLength.toFixed(1)} mm</span></div>
        <div class="summary-item"><span>${tr('sum_warhead_l')}</span><span class="summary-val">${geom.summary.warheadLength.toFixed(1)} mm</span></div>
        <div class="summary-item"><span>${tr('sum_prop_l')}</span><span class="summary-val">${geom.summary.propulsionLength.toFixed(1)} mm</span></div>
        <div class="summary-item"><span>${tr('sum_wh_d')}</span><span class="summary-val">${geom.summary.warheadMaxDiameter.toFixed(1)} mm</span></div>
        <div class="summary-item"><span>${tr('sum_case_d')}</span><span class="summary-val">${geom.summary.propulsionMaxDiameter.toFixed(1)} mm</span></div>
        <div class="summary-item"><span>${tr('sum_shoulder')}</span><span class="summary-val">${shoulderStr}</span></div>
      `;
    }

    const diagEl = root.querySelector<HTMLElement>('#diag-box');
    if (diagEl) {
      if (geom.diagnostics.length === 0) {
        diagEl.innerHTML = `<div class="diag-ok">${tr('diag_ok')}</div>`;
      } else {
        const items = geom.diagnostics
          .map((d) => {
            const cls = d.severity === 'error' ? 'diag-error' : 'diag-warning';
            const msg = tr(d.code as I18nKey, d.params);
            return `<li class="${cls}">${escapeHtml(msg)}</li>`;
          })
          .join('');
        diagEl.innerHTML = `<ul class="diag-list">${items}</ul>`;
      }
    }

    const statusEl = root.querySelector<HTMLElement>('#status-msg');
    if (statusEl) {
      statusEl.textContent = state.statusMessage;
    }
  }

  function renderMaterialOptions(selectedId: string): string {
    return state.materials
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}" ${m.id === selectedId ? 'selected' : ''}>${escapeHtml(m.name)}</option>`,
      )
      .join('');
  }

  function renderLayerRow(
    key: 'shell' | 'core' | 'filling',
    labelKey: I18nKey,
    layer: WarheadLayer,
  ): string {
    return `
      <tr data-layer="${key}">
        <td><input type="checkbox" data-field="enabled" ${layer.enabled ? 'checked' : ''} /></td>
        <td><strong>${tr(labelKey)}</strong></td>
        <td><select data-field="material">${renderMaterialOptions(layer.material)}</select></td>
        <td><input type="number" step="1" data-field="start" value="${layer.start}" /></td>
        <td><input type="number" step="1" min="0" data-field="tail.length" value="${layer.tail.length}" /></td>
        <td><input type="number" step="0.01" min="0.6" max="1" data-field="tail.shape" value="${layer.tail.shape}" /></td>
        <td><input type="number" step="1" min="0" data-field="body.length" value="${layer.body.length}" /></td>
        <td><input type="number" step="1" min="0" data-field="body.diameter" value="${layer.body.diameter}" /></td>
        <td><input type="number" step="1" min="0" data-field="head.length" value="${layer.head.length}" /></td>
        <td><input type="number" step="0.05" min="0" max="1" data-field="head.shape" value="${layer.head.shape}" /></td>
      </tr>
    `;
  }

  function renderFull(): void {
    const d = state.design;
    root.innerHTML = `
      <div class="win-bar">
        <span>${tr('app_title')}</span>
        <span class="spacer"></span>
        <button id="btn-lang" class="small-btn">${tr('btn_lang')}</button>
      </div>

      <div class="toolbar">
        <label>${tr('preset_label')}
          <select id="preset-select">
            ${AMMO_PRESETS.map(
              (p) =>
                `<option value="${p.id}" ${p.id === state.selectedPresetId ? 'selected' : ''}>${tr(p.labelKey as I18nKey)}</option>`,
            ).join('')}
          </select>
        </label>
        <button id="btn-copy-json">${tr('btn_copy_json')}</button>
        <button id="btn-import-json">${tr('btn_import_json')}</button>
        <span id="status-msg" class="status-msg">${escapeHtml(state.statusMessage)}</span>
      </div>

      <div class="workspace">
        <div class="col-left">
          <fieldset>
            <legend>${tr('sec_general')}</legend>
            <div class="row">
              <label>${tr('field_name')}: <input id="inp-name" type="text" style="width: 200px" value="${escapeHtml(d.name)}" /></label>
              <label>${tr('field_seating')}: <input id="inp-seating" type="number" step="1" min="0" value="${d.seatingDepth}" /></label>
              <label>${tr('trait_fuze')}:
                <select id="sel-fuze">
                  ${FUZE_OPTIONS.map(
                    (f) =>
                      `<option value="${f}" ${d.traits.fuze === f ? 'selected' : ''}>${tr(`fuze_${f}` as I18nKey)}</option>`,
                  ).join('')}
                </select>
              </label>
            </div>
            <div class="traits-grid">
              <label><input type="checkbox" data-trait="sabot" ${d.traits.sabot ? 'checked' : ''} /> ${tr('trait_sabot')}</label>
              <label><input type="checkbox" data-trait="ballisticCap" ${d.traits.ballisticCap ? 'checked' : ''} /> ${tr('trait_ballistic_cap')}</label>
              <label><input type="checkbox" data-trait="apCap" ${d.traits.apCap ? 'checked' : ''} /> ${tr('trait_ap_cap')}</label>
              <label><input type="checkbox" data-trait="tracer" ${d.traits.tracer ? 'checked' : ''} /> ${tr('trait_tracer')}</label>
              <label><input type="checkbox" data-trait="smoke" ${d.traits.smoke ? 'checked' : ''} /> ${tr('trait_smoke')}</label>
              <label><input type="checkbox" data-trait="finStabilized" ${d.traits.finStabilized ? 'checked' : ''} /> ${tr('trait_fin')}</label>
            </div>
          </fieldset>

          <fieldset>
            <legend>${tr('sec_warhead')}</legend>
            <div class="table-wrap">
              <table class="data-table" id="warhead-table">
                <thead>
                  <tr>
                    <th>${tr('col_enabled')}</th>
                    <th></th>
                    <th>${tr('col_material')}</th>
                    <th>${tr('col_start')}</th>
                    <th>${tr('col_tail_l')}</th>
                    <th>${tr('col_tail_k')}</th>
                    <th>${tr('col_body_l')}</th>
                    <th>${tr('col_body_d')}</th>
                    <th>${tr('col_head_l')}</th>
                    <th>${tr('col_head_s')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${renderLayerRow('shell', 'layer_shell', d.warhead.shell)}
                  ${renderLayerRow('core', 'layer_core', d.warhead.core)}
                  ${renderLayerRow('filling', 'layer_filling', d.warhead.filling)}
                </tbody>
              </table>
            </div>
          </fieldset>

          <fieldset>
            <legend>${tr('sec_propulsion')}</legend>
            <div class="row">
              <button id="btn-add-rocket" class="small-btn">${tr('btn_add_rocket')}</button>
              <button id="btn-add-propellant" class="small-btn">${tr('btn_add_propellant')}</button>
            </div>
            <div class="table-wrap">
              <table class="data-table" id="propulsion-table">
                <thead>
                  <tr>
                    <th>${tr('col_idx')}</th>
                    <th>${tr('col_type')}</th>
                    <th>${tr('col_material')}</th>
                    <th>${tr('col_diam')}</th>
                    <th>${tr('col_len')}</th>
                    <th>${tr('col_burn')}</th>
                    <th>${tr('col_actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${d.propulsion
                    .map(
                      (st, idx) => `
                    <tr data-stage="${idx}">
                      <td>${idx + 1}</td>
                      <td>
                        <select data-pfield="type">
                          <option value="rocket" ${st.type === 'rocket' ? 'selected' : ''}>${tr('type_rocket')}</option>
                          <option value="propellant" ${st.type === 'propellant' ? 'selected' : ''}>${tr('type_propellant')}</option>
                        </select>
                      </td>
                      <td><select data-pfield="material">${renderMaterialOptions(st.material)}</select></td>
                      <td><input type="number" step="1" min="1" data-pfield="diameter" value="${st.diameter}" /></td>
                      <td><input type="number" step="1" min="1" data-pfield="length" value="${st.length}" /></td>
                      <td>${
                        st.type === 'rocket'
                          ? `<input type="number" step="0.1" min="0" data-pfield="burnTime" value="${st.burnTime ?? 1.0}" />`
                          : '—'
                      }</td>
                      <td>
                        <button class="small-btn" data-paction="up" ${idx === 0 ? 'disabled' : ''}>↑</button>
                        <button class="small-btn" data-paction="down" ${idx === d.propulsion.length - 1 ? 'disabled' : ''}>↓</button>
                        <button class="small-btn" data-paction="del">✕</button>
                      </td>
                    </tr>
                  `,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </fieldset>

          <fieldset>
            <legend>${tr('sec_materials')}</legend>
            <div class="row">
              <button id="btn-add-mat" class="small-btn">${tr('btn_add_mat')}</button>
            </div>
            <div class="table-wrap">
              <table class="data-table" id="materials-table">
                <thead>
                  <tr>
                    <th>${tr('mat_name')}</th>
                    <th>${tr('mat_color')}</th>
                    <th>${tr('mat_hatch')}</th>
                    <th>${tr('mat_density')}</th>
                    <th>${tr('mat_strength')}</th>
                    <th>${tr('mat_ductility')}</th>
                    <th>${tr('mat_tnt')}</th>
                    <th>${tr('mat_vel')}</th>
                    <th>${tr('mat_insens')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${state.materials
                    .map(
                      (m, idx) => `
                    <tr data-mat="${idx}">
                      <td><input type="text" style="width: 112px" data-mfield="name" value="${escapeHtml(m.name)}" /></td>
                      <td><input type="color" data-mfield="color" value="${m.color}" /></td>
                      <td>
                        <select data-mfield="hatch">
                          ${HATCH_OPTIONS.map(
                            (h) =>
                              `<option value="${h}" ${m.hatch === h ? 'selected' : ''}>${tr(`hatch_${h}` as I18nKey)}</option>`,
                          ).join('')}
                        </select>
                      </td>
                      <td><input type="number" step="0.05" min="0" data-mfield="density" value="${m.density}" /></td>
                      <td><input type="number" step="10" min="0" data-mfield="strength" value="${m.strength}" /></td>
                      <td><input type="number" step="1" min="0" max="100" data-mfield="ductility" value="${m.ductility}" /></td>
                      <td><input type="number" step="0.05" min="0" data-mfield="tntEquivalent" value="${m.tntEquivalent}" /></td>
                      <td><input type="number" step="0.1" min="0" data-mfield="detonationVelocity" value="${m.detonationVelocity}" /></td>
                      <td><input type="number" step="0.05" min="0" data-mfield="insensitivity" value="${m.insensitivity}" /></td>
                    </tr>
                  `,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          </fieldset>
        </div>

        <div class="col-right">
          <fieldset>
            <legend>${tr('sec_preview')}</legend>
            <div class="canvas-toolbar">
              <button id="btn-zoom-in" class="small-btn">+</button>
              <button id="btn-zoom-out" class="small-btn">-</button>
              <button id="btn-zoom-fit" class="small-btn">${tr('btn_fit')}</button>
              <label><input id="chk-grid" type="checkbox" ${state.showGrid ? 'checked' : ''} /> ${tr('chk_grid')}</label>
              <label><input id="chk-dims" type="checkbox" ${state.showDimensions ? 'checked' : ''} /> ${tr('chk_dims')}</label>
            </div>
            <div class="canvas-frame">
              <canvas id="ammo-canvas"></canvas>
            </div>
          </fieldset>

          <fieldset>
            <legend>${tr('sec_summary')}</legend>
            <div id="summary-grid" class="summary-grid"></div>
          </fieldset>

          <fieldset>
            <legend>${tr('sec_diag')}</legend>
            <div id="diag-box"></div>
          </fieldset>
        </div>
      </div>

      <dialog id="json-dialog" class="json-dialog">
        <div style="font-weight: bold; margin-bottom: 6px;">${tr('import_title')}</div>
        <textarea id="json-textarea" placeholder="${tr('import_placeholder')}"></textarea>
        <div class="dialog-actions">
          <button id="btn-dialog-apply">${tr('import_apply')}</button>
          <button id="btn-dialog-cancel">${tr('import_cancel')}</button>
        </div>
      </dialog>
    `;

    bindEvents();
    refreshPreviewOnly();
  }

  function bindEvents(): void {
    // Language toggle
    root.querySelector('#btn-lang')?.addEventListener('click', () => {
      state.locale = state.locale === 'en' ? 'zh' : 'en';
      state.statusMessage = '';
      renderFull();
    });

    // Preset switch
    root.querySelector<HTMLSelectElement>('#preset-select')?.addEventListener('change', (e) => {
      const id = (e.target as HTMLSelectElement).value;
      const preset = AMMO_PRESETS.find((p) => p.id === id);
      if (preset) {
        state.selectedPresetId = id;
        state.design = cloneDesign(preset.design);
        state.zoom = 1;
        state.statusMessage = '';
        renderFull();
      }
    });

    // Copy JSON
    root.querySelector('#btn-copy-json')?.addEventListener('click', async () => {
      const payload: AmmoDesign = {
        ...state.design,
        customMaterials: state.materials,
      };
      const json = JSON.stringify(payload, null, 2);
      try {
        await navigator.clipboard.writeText(json);
        state.statusMessage = tr('copied_ok');
        refreshPreviewOnly();
      } catch {
        // Fallback: open dialog with JSON pre-filled
        const dlg = root.querySelector<HTMLDialogElement>('#json-dialog');
        const ta = root.querySelector<HTMLTextAreaElement>('#json-textarea');
        if (dlg && ta) {
          ta.value = json;
          dlg.showModal();
          ta.select();
        }
        state.statusMessage = tr('copied_fail');
        refreshPreviewOnly();
      }
    });

    // Import JSON
    root.querySelector('#btn-import-json')?.addEventListener('click', async () => {
      const dlg = root.querySelector<HTMLDialogElement>('#json-dialog');
      const ta = root.querySelector<HTMLTextAreaElement>('#json-textarea');
      if (!dlg || !ta) return;
      try {
        const clip = await navigator.clipboard.readText();
        ta.value = clip;
      } catch {
        ta.value = '';
      }
      dlg.showModal();
      ta.focus();
    });

    root.querySelector('#btn-dialog-cancel')?.addEventListener('click', () => {
      root.querySelector<HTMLDialogElement>('#json-dialog')?.close();
    });

    root.querySelector('#btn-dialog-apply')?.addEventListener('click', () => {
      const dlg = root.querySelector<HTMLDialogElement>('#json-dialog');
      const ta = root.querySelector<HTMLTextAreaElement>('#json-textarea');
      if (!ta) return;
      try {
        const parsed = JSON.parse(ta.value);
        const result = normalizeImportedDesign(parsed, state.materials);
        state.design = result.design;
        state.materials = result.materials;
        state.statusMessage = tr('import_ok');
        dlg?.close();
        renderFull();
      } catch (err) {
        state.statusMessage = `${tr('import_err')}${err instanceof Error ? err.message : String(err)}`;
        refreshPreviewOnly();
      }
    });

    // General fields
    root.querySelector<HTMLInputElement>('#inp-name')?.addEventListener('input', (e) => {
      state.design.name = (e.target as HTMLInputElement).value;
    });
    root.querySelector<HTMLInputElement>('#inp-seating')?.addEventListener('input', (e) => {
      state.design.seatingDepth = Number((e.target as HTMLInputElement).value);
      refreshPreviewOnly();
    });
    root.querySelector<HTMLSelectElement>('#sel-fuze')?.addEventListener('change', (e) => {
      state.design.traits.fuze = (e.target as HTMLSelectElement).value as FuzeType;
      refreshPreviewOnly();
    });
    root.querySelectorAll<HTMLInputElement>('input[data-trait]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const key = cb.dataset.trait as keyof AmmoDesign['traits'];
        if (key !== 'fuze') {
          state.design.traits[key] = cb.checked;
          refreshPreviewOnly();
        }
      });
    });

    // Warhead layer inputs
    const whTable = root.querySelector('#warhead-table');
    whTable?.addEventListener('input', handleWarheadChange);
    whTable?.addEventListener('change', handleWarheadChange);

    // Propulsion table
    const propTable = root.querySelector('#propulsion-table');
    propTable?.addEventListener('input', handlePropulsionInput);
    propTable?.addEventListener('change', handlePropulsionChange);
    propTable?.addEventListener('click', handlePropulsionAction);

    root.querySelector('#btn-add-rocket')?.addEventListener('click', () => {
      // Insert rocket at end of existing rockets (before propellants)
      const firstPropIdx = state.design.propulsion.findIndex((s) => s.type === 'propellant');
      const insertIdx = firstPropIdx === -1 ? state.design.propulsion.length : firstPropIdx;
      state.design.propulsion.splice(insertIdx, 0, {
        type: 'rocket',
        diameter: Math.max(20, state.design.warhead.shell.body.diameter - 10),
        length: 250,
        material: 'Solid_Rocket_Fuel',
        burnTime: 1.0,
      });
      renderFull();
    });

    root.querySelector('#btn-add-propellant')?.addEventListener('click', () => {
      state.design.propulsion.push({
        type: 'propellant',
        diameter: Math.max(20, state.design.warhead.shell.body.diameter),
        length: 160,
        material: 'Double_Base_Propellant',
      });
      renderFull();
    });

    // Materials table
    const matTable = root.querySelector('#materials-table');
    matTable?.addEventListener('input', handleMaterialEdit);
    matTable?.addEventListener('change', handleMaterialEdit);

    root.querySelector('#btn-add-mat')?.addEventListener('click', () => {
      const idx = state.materials.length + 1;
      state.materials.push({
        id: `Custom_Mat_${idx}`,
        name: `Custom #${idx}`,
        density: 7.8,
        strength: 500,
        ductility: 15,
        tntEquivalent: 0,
        detonationVelocity: 0,
        insensitivity: 1.0,
        color: '#6ca6cd',
        hatch: 'solid',
      });
      renderFull();
    });

    // Canvas controls
    root.querySelector('#btn-zoom-in')?.addEventListener('click', () => {
      state.zoom = Math.min(4, state.zoom * 1.25);
      refreshPreviewOnly();
    });
    root.querySelector('#btn-zoom-out')?.addEventListener('click', () => {
      state.zoom = Math.max(0.25, state.zoom / 1.25);
      refreshPreviewOnly();
    });
    root.querySelector('#btn-zoom-fit')?.addEventListener('click', () => {
      state.zoom = 1;
      refreshPreviewOnly();
    });
    root.querySelector<HTMLInputElement>('#chk-grid')?.addEventListener('change', (e) => {
      state.showGrid = (e.target as HTMLInputElement).checked;
      refreshPreviewOnly();
    });
    root.querySelector<HTMLInputElement>('#chk-dims')?.addEventListener('change', (e) => {
      state.showDimensions = (e.target as HTMLInputElement).checked;
      refreshPreviewOnly();
    });
  }

  function handleWarheadChange(e: Event): void {
    const target = e.target as HTMLInputElement | HTMLSelectElement;
    const trEl = target.closest<HTMLTableRowElement>('tr[data-layer]');
    if (!trEl) return;
    const layerKey = trEl.dataset.layer as 'shell' | 'core' | 'filling';
    const field = target.dataset.field;
    if (!field) return;

    const layer = state.design.warhead[layerKey];
    if (field === 'enabled') {
      layer.enabled = (target as HTMLInputElement).checked;
    } else if (field === 'material') {
      layer.material = target.value;
    } else if (field === 'start') {
      layer.start = Number(target.value);
    } else {
      const [seg, prop] = field.split('.') as ['tail' | 'body' | 'head', string];
      (layer[seg] as unknown as Record<string, number>)[prop] = Number(target.value);
    }
    refreshPreviewOnly();
  }

  function handlePropulsionInput(e: Event): void {
    const target = e.target as HTMLInputElement;
    const trEl = target.closest<HTMLTableRowElement>('tr[data-stage]');
    if (!trEl) return;
    const idx = Number(trEl.dataset.stage);
    const field = target.dataset.pfield;
    const stage = state.design.propulsion[idx];
    if (!stage || !field) return;

    if (field === 'diameter') stage.diameter = Number(target.value);
    else if (field === 'length') stage.length = Number(target.value);
    else if (field === 'burnTime') stage.burnTime = Number(target.value);
    refreshPreviewOnly();
  }

  function handlePropulsionChange(e: Event): void {
    const target = e.target as HTMLSelectElement;
    const trEl = target.closest<HTMLTableRowElement>('tr[data-stage]');
    if (!trEl) return;
    const idx = Number(trEl.dataset.stage);
    const field = target.dataset.pfield;
    const stage = state.design.propulsion[idx];
    if (!stage || !field) return;

    if (field === 'type') {
      stage.type = target.value as PropulsionType;
      if (stage.type === 'rocket' && stage.burnTime === undefined) stage.burnTime = 1.0;
      renderFull();
    } else if (field === 'material') {
      stage.material = target.value;
      refreshPreviewOnly();
    }
  }

  function handlePropulsionAction(e: Event): void {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-paction]');
    if (!btn) return;
    const trEl = btn.closest<HTMLTableRowElement>('tr[data-stage]');
    if (!trEl) return;
    const idx = Number(trEl.dataset.stage);
    const action = btn.dataset.paction;
    const arr = state.design.propulsion;

    if (action === 'up' && idx > 0) {
      [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
      renderFull();
    } else if (action === 'down' && idx < arr.length - 1) {
      [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
      renderFull();
    } else if (action === 'del') {
      arr.splice(idx, 1);
      renderFull();
    }
  }

  function handleMaterialEdit(e: Event): void {
    const target = e.target as HTMLInputElement | HTMLSelectElement;
    const trEl = target.closest<HTMLTableRowElement>('tr[data-mat]');
    if (!trEl) return;
    const idx = Number(trEl.dataset.mat);
    const field = target.dataset.mfield as keyof Material | undefined;
    const mat = state.materials[idx];
    if (!mat || !field) return;

    if (field === 'name') {
      mat.name = target.value;
      // Refresh dropdown option labels without blowing away focus
      root.querySelectorAll<HTMLOptionElement>(`option[value="${CSS.escape(mat.id)}"]`).forEach((opt) => {
        opt.textContent = mat.name;
      });
    } else if (field === 'color') {
      mat.color = target.value;
    } else if (field === 'hatch') {
      mat.hatch = target.value as HatchPattern;
    } else {
      (mat as unknown as Record<string, number>)[field] = Number(target.value);
    }
    refreshPreviewOnly();
  }

  window.addEventListener('resize', () => refreshPreviewOnly());

  renderFull();
}
