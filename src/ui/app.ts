import { LOCALE_OPTIONS, t, type I18nKey, type Locale } from '../i18n';
import {
  computeGeometry,
  enforceShapedChargeConstraints,
  maxShapedChargeDepth,
  MAX_WARHEAD_LAYERS,
  toIntMm,
  toSignedIntMm,
  validateBelt,
} from '../model/geometry';
import { cloneMaterials, DEFAULT_MATERIALS, VOID_MATERIAL_ID } from '../model/materials';
import { AMMO_PRESETS, cloneDesign } from '../model/presets';
import type {
  AmmoBelt,
  AmmoDesign,
  FuzeType,
  HatchPattern,
  Material,
  PropulsionType,
  ShapedChargeLayer,
  SolidWarheadLayer,
  WarheadLayer,
} from '../model/types';
import { AmmoPickBuffer, renderAmmoCanvas, renderBeltCanvas } from './canvas';
import {
  createSelectionLabState,
  renderSelectionLab,
  type SelectionLabState,
} from './selectionLab';
import { createSimViewState, renderSimulationView, type SimViewState } from './simView';
import { DesignHistory } from '../model/history';
import { computeMassProperties } from '../model/mass';
import { emptySelection } from '../model/selection';
import {
  buildTraitLabels,
  escapeHtml,
  formatMass,
  renderMaterialOptions as renderMatOpts,
} from './helpers';

const HATCH_OPTIONS: HatchPattern[] = ['solid', 'diagonal', 'cross', 'dots', 'void'];
const FUZE_OPTIONS: FuzeType[] = ['none', 'impact', 'base_delay', 'timed', 'proximity'];

type AppMode = 'form' | 'lab' | 'sim';

interface AppState {
  locale: Locale;
  mode: AppMode;
  library: AmmoDesign[];
  activeRoundId: string;
  belt: AmmoBelt;
  materials: Material[];
  zoom: number;
  showGrid: boolean;
  showDimensions: boolean;
  statusMessage: string;
  lab: SelectionLabState;
  sim: SimViewState;
}

let uidCounter = 100;
function nextRoundId(): string {
  uidCounter += 1;
  return `round_${uidCounter}`;
}

function normalizeImportedDesign(
  raw: unknown,
  materials: Material[],
): { design: AmmoDesign; materials: Material[] } {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Root must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const base = cloneDesign(AMMO_PRESETS[2].design); // 75mm APCR fallback
  const nextMaterials = cloneMaterials(materials);

  if (Array.isArray(obj.customMaterials)) {
    for (const cm of obj.customMaterials) {
      if (cm && typeof cm === 'object' && typeof (cm as Material).id === 'string') {
        const m = cm as Material;
        if (m.id === VOID_MATERIAL_ID) continue;
        const idx = nextMaterials.findIndex((x) => x.id === m.id);
        const clean: Material = {
          id: m.id,
          name: String(m.name ?? m.id),
          density: Math.max(0, Number(m.density) || 0),
          strength: Math.max(0, Number(m.strength) || 0),
          ductility: Math.max(0, Number(m.ductility) || 0),
          tntEquivalent: Math.max(0, Number(m.tntEquivalent) || 0),
          detonationVelocity: Math.max(0, Number(m.detonationVelocity) || 0),
          insensitivity: Math.max(0, Number(m.insensitivity) || 1),
          color: typeof m.color === 'string' ? m.color : '#888888',
          hatch: HATCH_OPTIONS.includes(m.hatch) ? m.hatch : 'solid',
        };
        if (idx >= 0) nextMaterials[idx] = clean;
        else nextMaterials.push(clean);
      }
    }
  }

  const parseSolid = (src: unknown, fallbackName: string): SolidWarheadLayer => {
    const s = (src ?? {}) as Record<string, unknown>;
    const tail = (s.tail ?? s.Tail ?? {}) as Record<string, unknown>;
    const body = (s.body ?? s.Body ?? {}) as Record<string, unknown>;
    const head = (s.head ?? s.Head ?? {}) as Record<string, unknown>;
    return {
      kind: 'solid',
      name: typeof s.name === 'string' ? s.name : fallbackName,
      enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
      discarding: Boolean(s.discarding),
      start: toSignedIntMm(Number(s.start ?? s.Start ?? 0)),
      tail: {
        length: toIntMm(Number(tail.length ?? tail.Length ?? 0)),
        shape: Number(tail.shape ?? tail.Shape ?? 1.0) || 1.0,
      },
      body: {
        length: toIntMm(Number(body.length ?? body.Length ?? 100)),
        diameter: toIntMm(Number(body.diameter ?? body.Diameter ?? 75)),
      },
      head: {
        length: toIntMm(Number(head.length ?? head.Length ?? 40)),
        shape: Number(head.shape ?? head.Shape ?? 0.3) || 0,
      },
      material: String(s.material ?? s.Material ?? 'Steel_RHA'),
    };
  };

  const parseShapedCharge = (src: unknown, fallbackName: string): ShapedChargeLayer => {
    const s = (src ?? {}) as Record<string, unknown>;
    const tail = (s.tail ?? {}) as Record<string, unknown>;
    const body = (s.body ?? {}) as Record<string, unknown>;
    const layer: ShapedChargeLayer = {
      kind: 'shaped_charge',
      name: typeof s.name === 'string' ? s.name : fallbackName,
      enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
      discarding: Boolean(s.discarding),
      start: toSignedIntMm(Number(s.start ?? 20)),
      tail: {
        length: toIntMm(Number(tail.length ?? 0)),
        shape: Number(tail.shape ?? 1.0) || 1.0,
      },
      body: {
        length: toIntMm(Number(body.length ?? s.depth ?? 100), 1),
        diameter: toIntMm(Number(body.diameter ?? s.diameter ?? 65), 4),
      },
      chargeMaterial: String(s.chargeMaterial ?? 'Picric_Acid'),
      linerDepth: toIntMm(Number(s.linerDepth ?? s.depth ?? 70), 1),
      linerThickness: toIntMm(Number(s.linerThickness ?? s.thickness ?? 2), 1),
      linerShape: Number(s.linerShape ?? s.shape ?? 1.0) || 1.0,
      linerMaterial: String(s.linerMaterial ?? s.material ?? 'Copper'),
    };
    enforceShapedChargeConstraints(layer);
    return layer;
  };

  let layers: WarheadLayer[] = [];

  if (Array.isArray(obj.layers)) {
    layers = obj.layers.map((item, i) => {
      const rec = (item ?? {}) as Record<string, unknown>;
      if (rec.kind === 'shaped_charge' || rec.kind === 'liner') {
        return parseShapedCharge(rec, `HEAT Charge ${i + 1}`);
      }
      return parseSolid(rec, `Layer ${i + 1}`);
    });
  } else {
    // Legacy v1 ({ warhead: { shell, core, filling } }) or Draft ({ Shell, Core, Filling })
    const whSrc = (obj.warhead ?? obj) as Record<string, unknown>;
    const shellRaw = whSrc.shell ?? whSrc.Shell;
    const coreRaw = whSrc.core ?? whSrc.Core;
    const fillingRaw = whSrc.filling ?? whSrc.Filling;
    if (shellRaw) layers.push(parseSolid(shellRaw, 'Shell'));
    if (coreRaw) layers.push(parseSolid(coreRaw, 'Core'));
    if (fillingRaw) layers.push(parseSolid(fillingRaw, 'Filling'));
    if (layers.length === 0) layers = base.layers;
  }

  const design: AmmoDesign = {
    id: nextRoundId(),
    name: typeof obj.name === 'string' ? obj.name : 'Imported Round',
    seatingDepth: toIntMm(
      typeof obj.seatingDepth === 'number'
        ? obj.seatingDepth
        : typeof obj.caseNeck === 'number'
          ? obj.caseNeck
          : base.seatingDepth,
    ),
    layers,
    propulsion: Array.isArray(obj.propulsion)
      ? obj.propulsion.map((st) => {
          const item = (st ?? {}) as Record<string, unknown>;
          const type: PropulsionType = item.type === 'rocket' ? 'rocket' : 'propellant';
          return {
            type,
            diameter: toIntMm(Number(item.diameter) || 75, 1),
            length: toIntMm(Number(item.length) || 100, 1),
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
  const initialLibrary = AMMO_PRESETS.map((p) => cloneDesign(p.design));

  const pickBuffer = new AmmoPickBuffer();
  const history = new DesignHistory(30);
  let labHandle: { refreshCanvasAndStatus: () => void } | null = null;

  const state: AppState = {
    locale: 'en',
    mode: 'lab',
    library: initialLibrary,
    activeRoundId: initialLibrary[0].id, // 73mm PG-9V HEAT-FS
    belt: {
      // Pre-configured valid 3-round 75mm belt (APCR - HE - APCR)
      slots: ['round_75_apcr', 'round_75_he', 'round_75_apcr'],
    },
    materials: cloneMaterials(DEFAULT_MATERIALS),
    zoom: 1,
    showGrid: true,
    showDimensions: true,
    statusMessage: '',
    lab: createSelectionLabState(),
    sim: createSimViewState(),
  };

  function getActiveDesign(): AmmoDesign {
    return state.library.find((r) => r.id === state.activeRoundId) ?? state.library[0];
  }

  function tr(key: I18nKey, params?: Record<string, string | number>): string {
    return t(state.locale, key, params);
  }

  function getMaterialMap(): Map<string, Material> {
    const map = new Map<string, Material>();
    for (const m of state.materials) map.set(m.id, m);
    return map;
  }

  /** Fast path: updates main canvas, summary, diagnostics, and belt preview without rebuilding inputs. */
  function refreshPreviewOnly(): void {
    const design = getActiveDesign();
    const matMap = getMaterialMap();
    const geom = computeGeometry(design);
    const mass = computeMassProperties(design, geom, matMap);
    const allDiagnostics = [...geom.diagnostics, ...mass.l1Diagnostics];

    const canvas = root.querySelector<HTMLCanvasElement>('#ammo-canvas');
    if (canvas) {
      renderAmmoCanvas(canvas, design, geom, matMap, {
        zoom: state.zoom,
        showGrid: state.showGrid,
        showDimensions: state.showDimensions,
        traitLabels: buildTraitLabels(design, state.locale),
        datumLabel: tr('canvas_datum'),
        tipLabel: tr('canvas_tip'),
        breechLabel: tr('canvas_breech'),
        comZ: mass.flightCoMZ,
      });
    }

    const summaryEl = root.querySelector<HTMLElement>('#summary-grid');
    if (summaryEl) {
      const cased = geom.propulsionStages.find((s) => s.renderMode === 'cased');
      const shoulderStr =
        cased && cased.shoulderAngleDeg && cased.shoulderAngleDeg > 0
          ? `${cased.shoulderAngleDeg.toFixed(1)}°`
          : '—';
      const heText =
        mass.explosiveMassKg > 0
          ? `${formatMass(mass.explosiveMassKg)} (${formatMass(mass.tntEquivalentKg)})`
          : '—';
      summaryEl.innerHTML = `
        <div class="summary-item"><span>${tr('sum_total_l')}</span><span class="summary-val">${geom.summary.totalLength} mm</span></div>
        <div class="summary-item"><span>${tr('sum_warhead_l')}</span><span class="summary-val">${geom.summary.warheadLength} mm</span></div>
        <div class="summary-item"><span>${tr('sum_prop_l')}</span><span class="summary-val">${geom.summary.propulsionLength} mm</span></div>
        <div class="summary-item"><span>${tr('sum_wh_d')}</span><span class="summary-val">${geom.summary.warheadMaxDiameter} mm</span></div>
        <div class="summary-item"><span>${tr('sum_case_d')}</span><span class="summary-val">${geom.summary.propulsionMaxDiameter} mm</span></div>
        <div class="summary-item"><span>${tr('sum_shoulder')}</span><span class="summary-val">${shoulderStr}</span></div>
        <div class="summary-item"><span>${tr('sum_total_m')}</span><span class="summary-val">${formatMass(mass.totalMassKg)}</span></div>
        <div class="summary-item"><span>${tr('sum_flight_m')}</span><span class="summary-val">${formatMass(mass.flightMassKg)}</span></div>
        <div class="summary-item"><span>${tr('sum_prop_m')}</span><span class="summary-val">${formatMass(mass.propulsionMassKg)}</span></div>
        <div class="summary-item"><span>${tr('sum_he_m')}</span><span class="summary-val">${heText}</span></div>
        <div class="summary-item"><span>${tr('sum_com')}</span><span class="summary-val">${mass.flightCoMZ !== null ? `${mass.flightCoMZ.toFixed(1)} mm` : '—'}</span></div>
        <div class="summary-item"><span>${tr('sum_ld')}</span><span class="summary-val">${mass.flightAspectRatio > 0 ? mass.flightAspectRatio.toFixed(2) : '—'}</span></div>
      `;
    }

    const diagEl = root.querySelector<HTMLElement>('#diag-box');
    if (diagEl) {
      if (allDiagnostics.length === 0) {
        diagEl.innerHTML = `<div class="diag-ok">${tr('diag_ok')}</div>`;
      } else {
        const items = allDiagnostics
          .map((d) => {
            const cls = d.severity === 'error' ? 'diag-error' : 'diag-warning';
            return `<li class="${cls}">${escapeHtml(tr(d.code as I18nKey, d.params))}</li>`;
          })
          .join('');
        diagEl.innerHTML = `<ul class="diag-list">${items}</ul>`;
      }
    }

    // Belt validation & canvas
    const beltRes = validateBelt(state.belt.slots, state.library);
    const beltDiagEl = root.querySelector<HTMLElement>('#belt-diag');
    if (beltDiagEl) {
      if (beltRes.valid) {
        beltDiagEl.innerHTML = `<div class="diag-ok">${escapeHtml(
          tr('belt_ok', {
            whD: beltRes.refWarheadMaxD,
            propD: beltRes.refPropMaxD,
            propL: beltRes.refPropLength,
          }),
        )}</div>`;
      } else {
        const items = beltRes.diagnostics
          .map(
            (d) =>
              `<li class="diag-error">${escapeHtml(tr(d.code as I18nKey, d.params))}</li>`,
          )
          .join('');
        beltDiagEl.innerHTML = `<ul class="diag-list">${items}</ul>`;
      }
    }

    const beltCanvas = root.querySelector<HTMLCanvasElement>('#belt-canvas');
    if (beltCanvas) {
      const byId = new Map(state.library.map((r) => [r.id, r]));
      const beltItems = state.belt.slots
        .map((id) => byId.get(id))
        .filter((r): r is AmmoDesign => Boolean(r))
        .map((round) => ({ round, geom: computeGeometry(round) }));
      renderBeltCanvas(beltCanvas, beltItems, matMap);
    }

    const statusEl = root.querySelector<HTMLElement>('#status-msg');
    if (statusEl) {
      statusEl.textContent = state.statusMessage;
    }
  }

  function renderMaterialOptions(selectedId: string): string {
    return renderMatOpts(state.materials, selectedId);
  }

  function renderLayerRow(layer: WarheadLayer, idx: number, total: number): string {
    const isSC = layer.kind === 'shaped_charge';
    const primaryMat = isSC ? layer.chargeMaterial : layer.material;
    const maxThick = isSC ? Math.max(1, Math.min(20, Math.floor(layer.body.diameter / 4))) : 1;

    const geomCells =
      layer.kind === 'solid'
        ? `
          <div class="geom-inline">
            <span class="g-lbl">${tr('lbl_tail')}:</span>
            <input class="num-xs" type="number" step="1" min="0" data-lfield="tail.length" value="${layer.tail.length}" title="Tail Length (mm)" />
            <input class="num-xs" type="number" step="0.02" min="0.6" max="1" data-lfield="tail.shape" value="${layer.tail.shape}" title="Tail k (0.6-1.0)" />
            <span class="g-lbl">${tr('lbl_body')}:</span>
            <input class="num-xs" type="number" step="1" min="0" data-lfield="body.length" value="${layer.body.length}" title="Body Length (mm)" />
            <input class="num-xs" type="number" step="1" min="0" data-lfield="body.diameter" value="${layer.body.diameter}" title="Body Ø (mm)" />
            <span class="g-lbl">${tr('lbl_head')}:</span>
            <input class="num-xs" type="number" step="1" min="0" data-lfield="head.length" value="${layer.head.length}" title="Head Length (mm)" />
            <input class="num-xs" type="number" step="0.05" min="0" max="1" data-lfield="head.shape" value="${layer.head.shape}" title="Head s (0-1)" />
          </div>
        `
        : `
          <div class="geom-stack">
            <div class="geom-inline">
              <span class="g-lbl">${tr('lbl_tail')}:</span>
              <input class="num-xs" type="number" step="1" min="0" data-lfield="tail.length" value="${layer.tail.length}" title="Charge Tail Length (mm)" />
              <input class="num-xs" type="number" step="0.02" min="0.6" max="1" data-lfield="tail.shape" value="${layer.tail.shape}" title="Charge Tail k (0.6-1.0)" />
              <span class="g-lbl">${tr('lbl_body')}:</span>
              <input class="num-xs" type="number" step="1" min="1" data-lfield="body.length" value="${layer.body.length}" title="Charge Body Length (mm)" />
              <input class="num-xs" type="number" step="1" min="4" data-lfield="body.diameter" value="${layer.body.diameter}" title="Charge/Liner Ø (mm)" />
            </div>
            <div class="geom-inline">
              <span class="g-lbl">${tr('lbl_liner')}:</span>
              <select data-lfield="linerMaterial">${renderMaterialOptions(layer.linerMaterial)}</select>
              <span class="g-lbl">${tr('lbl_depth')}:</span>
              <input class="num-xs" type="number" step="1" min="1" max="${maxShapedChargeDepth(layer.body.length)}" data-lfield="linerDepth" value="${layer.linerDepth}" title="Liner Depth (1..${maxShapedChargeDepth(layer.body.length)} mm, truncated if > Body L)" />
              <span class="g-lbl">${tr('lbl_thick')}:</span>
              <input class="num-xs" type="number" step="1" min="1" max="${maxThick}" data-lfield="linerThickness" value="${layer.linerThickness}" title="Liner Thickness (1..${maxThick} mm)" />
              <span class="g-lbl">${tr('lbl_n')}:</span>
              <input class="num-xs" type="number" step="0.05" min="0.4" max="2.5" data-lfield="linerShape" value="${layer.linerShape}" title="Superellipse n (0.4-2.5)" />
            </div>
          </div>
        `;

    return `
      <tr data-layer="${idx}">
        <td><input type="checkbox" data-lfield="enabled" ${layer.enabled ? 'checked' : ''} /></td>
        <td><input type="text" style="width: 82px" data-lfield="name" value="${escapeHtml(layer.name)}" /></td>
        <td><span class="kind-badge ${layer.kind}">${tr(isSC ? 'kind_liner' : 'kind_solid')}</span></td>
        <td style="text-align:center"><input type="checkbox" data-lfield="discarding" ${layer.discarding ? 'checked' : ''} /></td>
        <td><select data-lfield="${isSC ? 'chargeMaterial' : 'material'}">${renderMaterialOptions(primaryMat)}</select></td>
        <td><input class="num-xs" type="number" step="1" data-lfield="start" value="${layer.start}" /></td>
        <td>${geomCells}</td>
        <td>
          <button class="small-btn" data-laction="up" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button class="small-btn" data-laction="down" ${idx === total - 1 ? 'disabled' : ''}>↓</button>
          <button class="small-btn" data-laction="del">✕</button>
        </td>
      </tr>
    `;
  }

  function renderFull(): void {
    const d = getActiveDesign();
    root.innerHTML = `
      <div class="win-bar">
        <span>${tr('app_title')}</span>
        <div class="mode-tabs">
          <button id="btn-mode-lab" class="mode-tab ${state.mode === 'lab' ? 'active' : ''}">${tr('mode_lab')}</button>
          <button id="btn-mode-sim" class="mode-tab ${state.mode === 'sim' ? 'active' : ''}">${tr('mode_sim')}</button>
        </div>
        <span class="spacer"></span>
        <button id="btn-mode-form" class="small-btn ${state.mode === 'form' ? 'active' : ''}" title="${tr('mode_form_tip')}">${tr('mode_form')}</button>
        <select id="sel-lang" class="small-btn" aria-label="Language">
          ${LOCALE_OPTIONS.map(
            (opt) =>
              `<option value="${opt.code}" ${state.locale === opt.code ? 'selected' : ''}>${opt.label}</option>`,
          ).join('')}
        </select>
      </div>

      <div class="toolbar">
        <label>${tr('library_label')}
          <select id="round-select">
            ${state.library
              .map(
                (r) =>
                  `<option value="${escapeHtml(r.id)}" ${r.id === d.id ? 'selected' : ''}>${escapeHtml(r.name)}</option>`,
              )
              .join('')}
          </select>
        </label>
        <button id="btn-dup-round" class="small-btn">${tr('btn_dup_round')}</button>
        <button id="btn-del-round" class="small-btn" ${state.library.length <= 1 ? 'disabled' : ''}>${tr('btn_del_round')}</button>
        <span class="toolbar-sep"></span>
        <label>${tr('preset_add_label')}
          <select id="preset-select">
            <option value="">${tr('preset_pick')}</option>
            ${AMMO_PRESETS.map(
              (p) => `<option value="${p.id}">${tr(p.labelKey as I18nKey)}</option>`,
            ).join('')}
          </select>
        </label>
        <span class="toolbar-sep"></span>
        <button id="btn-copy-json">${tr('btn_copy_json')}</button>
        <button id="btn-import-json">${tr('btn_import_json')}</button>
        <span id="status-msg" class="status-msg">${escapeHtml(state.statusMessage)}</span>
      </div>

      ${
        state.mode === 'lab'
          ? `<div id="lab-root"></div>`
          : state.mode === 'sim'
            ? `<div id="sim-root"></div>`
            : `<div class="workspace">
        <div class="col-left">
          <fieldset>
            <legend>${tr('sec_general')}</legend>
            <div class="row">
              <label>${tr('field_name')}: <input id="inp-name" type="text" style="width: 210px" value="${escapeHtml(d.name)}" /></label>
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
              <label><input type="checkbox" data-trait="ballisticCap" ${d.traits.ballisticCap ? 'checked' : ''} /> ${tr('trait_ballistic_cap')}</label>
              <label><input type="checkbox" data-trait="apCap" ${d.traits.apCap ? 'checked' : ''} /> ${tr('trait_ap_cap')}</label>
              <label><input type="checkbox" data-trait="tracer" ${d.traits.tracer ? 'checked' : ''} /> ${tr('trait_tracer')}</label>
              <label><input type="checkbox" data-trait="smoke" ${d.traits.smoke ? 'checked' : ''} /> ${tr('trait_smoke')}</label>
              <label><input type="checkbox" data-trait="finStabilized" ${d.traits.finStabilized ? 'checked' : ''} /> ${tr('trait_fin')}</label>
            </div>
          </fieldset>

          <fieldset>
            <legend>${tr('sec_warhead')}</legend>
            <div class="row">
              <button id="btn-add-solid" class="small-btn" ${d.layers.length >= MAX_WARHEAD_LAYERS ? 'disabled' : ''}>${tr('btn_add_solid')}</button>
              <button id="btn-add-liner" class="small-btn" ${d.layers.length >= MAX_WARHEAD_LAYERS ? 'disabled' : ''}>${tr('btn_add_liner')}</button>
            </div>
            <div class="table-wrap">
              <table class="data-table" id="warhead-table">
                <thead>
                  <tr>
                    <th>${tr('col_enabled')}</th>
                    <th>${tr('col_layer_name')}</th>
                    <th>${tr('col_kind')}</th>
                    <th>${tr('col_discard')}</th>
                    <th>${tr('col_material')}</th>
                    <th>${tr('col_start')}</th>
                    <th>${tr('col_geom')}</th>
                    <th>${tr('col_actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${d.layers.map((l, idx) => renderLayerRow(l, idx, d.layers.length)).join('')}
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
                    <th>${tr('col_diam_mm')}</th>
                    <th>${tr('col_len_mm')}</th>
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
                          ? `<input type="number" step="0.05" min="0" data-pfield="burnTime" value="${st.burnTime ?? 1.0}" />`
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
                      <td><input type="text" style="width: 112px" data-mfield="name" value="${escapeHtml(m.name)}" ${m.isVoid ? 'disabled' : ''} /></td>
                      <td><input type="color" data-mfield="color" value="${m.color}" ${m.isVoid ? 'disabled' : ''} /></td>
                      <td>
                        <select data-mfield="hatch" ${m.isVoid ? 'disabled' : ''}>
                          ${HATCH_OPTIONS.map(
                            (h) =>
                              `<option value="${h}" ${m.hatch === h ? 'selected' : ''}>${tr(`hatch_${h}` as I18nKey)}</option>`,
                          ).join('')}
                        </select>
                      </td>
                      <td><input type="number" step="0.05" min="0" data-mfield="density" value="${m.density}" ${m.isVoid ? 'disabled' : ''} /></td>
                      <td><input type="number" step="10" min="0" data-mfield="strength" value="${m.strength}" ${m.isVoid ? 'disabled' : ''} /></td>
                      <td><input type="number" step="1" min="0" max="100" data-mfield="ductility" value="${m.ductility}" ${m.isVoid ? 'disabled' : ''} /></td>
                      <td><input type="number" step="0.05" min="0" data-mfield="tntEquivalent" value="${m.tntEquivalent}" ${m.isVoid ? 'disabled' : ''} /></td>
                      <td><input type="number" step="0.1" min="0" data-mfield="detonationVelocity" value="${m.detonationVelocity}" ${m.isVoid ? 'disabled' : ''} /></td>
                      <td><input type="number" step="0.05" min="0" data-mfield="insensitivity" value="${m.insensitivity}" ${m.isVoid ? 'disabled' : ''} /></td>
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

          <fieldset>
            <legend>${tr('sec_belt')}</legend>
            <div class="row">
              <button id="btn-belt-add" class="small-btn" ${state.belt.slots.length >= 6 ? 'disabled' : ''}>${tr('btn_belt_add')}</button>
              <button id="btn-belt-rem" class="small-btn" ${state.belt.slots.length <= 3 ? 'disabled' : ''}>${tr('btn_belt_rem')}</button>
            </div>
            <div class="belt-slots" id="belt-slots">
              ${state.belt.slots
                .map(
                  (rid, idx) => `
                <label class="belt-slot-item">#${idx + 1}
                  <select data-bslot="${idx}">
                    ${state.library
                      .map(
                        (r) =>
                          `<option value="${escapeHtml(r.id)}" ${r.id === rid ? 'selected' : ''}>${escapeHtml(r.name)}</option>`,
                      )
                      .join('')}
                  </select>
                </label>
              `,
                )
                .join('')}
            </div>
            <div class="canvas-frame" style="margin-bottom: 6px;">
              <canvas id="belt-canvas"></canvas>
            </div>
            <div id="belt-diag"></div>
          </fieldset>
        </div>
      </div>`
      }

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
    if (state.mode === 'lab') {
      const labRoot = root.querySelector<HTMLElement>('#lab-root');
      if (labRoot) {
        labHandle = renderSelectionLab(labRoot, {
          locale: state.locale,
          design: getActiveDesign(),
          materials: state.materials,
          zoom: state.zoom,
          showGrid: state.showGrid,
          showDimensions: state.showDimensions,
          lab: state.lab,
          pickBuffer,
          history,
          onZoomChange: (z) => {
            state.zoom = z;
          },
          onGridChange: (g) => {
            state.showGrid = g;
          },
          onDimsChange: (dm) => {
            state.showDimensions = dm;
          },
          onDesignNameChange: (name) => {
            const cur = getActiveDesign();
            cur.name = name;
            root
              .querySelectorAll<HTMLOptionElement>(`option[value="${CSS.escape(cur.id)}"]`)
              .forEach((opt) => {
                opt.textContent = cur.name;
              });
          },
          onUndo: () => {
            const cur = getActiveDesign();
            const prev = history.undo(cur);
            if (!prev) return;
            const idx = state.library.findIndex((r) => r.id === cur.id);
            if (idx >= 0) state.library[idx] = prev;
            renderFull();
          },
          onRedo: () => {
            const cur = getActiveDesign();
            const next = history.redo(cur);
            if (!next) return;
            const idx = state.library.findIndex((r) => r.id === cur.id);
            if (idx >= 0) state.library[idx] = next;
            renderFull();
          },
          onRequestFullRender: () => renderFull(),
        });
      }
    } else if (state.mode === 'sim') {
      labHandle = null;
      const simRoot = root.querySelector<HTMLElement>('#sim-root');
      if (simRoot) {
        renderSimulationView(simRoot, {
          locale: state.locale,
          design: getActiveDesign(),
          materials: state.materials,
          sim: state.sim,
        });
      }
    } else {
      labHandle = null;
      refreshPreviewOnly();
    }
  }

  function bindEvents(): void {
    const design = getActiveDesign();

    root.querySelector('#btn-mode-form')?.addEventListener('click', () => {
      if (state.mode === 'form') return;
      state.mode = 'form';
      renderFull();
    });

    root.querySelector('#btn-mode-lab')?.addEventListener('click', () => {
      if (state.mode === 'lab') return;
      state.mode = 'lab';
      renderFull();
    });

    root.querySelector('#btn-mode-sim')?.addEventListener('click', () => {
      if (state.mode === 'sim') return;
      state.mode = 'sim';
      renderFull();
    });

    root.querySelector<HTMLSelectElement>('#sel-lang')?.addEventListener('change', (e) => {
      const next = (e.target as HTMLSelectElement).value as Locale;
      if (LOCALE_OPTIONS.some((opt) => opt.code === next) && next !== state.locale) {
        state.locale = next;
        state.statusMessage = '';
        renderFull();
      }
    });

    // Library controls
    root.querySelector<HTMLSelectElement>('#round-select')?.addEventListener('change', (e) => {
      state.activeRoundId = (e.target as HTMLSelectElement).value;
      state.zoom = 1;
      history.clear();
      state.lab.selection = emptySelection();
      state.lab.hover = null;
      state.lab.panX = 0;
      state.lab.panY = 0;
      state.statusMessage = '';
      renderFull();
    });

    root.querySelector('#btn-dup-round')?.addEventListener('click', () => {
      const copy = cloneDesign(design);
      copy.id = nextRoundId();
      copy.name = `${design.name} (Copy)`;
      state.library.push(copy);
      state.activeRoundId = copy.id;
      renderFull();
    });

    root.querySelector('#btn-del-round')?.addEventListener('click', () => {
      if (state.library.length <= 1) return;
      const idx = state.library.findIndex((r) => r.id === design.id);
      state.library.splice(idx, 1);
      const fallback = state.library[Math.max(0, idx - 1)];
      state.activeRoundId = fallback.id;
      // Fix belt slots pointing to deleted round
      state.belt.slots = state.belt.slots.map((sid) => (sid === design.id ? fallback.id : sid));
      renderFull();
    });

    root.querySelector<HTMLSelectElement>('#preset-select')?.addEventListener('change', (e) => {
      const pid = (e.target as HTMLSelectElement).value;
      if (!pid) return;
      const preset = AMMO_PRESETS.find((p) => p.id === pid);
      if (preset) {
        const fresh = cloneDesign(preset.design);
        fresh.id = nextRoundId();
        state.library.push(fresh);
        state.activeRoundId = fresh.id;
        state.zoom = 1;
        state.statusMessage = '';
        renderFull();
      }
    });

    // Copy JSON
    root.querySelector('#btn-copy-json')?.addEventListener('click', async () => {
      const payload: AmmoDesign = {
        ...design,
        customMaterials: state.materials.filter((m) => !m.isVoid),
      };
      const json = JSON.stringify(payload, null, 2);
      try {
        await navigator.clipboard.writeText(json);
        state.statusMessage = tr('copied_ok');
        refreshPreviewOnly();
      } catch {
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
        ta.value = await navigator.clipboard.readText();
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
        state.materials = result.materials;
        state.library.push(result.design);
        state.activeRoundId = result.design.id;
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
      design.name = (e.target as HTMLInputElement).value;
      // Sync name in library & belt dropdowns without rebuilding DOM
      root
        .querySelectorAll<HTMLOptionElement>(`option[value="${CSS.escape(design.id)}"]`)
        .forEach((opt) => {
          opt.textContent = design.name;
        });
      refreshPreviewOnly();
    });

    root.querySelector<HTMLInputElement>('#inp-seating')?.addEventListener('input', (e) => {
      design.seatingDepth = toIntMm(Number((e.target as HTMLInputElement).value), 0);
      refreshPreviewOnly();
    });

    root.querySelector<HTMLSelectElement>('#sel-fuze')?.addEventListener('change', (e) => {
      design.traits.fuze = (e.target as HTMLSelectElement).value as FuzeType;
      refreshPreviewOnly();
    });

    root.querySelectorAll<HTMLInputElement>('input[data-trait]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const key = cb.dataset.trait as keyof AmmoDesign['traits'];
        if (key !== 'fuze') {
          design.traits[key] = cb.checked;
          refreshPreviewOnly();
        }
      });
    });

    // Warhead Layers
    root.querySelector('#btn-add-solid')?.addEventListener('click', () => {
      if (design.layers.length >= MAX_WARHEAD_LAYERS) return;
      design.layers.push({
        kind: 'solid',
        name: `Layer ${design.layers.length + 1}`,
        enabled: true,
        discarding: false,
        start: 20,
        tail: { length: 0, shape: 1.0 },
        body: { length: 80, diameter: 40 },
        head: { length: 30, shape: 0.3 },
        material: 'Tungsten_Alloy',
      });
      renderFull();
    });

    root.querySelector('#btn-add-liner')?.addEventListener('click', () => {
      if (design.layers.length >= MAX_WARHEAD_LAYERS) return;
      const layer: ShapedChargeLayer = {
        kind: 'shaped_charge',
        name: 'HEAT Charge',
        enabled: true,
        discarding: false,
        start: 20,
        tail: { length: 0, shape: 1.0 },
        body: { length: 100, diameter: 65 },
        chargeMaterial: 'Picric_Acid',
        linerDepth: 70,
        linerThickness: 2,
        linerShape: 1.0,
        linerMaterial: 'Copper',
      };
      enforceShapedChargeConstraints(layer);
      design.layers.push(layer);
      renderFull();
    });

    const whTable = root.querySelector('#warhead-table');
    whTable?.addEventListener('input', handleLayerChange);
    whTable?.addEventListener('change', handleLayerChange);
    whTable?.addEventListener('click', handleLayerAction);

    // Propulsion
    const propTable = root.querySelector('#propulsion-table');
    propTable?.addEventListener('input', handlePropulsionInput);
    propTable?.addEventListener('change', handlePropulsionChange);
    propTable?.addEventListener('click', handlePropulsionAction);

    root.querySelector('#btn-add-rocket')?.addEventListener('click', () => {
      const firstPropIdx = design.propulsion.findIndex((s) => s.type === 'propellant');
      const insertIdx = firstPropIdx === -1 ? design.propulsion.length : firstPropIdx;
      const refD = computeGeometry(design).summary.warheadRefDiameter || 75;
      design.propulsion.splice(insertIdx, 0, {
        type: 'rocket',
        diameter: Math.max(20, refD - 10),
        length: 220,
        material: 'Solid_Rocket_Fuel',
        burnTime: 1.0,
      });
      renderFull();
    });

    root.querySelector('#btn-add-propellant')?.addEventListener('click', () => {
      const refD = computeGeometry(design).summary.warheadRefDiameter || 75;
      design.propulsion.push({
        type: 'propellant',
        diameter: Math.max(20, refD),
        length: 160,
        material: 'Double_Base_Propellant',
      });
      renderFull();
    });

    // Materials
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

    // Belt controls
    root.querySelector('#btn-belt-add')?.addEventListener('click', () => {
      if (state.belt.slots.length >= 6) return;
      state.belt.slots.push(design.id);
      renderFull();
    });
    root.querySelector('#btn-belt-rem')?.addEventListener('click', () => {
      if (state.belt.slots.length <= 3) return;
      state.belt.slots.pop();
      renderFull();
    });
    root.querySelector('#belt-slots')?.addEventListener('change', (e) => {
      const sel = e.target as HTMLSelectElement;
      const idx = Number(sel.dataset.bslot);
      if (Number.isInteger(idx) && idx >= 0 && idx < state.belt.slots.length) {
        state.belt.slots[idx] = sel.value;
        refreshPreviewOnly();
      }
    });
  }

  function handleLayerChange(e: Event): void {
    const target = e.target as HTMLInputElement | HTMLSelectElement;
    const trEl = target.closest<HTMLTableRowElement>('tr[data-layer]');
    if (!trEl) return;
    const idx = Number(trEl.dataset.layer);
    const field = target.dataset.lfield;
    const layer = getActiveDesign().layers[idx];
    if (!layer || !field) return;

    if (field === 'enabled') {
      layer.enabled = (target as HTMLInputElement).checked;
    } else if (field === 'discarding') {
      layer.discarding = (target as HTMLInputElement).checked;
    } else if (field === 'name') {
      layer.name = target.value;
    } else if (field === 'start') {
      layer.start = toSignedIntMm(Number(target.value));
    } else if (layer.kind === 'solid') {
      if (field === 'material') {
        layer.material = target.value;
      } else {
        const [seg, prop] = field.split('.') as ['tail' | 'body' | 'head', string];
        const val = Number(target.value);
        if (prop === 'shape') {
          (layer[seg] as unknown as Record<string, number>)[prop] = val;
        } else {
          (layer[seg] as unknown as Record<string, number>)[prop] = toIntMm(val, 0);
        }
      }
    } else {
      // ShapedChargeLayer with strict auto-clamping
      if (field === 'chargeMaterial') {
        layer.chargeMaterial = target.value;
      } else if (field === 'linerMaterial') {
        layer.linerMaterial = target.value;
      } else if (field === 'tail.length') {
        layer.tail.length = toIntMm(Number(target.value), 0);
      } else if (field === 'tail.shape') {
        layer.tail.shape = Number(target.value);
      } else if (field === 'body.length') {
        layer.body.length = toIntMm(Number(target.value), 1);
      } else if (field === 'body.diameter') {
        layer.body.diameter = toIntMm(Number(target.value), 4);
      } else if (field === 'linerDepth') {
        layer.linerDepth = toIntMm(Number(target.value), 1);
      } else if (field === 'linerThickness') {
        layer.linerThickness = toIntMm(Number(target.value), 1);
      } else if (field === 'linerShape') {
        layer.linerShape = Number(target.value);
      }

      enforceShapedChargeConstraints(layer);

      // Sync strictly clamped values & max attributes in DOM without losing focus
      const depthInput = trEl.querySelector<HTMLInputElement>('input[data-lfield="linerDepth"]');
      if (depthInput) {
        depthInput.max = String(layer.body.length);
        if (depthInput !== target || Number(depthInput.value) !== layer.linerDepth) {
          depthInput.value = String(layer.linerDepth);
        }
      }
      const maxThick = Math.max(1, Math.min(20, Math.floor(layer.body.diameter / 4)));
      const thickInput = trEl.querySelector<HTMLInputElement>('input[data-lfield="linerThickness"]');
      if (thickInput) {
        thickInput.max = String(maxThick);
        if (thickInput !== target || Number(thickInput.value) !== layer.linerThickness) {
          thickInput.value = String(layer.linerThickness);
        }
      }
    }
    refreshPreviewOnly();
  }

  function handleLayerAction(e: Event): void {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-laction]');
    if (!btn) return;
    const trEl = btn.closest<HTMLTableRowElement>('tr[data-layer]');
    if (!trEl) return;
    const idx = Number(trEl.dataset.layer);
    const action = btn.dataset.laction;
    const arr = getActiveDesign().layers;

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

  function handlePropulsionInput(e: Event): void {
    const target = e.target as HTMLInputElement;
    const trEl = target.closest<HTMLTableRowElement>('tr[data-stage]');
    if (!trEl) return;
    const idx = Number(trEl.dataset.stage);
    const field = target.dataset.pfield;
    const stage = getActiveDesign().propulsion[idx];
    if (!stage || !field) return;

    if (field === 'diameter') stage.diameter = toIntMm(Number(target.value), 1);
    else if (field === 'length') stage.length = toIntMm(Number(target.value), 1);
    else if (field === 'burnTime') stage.burnTime = Math.max(0.01, Number(target.value) || 0.01);
    refreshPreviewOnly();
  }

  function handlePropulsionChange(e: Event): void {
    const target = e.target as HTMLSelectElement;
    const trEl = target.closest<HTMLTableRowElement>('tr[data-stage]');
    if (!trEl) return;
    const idx = Number(trEl.dataset.stage);
    const field = target.dataset.pfield;
    const stage = getActiveDesign().propulsion[idx];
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
    const arr = getActiveDesign().propulsion;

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
    if (!mat || !field || mat.isVoid) return;

    if (field === 'name') {
      mat.name = target.value;
      root
        .querySelectorAll<HTMLOptionElement>(`option[value="${CSS.escape(mat.id)}"]`)
        .forEach((opt) => {
          opt.textContent = mat.name;
        });
    } else if (field === 'color') {
      mat.color = target.value;
    } else if (field === 'hatch') {
      mat.hatch = target.value as HatchPattern;
    } else {
      const val = Number(target.value);
      (mat as unknown as Record<string, number>)[field] = Number.isFinite(val) ? Math.max(0, val) : 0;
    }
    refreshPreviewOnly();
  }

  window.addEventListener('keydown', (e) => {
    if (state.mode !== 'lab') return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      const cur = getActiveDesign();
      const prev = history.undo(cur);
      if (prev) {
        const idx = state.library.findIndex((r) => r.id === cur.id);
        if (idx >= 0) state.library[idx] = prev;
        renderFull();
      }
    } else if (
      (e.ctrlKey || e.metaKey) &&
      (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))
    ) {
      e.preventDefault();
      const cur = getActiveDesign();
      const next = history.redo(cur);
      if (next) {
        const idx = state.library.findIndex((r) => r.id === cur.id);
        if (idx >= 0) state.library[idx] = next;
        renderFull();
      }
    }
  });

  window.addEventListener('resize', () => {
    if (state.mode === 'lab') {
      labHandle?.refreshCanvasAndStatus();
    } else {
      refreshPreviewOnly();
    }
  });

  renderFull();
}
