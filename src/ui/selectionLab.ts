import { t, type I18nKey, type Locale } from '../i18n';
import {
  computeGeometry,
  enforceShapedChargeConstraints,
  MAX_WARHEAD_LAYERS,
  toIntMm,
  toSignedIntMm,
} from '../model/geometry';
import {
  batchDeltaLayerDiameter,
  batchDeltaLayerStart,
  batchDeltaStageDiameter,
  batchDeltaStageLength,
  batchSetLayerDiscarding,
  batchSetLayerEnabled,
  batchSetSolidLayerMaterial,
  batchSetStageMaterial,
  canBatchEditLayerMaterial,
  emptySelection,
  isSelected,
  pruneSelection,
  selectSingle,
  toggleMultiSelect,
  type SelectionState,
  type SelectionTarget,
} from '../model/selection';
import { DesignHistory } from '../model/history';
import type {
  AmmoDesign,
  FuzeType,
  Material,
  PropulsionType,
  ShapedChargeLayer,
} from '../model/types';
import {
  AmmoPickBuffer,
  renderAmmoCanvas,
  type CanvasViewportMetrics,
  type LockedViewportTransform,
} from './canvas';
import { clamp } from '../model/geometry';
import { hitTestDimension, type BlueprintDimension } from './dimensions';

const FUZE_OPTIONS: FuzeType[] = ['none', 'impact', 'base_delay', 'timed', 'proximity'];

export interface SelectionLabState {
  selection: SelectionState;
  hover: SelectionTarget | null;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  showHitboxDebug: boolean;
  showBlueprintDims: boolean;
  hitboxInflatePx: number;
  panX: number;
  panY: number;
  cursorWorld: { z: number; r: number } | null;
}

export function createSelectionLabState(): SelectionLabState {
  return {
    selection: emptySelection(),
    hover: null,
    leftCollapsed: false,
    rightCollapsed: false,
    showHitboxDebug: false,
    showBlueprintDims: true,
    hitboxInflatePx: 4,
    panX: 0,
    panY: 0,
    cursorWorld: null,
  };
}

export interface SelectionLabContext {
  locale: Locale;
  design: AmmoDesign;
  materials: Material[];
  zoom: number;
  showGrid: boolean;
  showDimensions: boolean;
  lab: SelectionLabState;
  pickBuffer: AmmoPickBuffer;
  history: DesignHistory;
  onZoomChange: (zoom: number) => void;
  onGridChange: (show: boolean) => void;
  onDimsChange: (show: boolean) => void;
  onDesignNameChange: (name: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onRequestFullRender: () => void;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function targetLabel(design: AmmoDesign, target: SelectionTarget, tr: (k: I18nKey) => string): string {
  if (target.kind === 'layer') {
    const l = design.layers[target.index];
    return l ? `L${target.index + 1}: ${l.name}` : `L${target.index + 1}`;
  }
  const st = design.propulsion[target.index];
  if (!st) return `P${target.index + 1}`;
  return `P${target.index + 1}: ${tr(st.type === 'rocket' ? 'type_rocket' : 'type_propellant')} (${st.diameter}×${st.length})`;
}

export function renderSelectionLab(container: HTMLElement, ctx: SelectionLabContext): {
  refreshCanvasAndStatus: () => void;
} {
  const tr = (key: I18nKey, params?: Record<string, string | number>) => t(ctx.locale, key, params);
  const { design, lab } = ctx;

  // Prune stale selection indices
  lab.selection = pruneSelection(lab.selection, design.layers.length, design.propulsion.length);

  const renderMatOptions = (selectedId: string): string =>
    ctx.materials
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}" ${m.id === selectedId ? 'selected' : ''}>${escapeHtml(m.name)}</option>`,
      )
      .join('');

  const buildTraitLabels = (): string[] => {
    const tags: string[] = [];
    const trt = design.traits;
    if (design.layers.some((l) => l.enabled && l.discarding)) tags.push(tr('col_discard'));
    if (trt.ballisticCap) tags.push(tr('trait_ballistic_cap'));
    if (trt.apCap) tags.push(tr('trait_ap_cap'));
    if (trt.tracer) tags.push(tr('trait_tracer'));
    if (trt.smoke) tags.push(tr('trait_smoke'));
    if (trt.finStabilized) tags.push(tr('trait_fin'));
    if (trt.fuze !== 'none') tags.push(`${tr('trait_fuze')}: ${tr(`fuze_${trt.fuze}` as I18nKey)}`);
    return tags;
  };

  // Build Inspector HTML based on selection count (0, 1, or 2+)
  const renderInspectorBody = (): string => {
    const items = lab.selection.items;

    // 0 selected -> Round Overview
    if (items.length === 0) {
      return `
        <div class="lab-muted">${tr('lab_no_selection')}</div>
        <div class="insp-group">
          <div class="insp-row"><label>${tr('field_name')}</label><input id="lab-inp-name" type="text" value="${escapeHtml(design.name)}" /></div>
          <div class="insp-row"><label>${tr('field_seating')}</label><input id="lab-inp-seating" type="number" step="1" min="0" value="${design.seatingDepth}" /></div>
          <div class="insp-row"><label>${tr('trait_fuze')}</label>
            <select id="lab-sel-fuze">
              ${FUZE_OPTIONS.map((f) => `<option value="${f}" ${design.traits.fuze === f ? 'selected' : ''}>${tr(`fuze_${f}` as I18nKey)}</option>`).join('')}
            </select>
          </div>
          <div class="traits-grid" style="margin-top:6px;">
            <label><input type="checkbox" data-lab-trait="ballisticCap" ${design.traits.ballisticCap ? 'checked' : ''} /> ${tr('trait_ballistic_cap')}</label>
            <label><input type="checkbox" data-lab-trait="apCap" ${design.traits.apCap ? 'checked' : ''} /> ${tr('trait_ap_cap')}</label>
            <label><input type="checkbox" data-lab-trait="tracer" ${design.traits.tracer ? 'checked' : ''} /> ${tr('trait_tracer')}</label>
            <label><input type="checkbox" data-lab-trait="smoke" ${design.traits.smoke ? 'checked' : ''} /> ${tr('trait_smoke')}</label>
            <label><input type="checkbox" data-lab-trait="finStabilized" ${design.traits.finStabilized ? 'checked' : ''} /> ${tr('trait_fin')}</label>
          </div>
        </div>
        <div id="lab-summary-box" class="insp-group"></div>
        <div id="lab-diag-box" class="insp-group"></div>
      `;
    }

    // 1 selected -> Single-Object Inspector
    if (items.length === 1) {
      const sel = items[0];
      if (sel.kind === 'layer') {
        const layer = design.layers[sel.index];
        if (!layer) return '';
        if (layer.kind === 'solid') {
          return `
            <div class="insp-header">
              <strong>L${sel.index + 1} · ${tr('kind_solid')}</strong>
              <button id="lab-btn-clear" class="small-btn">${tr('lab_clear_sel')}</button>
            </div>
            <div class="insp-group" id="lab-single-form">
              <div class="insp-row"><label>${tr('col_layer_name')}</label><input type="text" data-sfield="name" value="${escapeHtml(layer.name)}" /></div>
              <div class="insp-row">
                <label><input type="checkbox" data-sfield="enabled" ${layer.enabled ? 'checked' : ''} /> ${tr('col_enabled')}</label>
                <label><input type="checkbox" data-sfield="discarding" ${layer.discarding ? 'checked' : ''} /> ${tr('col_discard')}</label>
              </div>
              <div class="insp-row"><label>${tr('col_material')}</label><select data-sfield="material">${renderMatOptions(layer.material)}</select></div>
              <div class="insp-row"><label>${tr('col_start')} (mm)</label><input type="number" step="1" data-sfield="start" value="${layer.start}" /></div>
              <hr class="insp-hr" />
              <div class="insp-row"><label>${tr('lbl_tail')} L (mm)</label><input type="number" step="1" min="0" data-sfield="tail.length" value="${layer.tail.length}" /></div>
              <div class="insp-row"><label>${tr('lbl_tail')} k</label>
                <input type="range" min="0.6" max="1" step="0.02" data-sfield="tail.shape" value="${layer.tail.shape}" />
                <input class="num-xs" type="number" min="0.6" max="1" step="0.02" data-sfield="tail.shape" value="${layer.tail.shape}" />
              </div>
              <div class="insp-row"><label>${tr('lbl_body')} L (mm)</label><input type="number" step="1" min="0" data-sfield="body.length" value="${layer.body.length}" /></div>
              <div class="insp-row"><label>${tr('lbl_body')} Ø (mm)</label><input type="number" step="1" min="0" data-sfield="body.diameter" value="${layer.body.diameter}" /></div>
              <div class="insp-row"><label>${tr('lbl_head')} L (mm)</label><input type="number" step="1" min="0" data-sfield="head.length" value="${layer.head.length}" /></div>
              <div class="insp-row"><label>${tr('lbl_head')} s</label>
                <input type="range" min="0" max="1" step="0.02" data-sfield="head.shape" value="${layer.head.shape}" />
                <input class="num-xs" type="number" min="0" max="1" step="0.02" data-sfield="head.shape" value="${layer.head.shape}" />
              </div>
            </div>
          `;
        } else {
          const maxThick = Math.max(1, Math.min(20, Math.floor(layer.body.diameter / 4)));
          return `
            <div class="insp-header">
              <strong>L${sel.index + 1} · ${tr('kind_liner')}</strong>
              <button id="lab-btn-clear" class="small-btn">${tr('lab_clear_sel')}</button>
            </div>
            <div class="insp-group" id="lab-single-form">
              <div class="insp-row"><label>${tr('col_layer_name')}</label><input type="text" data-sfield="name" value="${escapeHtml(layer.name)}" /></div>
              <div class="insp-row">
                <label><input type="checkbox" data-sfield="enabled" ${layer.enabled ? 'checked' : ''} /> ${tr('col_enabled')}</label>
                <label><input type="checkbox" data-sfield="discarding" ${layer.discarding ? 'checked' : ''} /> ${tr('col_discard')}</label>
              </div>
              <div class="insp-row"><label>${tr('col_material')}</label><select data-sfield="chargeMaterial">${renderMatOptions(layer.chargeMaterial)}</select></div>
              <div class="insp-row"><label>${tr('col_start')} (mm)</label><input type="number" step="1" data-sfield="start" value="${layer.start}" /></div>
              <hr class="insp-hr" />
              <div class="insp-row"><label>${tr('lbl_tail')} L (mm)</label><input type="number" step="1" min="0" data-sfield="tail.length" value="${layer.tail.length}" /></div>
              <div class="insp-row"><label>${tr('lbl_tail')} k</label>
                <input type="range" min="0.6" max="1" step="0.02" data-sfield="tail.shape" value="${layer.tail.shape}" />
                <input class="num-xs" type="number" min="0.6" max="1" step="0.02" data-sfield="tail.shape" value="${layer.tail.shape}" />
              </div>
              <div class="insp-row"><label>${tr('lbl_body')} L (mm)</label><input type="number" step="1" min="1" data-sfield="body.length" value="${layer.body.length}" /></div>
              <div class="insp-row"><label>${tr('lbl_body')} Ø (mm)</label><input type="number" step="1" min="4" data-sfield="body.diameter" value="${layer.body.diameter}" /></div>
              <hr class="insp-hr" />
              <div class="insp-row"><label>${tr('lbl_liner')}</label><select data-sfield="linerMaterial">${renderMatOptions(layer.linerMaterial)}</select></div>
              <div class="insp-row"><label>${tr('lbl_depth')} (mm)</label><input type="number" step="1" min="1" max="${layer.body.length}" data-sfield="linerDepth" value="${layer.linerDepth}" /></div>
              <div class="insp-row"><label>${tr('lbl_thick')} (mm)</label><input type="number" step="1" min="1" max="${maxThick}" data-sfield="linerThickness" value="${layer.linerThickness}" /></div>
              <div class="insp-row"><label>${tr('lbl_n')}</label>
                <input type="range" min="0.4" max="2.5" step="0.05" data-sfield="linerShape" value="${layer.linerShape}" />
                <input class="num-xs" type="number" min="0.4" max="2.5" step="0.05" data-sfield="linerShape" value="${layer.linerShape}" />
              </div>
            </div>
          `;
        }
      } else {
        const st = design.propulsion[sel.index];
        if (!st) return '';
        return `
          <div class="insp-header">
            <strong>P${sel.index + 1} · ${tr(st.type === 'rocket' ? 'type_rocket' : 'type_propellant')}</strong>
            <button id="lab-btn-clear" class="small-btn">${tr('lab_clear_sel')}</button>
          </div>
          <div class="insp-group" id="lab-single-stage-form">
            <div class="insp-row"><label>${tr('col_type')}</label>
              <select data-psfield="type">
                <option value="rocket" ${st.type === 'rocket' ? 'selected' : ''}>${tr('type_rocket')}</option>
                <option value="propellant" ${st.type === 'propellant' ? 'selected' : ''}>${tr('type_propellant')}</option>
              </select>
            </div>
            <div class="insp-row"><label>${tr('col_material')}</label><select data-psfield="material">${renderMatOptions(st.material)}</select></div>
            <div class="insp-row"><label>${tr('col_diam_mm')}</label><input type="number" step="1" min="1" data-psfield="diameter" value="${st.diameter}" /></div>
            <div class="insp-row"><label>${tr('col_len_mm')}</label><input type="number" step="1" min="1" data-psfield="length" value="${st.length}" /></div>
            ${
              sel.index === 0
                ? `<div class="insp-row"><label>${tr('field_seating')}</label><input type="number" step="1" min="0" data-psfield="seatingDepth" value="${design.seatingDepth}" /></div>`
                : ''
            }
            ${
              st.type === 'rocket'
                ? `<div class="insp-row"><label>${tr('col_burn')}</label><input type="number" step="0.05" min="0" data-psfield="burnTime" value="${st.burnTime ?? 1.0}" /></div>`
                : ''
            }
          </div>
        `;
      }
    }

    // 2+ selected -> Multi-Select Whitelist Batch Inspector
    const kind = items[0].kind;
    const indices = items.map((it) => it.index);
    const chips = items
      .map((it) => `<span class="sel-chip">${escapeHtml(targetLabel(design, it, tr))}</span>`)
      .join('');

    if (kind === 'layer') {
      const canMat = canBatchEditLayerMaterial(design, indices);
      const firstLayer = design.layers[indices[0]];
      const defaultBatchMat =
        firstLayer && firstLayer.kind === 'solid' ? firstLayer.material : 'Steel_RHA';
      return `
        <div class="insp-header">
          <strong>${tr('lab_multi_title', { count: items.length })}</strong>
          <button id="lab-btn-clear" class="small-btn">${tr('lab_clear_sel')}</button>
        </div>
        <div class="sel-chips">${chips}</div>
        <div class="insp-group" id="lab-batch-layer">
          <div class="insp-row">
            <label>${tr('lab_batch_enabled')}</label>
            <div class="btn-group">
              <button class="small-btn" data-blact="en_on">${tr('lab_batch_all_on')}</button>
              <button class="small-btn" data-blact="en_off">${tr('lab_batch_all_off')}</button>
            </div>
          </div>
          <div class="insp-row">
            <label>${tr('lab_batch_discard')}</label>
            <div class="btn-group">
              <button class="small-btn" data-blact="disc_on">${tr('lab_batch_all_on')}</button>
              <button class="small-btn" data-blact="disc_off">${tr('lab_batch_all_off')}</button>
            </div>
          </div>
          <hr class="insp-hr" />
          <div class="insp-row">
            <label>${tr('lab_batch_start_delta')}</label>
            <div class="btn-group">
              <button class="small-btn" data-blstart="-10">-10</button>
              <button class="small-btn" data-blstart="-1">-1</button>
              <button class="small-btn" data-blstart="1">+1</button>
              <button class="small-btn" data-blstart="10">+10</button>
            </div>
          </div>
          <div class="insp-row">
            <label></label>
            <div class="btn-group">
              <input id="lab-delta-start-val" class="num-xs" type="number" step="1" value="5" />
              <button id="lab-delta-start-apply" class="small-btn">${tr('lab_batch_apply')}</button>
            </div>
          </div>
          <hr class="insp-hr" />
          <div class="insp-row">
            <label>${tr('lab_batch_diam_delta')}</label>
            <div class="btn-group">
              <button class="small-btn" data-bldiam="-10">-10</button>
              <button class="small-btn" data-bldiam="-2">-2</button>
              <button class="small-btn" data-bldiam="2">+2</button>
              <button class="small-btn" data-bldiam="10">+10</button>
            </div>
          </div>
          <div class="insp-row">
            <label></label>
            <div class="btn-group">
              <input id="lab-delta-diam-val" class="num-xs" type="number" step="1" value="4" />
              <button id="lab-delta-diam-apply" class="small-btn">${tr('lab_batch_apply')}</button>
            </div>
          </div>
          ${
            canMat
              ? `
            <hr class="insp-hr" />
            <div class="insp-row">
              <label>${tr('lab_batch_material')}</label>
              <div class="btn-group">
                <select id="lab-batch-mat-sel">${renderMatOptions(defaultBatchMat)}</select>
                <button id="lab-batch-mat-apply" class="small-btn">${tr('lab_batch_apply')}</button>
              </div>
            </div>
          `
              : ''
          }
        </div>
        <div class="lab-muted">${tr('lab_batch_forbidden_note')}</div>
      `;
    } else {
      return `
        <div class="insp-header">
          <strong>${tr('lab_multi_title', { count: items.length })}</strong>
          <button id="lab-btn-clear" class="small-btn">${tr('lab_clear_sel')}</button>
        </div>
        <div class="sel-chips">${chips}</div>
        <div class="insp-group" id="lab-batch-stage">
          <div class="insp-row">
            <label>${tr('lab_batch_material')}</label>
            <div class="btn-group">
              <select id="lab-batch-smat-sel">${renderMatOptions(
                design.propulsion[indices[0]]?.material ?? 'Double_Base_Propellant',
              )}</select>
              <button id="lab-batch-smat-apply" class="small-btn">${tr('lab_batch_apply')}</button>
            </div>
          </div>
          <hr class="insp-hr" />
          <div class="insp-row">
            <label>${tr('lab_batch_stage_diam_delta')}</label>
            <div class="btn-group">
              <button class="small-btn" data-bsdiam="-10">-10</button>
              <button class="small-btn" data-bsdiam="-2">-2</button>
              <button class="small-btn" data-bsdiam="2">+2</button>
              <button class="small-btn" data-bsdiam="10">+10</button>
            </div>
          </div>
          <div class="insp-row">
            <label>${tr('lab_batch_stage_len_delta')}</label>
            <div class="btn-group">
              <button class="small-btn" data-bslen="-20">-20</button>
              <button class="small-btn" data-bslen="-5">-5</button>
              <button class="small-btn" data-bslen="5">+5</button>
              <button class="small-btn" data-bslen="20">+20</button>
            </div>
          </div>
        </div>
        <div class="lab-muted">${tr('lab_batch_forbidden_note')}</div>
      `;
    }
  };

  container.innerHTML = `
    <div class="cad-shell">
      <div class="cad-sidebar cad-left ${lab.leftCollapsed ? 'collapsed' : ''}">
        <div class="cad-pane-bar">
          ${lab.leftCollapsed ? '' : `<span>${tr('lab_outliner')}</span>`}
          <button id="lab-toggle-left" class="small-btn">${lab.leftCollapsed ? '»' : '«'}</button>
        </div>
        ${
          lab.leftCollapsed
            ? ''
            : `
          <div class="cad-pane-body">
            <div class="outliner-head">
              <strong>Warhead (${design.layers.length}/${MAX_WARHEAD_LAYERS})</strong>
              <div class="btn-group">
                <button id="lab-add-solid" class="small-btn" ${design.layers.length >= MAX_WARHEAD_LAYERS ? 'disabled' : ''}>+S</button>
                <button id="lab-add-heat" class="small-btn" ${design.layers.length >= MAX_WARHEAD_LAYERS ? 'disabled' : ''}>+H</button>
              </div>
            </div>
            <div class="outliner-list" id="lab-layer-list">
              ${design.layers
                .map((l, idx) => {
                  const sel = isSelected(lab.selection, { kind: 'layer', index: idx });
                  return `
                    <div class="outliner-item ${sel ? 'selected' : ''} ${l.enabled ? '' : 'dimmed'}" data-okind="layer" data-oidx="${idx}">
                      <input type="checkbox" class="outliner-eye" data-oeye="${idx}" ${l.enabled ? 'checked' : ''} title="Toggle enabled" />
                      <span class="kind-badge ${l.kind}">${tr(l.kind === 'shaped_charge' ? 'kind_liner' : 'kind_solid')}</span>
                      <span class="outliner-name">L${idx + 1} ${escapeHtml(l.name)}</span>
                      <span class="outliner-acts">
                        <button class="small-btn" data-oact="up" ${idx === 0 ? 'disabled' : ''}>↑</button>
                        <button class="small-btn" data-oact="down" ${idx === design.layers.length - 1 ? 'disabled' : ''}>↓</button>
                        <button class="small-btn" data-oact="del">✕</button>
                      </span>
                    </div>
                  `;
                })
                .join('')}
            </div>

            <div class="outliner-head" style="margin-top:8px;">
              <strong>Propulsion (${design.propulsion.length})</strong>
              <div class="btn-group">
                <button id="lab-add-rocket" class="small-btn">+R</button>
                <button id="lab-add-prop" class="small-btn">+P</button>
              </div>
            </div>
            <div class="outliner-list" id="lab-stage-list">
              ${design.propulsion
                .map((st, idx) => {
                  const sel = isSelected(lab.selection, { kind: 'stage', index: idx });
                  return `
                    <div class="outliner-item ${sel ? 'selected' : ''}" data-okind="stage" data-oidx="${idx}">
                      <span class="kind-badge">${tr(st.type === 'rocket' ? 'type_rocket' : 'type_propellant')}</span>
                      <span class="outliner-name">P${idx + 1} ${st.diameter}×${st.length}</span>
                      <span class="outliner-acts">
                        <button class="small-btn" data-osact="up" ${idx === 0 ? 'disabled' : ''}>↑</button>
                        <button class="small-btn" data-osact="down" ${idx === design.propulsion.length - 1 ? 'disabled' : ''}>↓</button>
                        <button class="small-btn" data-osact="del">✕</button>
                      </span>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        `
        }
      </div>

      <div class="cad-center">
        <div class="cad-viewport-bar">
          <button id="lab-undo" class="small-btn" ${ctx.history.canUndo() ? '' : 'disabled'} title="Ctrl+Z">${tr('lab_undo')}</button>
          <button id="lab-redo" class="small-btn" ${ctx.history.canRedo() ? '' : 'disabled'} title="Ctrl+Y">${tr('lab_redo')}</button>
          <span class="toolbar-sep"></span>
          <button id="lab-zoom-in" class="small-btn">+</button>
          <button id="lab-zoom-out" class="small-btn">-</button>
          <button id="lab-zoom-fit" class="small-btn">${tr('btn_fit')}</button>
          <label><input id="lab-chk-grid" type="checkbox" ${ctx.showGrid ? 'checked' : ''} /> ${tr('chk_grid')}</label>
          <label><input id="lab-chk-dims" type="checkbox" ${ctx.showDimensions ? 'checked' : ''} /> ${tr('chk_dims')}</label>
          <label><input id="lab-chk-bp" type="checkbox" ${lab.showBlueprintDims ? 'checked' : ''} /> <strong>${tr('lab_blueprint_dims')}</strong></label>
          <span class="toolbar-sep"></span>
          <label><input id="lab-chk-hitbox" type="checkbox" ${lab.showHitboxDebug ? 'checked' : ''} /> ${tr('lab_hitbox_debug')}</label>
          <label>${tr('lab_inflate')}
            <select id="lab-sel-inflate">
              <option value="0" ${lab.hitboxInflatePx === 0 ? 'selected' : ''}>0 px</option>
              <option value="4" ${lab.hitboxInflatePx === 4 ? 'selected' : ''}>4 px</option>
              <option value="8" ${lab.hitboxInflatePx === 8 ? 'selected' : ''}>8 px</option>
            </select>
          </label>
          <span class="lab-hint">${tr('lab_hint')}</span>
        </div>
        <div class="cad-canvas-wrap">
          <canvas id="lab-canvas"></canvas>
        </div>
        <div class="cad-status-bar" id="lab-status-bar"></div>
      </div>

      <div class="cad-sidebar cad-right ${lab.rightCollapsed ? 'collapsed' : ''}">
        <div class="cad-pane-bar">
          <button id="lab-toggle-right" class="small-btn">${lab.rightCollapsed ? '«' : '»'}</button>
          ${lab.rightCollapsed ? '' : `<span>${tr('lab_inspector')}</span>`}
        </div>
        ${
          lab.rightCollapsed
            ? ''
            : `<div class="cad-pane-body">${renderInspectorBody()}</div>`
        }
      </div>
    </div>
  `;

  let lastMetrics: CanvasViewportMetrics | null = null;
  let hoverDimId: string | null = null;
  let hoverDimTooltip: string | null = null;
  let activeDimId: string | null = null;
  let lockedTransform: LockedViewportTransform | null = null;

  const getMaterialMap = (): Map<string, Material> => {
    const map = new Map<string, Material>();
    for (const m of ctx.materials) map.set(m.id, m);
    return map;
  };

  const readSelectedField = (sel: SelectionTarget, field: string): number => {
    if (sel.kind === 'layer') {
      const layer = design.layers[sel.index];
      if (!layer) return 0;
      if (field === 'start') return layer.start;
      if (field === 'tail.length') return layer.tail.length;
      if (field === 'tail.shape') return layer.tail.shape;
      if (field === 'body.length') return layer.body.length;
      if (field === 'body.diameter') return layer.body.diameter;
      if (layer.kind === 'solid') {
        if (field === 'head.length') return layer.head.length;
        if (field === 'head.shape') return layer.head.shape;
      } else {
        if (field === 'linerDepth') return layer.linerDepth;
        if (field === 'linerThickness') return layer.linerThickness;
        if (field === 'linerShape') return layer.linerShape;
      }
      return 0;
    } else {
      const st = design.propulsion[sel.index];
      if (!st) return 0;
      if (field === 'length') return st.length;
      if (field === 'diameter') return st.diameter;
      if (field === 'burnTime') return st.burnTime ?? 1.0;
      if (field === 'seatingDepth') return design.seatingDepth;
      return 0;
    }
  };

  const writeSelectedField = (sel: SelectionTarget, field: string, value: number): void => {
    if (sel.kind === 'layer') {
      const layer = design.layers[sel.index];
      if (!layer) return;
      if (field === 'start') layer.start = toSignedIntMm(value);
      else if (field === 'tail.length') layer.tail.length = toIntMm(value, 0);
      else if (field === 'tail.shape') layer.tail.shape = Number(clamp(value, 0.6, 1.0).toFixed(2));
      else if (field === 'body.length')
        layer.body.length = toIntMm(value, layer.kind === 'shaped_charge' ? 1 : 0);
      else if (field === 'body.diameter')
        layer.body.diameter = toIntMm(value, layer.kind === 'shaped_charge' ? 4 : 1);
      else if (layer.kind === 'solid') {
        if (field === 'head.length') layer.head.length = toIntMm(value, 0);
        else if (field === 'head.shape') layer.head.shape = Number(clamp(value, 0, 1).toFixed(2));
      } else {
        if (field === 'linerDepth') layer.linerDepth = toIntMm(value, 1);
        else if (field === 'linerThickness') layer.linerThickness = toIntMm(value, 1);
        else if (field === 'linerShape')
          layer.linerShape = Number(clamp(value, 0.4, 2.5).toFixed(2));
      }
      if (layer.kind === 'shaped_charge') enforceShapedChargeConstraints(layer);
    } else {
      const st = design.propulsion[sel.index];
      if (!st) return;
      if (field === 'length') st.length = toIntMm(value, 1);
      else if (field === 'diameter') st.diameter = toIntMm(value, 1);
      else if (field === 'burnTime') st.burnTime = Number(Math.max(0, value).toFixed(2));
      else if (field === 'seatingDepth') design.seatingDepth = toIntMm(value, 0);
    }
  };

  const syncInspectorInputsInPlace = (sel: SelectionTarget): void => {
    if (sel.kind === 'layer') {
      const layer = design.layers[sel.index];
      const form = container.querySelector<HTMLElement>('#lab-single-form');
      if (!layer || !form) return;
      const setVal = (f: string, v: number | string) => {
        form.querySelectorAll<HTMLInputElement>(`input[data-sfield="${f}"]`).forEach((el) => {
          el.value = String(v);
        });
      };
      setVal('start', layer.start);
      setVal('tail.length', layer.tail.length);
      setVal('tail.shape', layer.tail.shape);
      setVal('body.length', layer.body.length);
      setVal('body.diameter', layer.body.diameter);
      if (layer.kind === 'solid') {
        setVal('head.length', layer.head.length);
        setVal('head.shape', layer.head.shape);
      } else {
        setVal('linerDepth', layer.linerDepth);
        setVal('linerThickness', layer.linerThickness);
        setVal('linerShape', layer.linerShape);
        const depthEl = form.querySelector<HTMLInputElement>('input[data-sfield="linerDepth"]');
        if (depthEl) depthEl.max = String(layer.body.length);
        const maxThick = Math.max(1, Math.min(20, Math.floor(layer.body.diameter / 4)));
        const thickEl = form.querySelector<HTMLInputElement>('input[data-sfield="linerThickness"]');
        if (thickEl) thickEl.max = String(maxThick);
      }
    } else {
      const st = design.propulsion[sel.index];
      const form = container.querySelector<HTMLElement>('#lab-single-stage-form');
      if (!st || !form) return;
      const setVal = (f: string, v: number | string) => {
        form.querySelectorAll<HTMLInputElement>(`input[data-psfield="${f}"]`).forEach((el) => {
          el.value = String(v);
        });
      };
      setVal('length', st.length);
      setVal('diameter', st.diameter);
      if (sel.index === 0) setVal('seatingDepth', design.seatingDepth);
      if (st.type === 'rocket') setVal('burnTime', st.burnTime ?? 1.0);
    }
  };

  const openInlineMaterialDropdown = (dim: BlueprintDimension, sel: SelectionTarget): void => {
    const wrap = container.querySelector<HTMLElement>('.cad-canvas-wrap');
    if (!wrap) return;
    wrap.querySelector('#lab-inline-mat-menu')?.remove();

    let currentMat = 'Steel_RHA';
    if (sel.kind === 'layer') {
      const l = design.layers[sel.index];
      if (!l) return;
      if (l.kind === 'solid') currentMat = l.material;
      else currentMat = dim.field === 'linerMaterial' ? l.linerMaterial : l.chargeMaterial;
    } else {
      const st = design.propulsion[sel.index];
      if (!st) return;
      currentMat = st.material;
    }

    const menu = document.createElement('div');
    menu.id = 'lab-inline-mat-menu';
    menu.className = 'inline-mat-menu';

    const maxLeft = Math.max(4, wrap.clientWidth - 175);
    const maxTop = Math.max(4, wrap.clientHeight - 190);
    menu.style.left = `${Math.min(maxLeft, Math.max(4, Math.round(dim.hitRect.x)))}px`;
    menu.style.top = `${Math.min(maxTop, Math.max(4, Math.round(dim.hitRect.y + dim.hitRect.h + 2)))}px`;

    for (const m of ctx.materials) {
      const item = document.createElement('div');
      item.className = `inline-mat-item${m.id === currentMat ? ' active' : ''}`;
      item.innerHTML = `<span class="inline-mat-swatch" style="background:${escapeHtml(m.color)}"></span><span>${escapeHtml(m.name)}</span>`;
      item.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        ctx.history.pushSnapshot(design);
        if (sel.kind === 'layer') {
          const l = design.layers[sel.index];
          if (l) {
            if (l.kind === 'solid') l.material = m.id;
            else if (dim.field === 'linerMaterial') l.linerMaterial = m.id;
            else l.chargeMaterial = m.id;
          }
        } else {
          const st = design.propulsion[sel.index];
          if (st) st.material = m.id;
        }
        close();
        ctx.onRequestFullRender();
      });
      menu.appendChild(item);
    }

    const onOutside = (ev: PointerEvent) => {
      if (!menu.contains(ev.target as Node)) close();
    };
    const onEsc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') close();
    };
    const close = () => {
      menu.remove();
      window.removeEventListener('pointerdown', onOutside, true);
      window.removeEventListener('keydown', onEsc, true);
    };

    wrap.appendChild(menu);
    // Defer outside listener so current click doesn't close immediately
    requestAnimationFrame(() => {
      window.addEventListener('pointerdown', onOutside, true);
      window.addEventListener('keydown', onEsc, true);
    });
  };

  const refreshCanvasAndStatus = (): void => {
    const geom = computeGeometry(design);
    const canvas = container.querySelector<HTMLCanvasElement>('#lab-canvas');
    if (canvas) {
      lastMetrics = renderAmmoCanvas(canvas, design, geom, getMaterialMap(), {
        zoom: ctx.zoom,
        panX: lab.panX,
        panY: lab.panY,
        lockedTransform,
        showGrid: ctx.showGrid,
        showDimensions: ctx.showDimensions,
        showBlueprintDimensions: lab.showBlueprintDims,
        hoverDimId,
        activeDimId,
        traitLabels: buildTraitLabels(),
        datumLabel: tr('canvas_datum'),
        tipLabel: tr('canvas_tip'),
        breechLabel: tr('canvas_breech'),
        selection: lab.selection.items,
        hover: lab.hover,
        showHitboxDebug: lab.showHitboxDebug,
        hitboxInflatePx: lab.hitboxInflatePx,
        pickBuffer: ctx.pickBuffer,
      });
    }

    // Update Overview summary/diagnostics if visible (0 selected)
    const sumBox = container.querySelector<HTMLElement>('#lab-summary-box');
    if (sumBox) {
      sumBox.innerHTML = `
        <div class="insp-row"><span>${tr('sum_total_l')}</span><strong>${geom.summary.totalLength} mm</strong></div>
        <div class="insp-row"><span>${tr('sum_warhead_l')}</span><strong>${geom.summary.warheadLength} mm</strong></div>
        <div class="insp-row"><span>${tr('sum_prop_l')}</span><strong>${geom.summary.propulsionLength} mm</strong></div>
        <div class="insp-row"><span>${tr('sum_wh_d')}</span><strong>${geom.summary.warheadMaxDiameter} mm</strong></div>
        <div class="insp-row"><span>${tr('sum_case_d')}</span><strong>${geom.summary.propulsionMaxDiameter} mm</strong></div>
      `;
    }

    const diagBox = container.querySelector<HTMLElement>('#lab-diag-box');
    if (diagBox) {
      if (geom.diagnostics.length === 0) {
        diagBox.innerHTML = `<div class="diag-ok">${tr('diag_ok')}</div>`;
      } else {
        diagBox.innerHTML = `<ul class="diag-list">${geom.diagnostics
          .map(
            (d) =>
              `<li class="${d.severity === 'error' ? 'diag-error' : 'diag-warning'}">${escapeHtml(tr(d.code as I18nKey, d.params))}</li>`,
          )
          .join('')}</ul>`;
      }
    }

    // Update Bottom Status Bar
    const statusBar = container.querySelector<HTMLElement>('#lab-status-bar');
    if (statusBar) {
      const coordStr = lab.cursorWorld
        ? `z: ${Math.round(lab.cursorWorld.z)} mm, r: ${Math.round(Math.abs(lab.cursorWorld.r))} mm`
        : 'z: —, r: —';
      const hoverStr = hoverDimTooltip
        ? hoverDimTooltip
        : lab.hover
          ? targetLabel(design, lab.hover, tr)
          : tr('lab_status_none');
      const errCount = geom.diagnostics.filter((d) => d.severity === 'error').length;
      const warnCount = geom.diagnostics.filter((d) => d.severity === 'warning').length;
      const diagBadge =
        errCount > 0
          ? `<span class="diag-error">${errCount} Err</span>`
          : warnCount > 0
            ? `<span class="diag-warning">${warnCount} Warn</span>`
            : `<span class="diag-ok">OK</span>`;
      statusBar.innerHTML = `
        <span class="status-cell mono">${coordStr}</span>
        <span class="status-cell hover-cell">${tr('lab_status_hover')}: <strong>${escapeHtml(hoverStr)}</strong></span>
        <span class="status-cell">${tr('lab_status_sel')}: <strong>${lab.selection.items.length}</strong></span>
        <span class="status-cell">${diagBadge}</span>
      `;
    }
  };

  // --- Bind Collapse Toggles ---
  container.querySelector('#lab-toggle-left')?.addEventListener('click', () => {
    lab.leftCollapsed = !lab.leftCollapsed;
    ctx.onRequestFullRender();
  });
  container.querySelector('#lab-toggle-right')?.addEventListener('click', () => {
    lab.rightCollapsed = !lab.rightCollapsed;
    ctx.onRequestFullRender();
  });

  // --- Bind Viewport Toolbar ---
  container.querySelector('#lab-undo')?.addEventListener('click', () => ctx.onUndo());
  container.querySelector('#lab-redo')?.addEventListener('click', () => ctx.onRedo());
  container.querySelector('#lab-zoom-in')?.addEventListener('click', () => {
    ctx.zoom = Math.min(6, ctx.zoom * 1.25);
    ctx.onZoomChange(ctx.zoom);
    refreshCanvasAndStatus();
  });
  container.querySelector('#lab-zoom-out')?.addEventListener('click', () => {
    ctx.zoom = Math.max(0.25, ctx.zoom / 1.25);
    ctx.onZoomChange(ctx.zoom);
    refreshCanvasAndStatus();
  });
  container.querySelector('#lab-zoom-fit')?.addEventListener('click', () => {
    ctx.zoom = 1;
    ctx.onZoomChange(1);
    lab.panX = 0;
    lab.panY = 0;
    refreshCanvasAndStatus();
  });
  container.querySelector<HTMLInputElement>('#lab-chk-grid')?.addEventListener('change', (e) => {
    ctx.showGrid = (e.target as HTMLInputElement).checked;
    ctx.onGridChange(ctx.showGrid);
    refreshCanvasAndStatus();
  });
  container.querySelector<HTMLInputElement>('#lab-chk-dims')?.addEventListener('change', (e) => {
    ctx.showDimensions = (e.target as HTMLInputElement).checked;
    ctx.onDimsChange(ctx.showDimensions);
    refreshCanvasAndStatus();
  });
  container.querySelector<HTMLInputElement>('#lab-chk-bp')?.addEventListener('change', (e) => {
    lab.showBlueprintDims = (e.target as HTMLInputElement).checked;
    refreshCanvasAndStatus();
  });
  container.querySelector<HTMLInputElement>('#lab-chk-hitbox')?.addEventListener('change', (e) => {
    lab.showHitboxDebug = (e.target as HTMLInputElement).checked;
    refreshCanvasAndStatus();
  });
  container.querySelector<HTMLSelectElement>('#lab-sel-inflate')?.addEventListener('change', (e) => {
    lab.hitboxInflatePx = Number((e.target as HTMLSelectElement).value) || 0;
    refreshCanvasAndStatus();
  });

  // --- Bind Canvas Mouse Interaction (Dim Controls / Pick / Hover / Zoom / Pan) ---
  const canvasEl = container.querySelector<HTMLCanvasElement>('#lab-canvas');
  if (canvasEl) {
    let isPanning = false;
    let panStartX = 0;
    let panStartY = 0;
    let panOrigX = 0;
    let panOrigY = 0;

    let dragState: {
      dim: BlueprintDimension;
      sel: SelectionTarget;
      startClientX: number;
      startValue: number;
      rollback: AmmoDesign;
      pointerId: number;
    } | null = null;

    const finishDrag = (cancelled: boolean) => {
      if (!dragState) return;
      const { pointerId, rollback } = dragState;
      if (cancelled) {
        // Revert design in-place
        Object.assign(design, rollback);
        ctx.history.undo(design); // discard pushed snapshot cleanly
      }
      if (canvasEl.hasPointerCapture(pointerId)) {
        canvasEl.releasePointerCapture(pointerId);
      }
      dragState = null;
      activeDimId = null;
      lockedTransform = null;
      canvasEl.style.cursor = 'crosshair';
      if (cancelled) {
        ctx.onRequestFullRender();
      } else {
        // Update Undo/Redo button enabled state without tearing down layout
        const undoBtn = container.querySelector<HTMLButtonElement>('#lab-undo');
        const redoBtn = container.querySelector<HTMLButtonElement>('#lab-redo');
        if (undoBtn) undoBtn.disabled = !ctx.history.canUndo();
        if (redoBtn) redoBtn.disabled = !ctx.history.canRedo();
        refreshCanvasAndStatus();
      }
    };

    const onEscKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && dragState) {
        ev.preventDefault();
        finishDrag(true);
      }
    };
    canvasEl.tabIndex = 0;
    canvasEl.addEventListener('keydown', onEscKey);

    canvasEl.addEventListener('contextmenu', (e) => e.preventDefault());

    canvasEl.addEventListener('pointerdown', (e) => {
      // Dismiss any open inline material menu
      container.querySelector('#lab-inline-mat-menu')?.remove();

      if (e.button === 1 || e.button === 2) {
        isPanning = true;
        panStartX = e.clientX;
        panStartY = e.clientY;
        panOrigX = lab.panX;
        panOrigY = lab.panY;
        canvasEl.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
      if (e.button === 0) {
        const rect = canvasEl.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;

        // 1. Priority: Blueprint Dimension controls (when single-selected)
        if (lab.selection.items.length === 1 && lastMetrics && lastMetrics.dimensions.length > 0) {
          const hitDim = hitTestDimension(lastMetrics.dimensions, x, y);
          if (hitDim) {
            const sel = lab.selection.items[0];
            if (hitDim.controlMode === 'material') {
              e.preventDefault();
              e.stopPropagation();
              openInlineMaterialDropdown(hitDim, sel);
              return;
            }
            // Start decoupled scrub / move drag
            const rollback = structuredClone(design);
            ctx.history.pushSnapshot(design);
            lockedTransform = {
              scale: lastMetrics.scale,
              startX: lastMetrics.startX,
              centerY: lastMetrics.centerY,
              zMax: lastMetrics.zMax,
            };
            activeDimId = hitDim.id;
            hoverDimId = hitDim.id;
            hoverDimTooltip = hitDim.tooltip;
            dragState = {
              dim: hitDim,
              sel,
              startClientX: e.clientX,
              startValue: readSelectedField(sel, hitDim.field),
              rollback,
              pointerId: e.pointerId,
            };
            canvasEl.setPointerCapture(e.pointerId);
            canvasEl.style.cursor = 'none';
            canvasEl.focus();
            refreshCanvasAndStatus();
            e.preventDefault();
            return;
          }
        }

        // 2. Fallback: Pick-Buffer object selection
        const hit = ctx.pickBuffer.pick(x, y);
        const multi = e.ctrlKey || e.metaKey || e.shiftKey;
        if (hit) {
          lab.selection = multi
            ? toggleMultiSelect(lab.selection, hit)
            : selectSingle(hit);
        } else if (!multi) {
          lab.selection = emptySelection();
        }
        ctx.onRequestFullRender();
      }
    });

    canvasEl.addEventListener('pointermove', (e) => {
      const rect = canvasEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      if (dragState && lockedTransform) {
        const dx = e.clientX - dragState.startClientX;
        const mode = dragState.dim.controlMode;
        let nextVal = dragState.startValue;

        if (mode === 'move-z') {
          // Spatial follow: Tip (+z) is LEFT, so dragging left (-dx) increases Start (+z)
          const rawDelta = -(dx / Math.max(0.1, lockedTransform.scale));
          const step = e.shiftKey ? 5 : 1;
          nextVal = dragState.startValue + Math.round(rawDelta / step) * step;
        } else if (mode === 'scrub-int') {
          // Scheme A decoupled scrub: Right = +, Left = - (min 1 mm granularity)
          const pxPerMm = e.shiftKey ? 0.5 : 2;
          const deltaMm = Math.round(dx / pxPerMm);
          nextVal = dragState.startValue + deltaMm;
        } else if (mode === 'scrub-float') {
          // Scheme A decoupled float scrub: Right = +, Left = -
          const perPx = e.shiftKey ? 0.001 : 0.005;
          nextVal = dragState.startValue + dx * perPx;
        }

        writeSelectedField(dragState.sel, dragState.dim.field, nextVal);
        syncInspectorInputsInPlace(dragState.sel);
        refreshCanvasAndStatus();
        return;
      }

      if (isPanning) {
        lab.panX = panOrigX + (e.clientX - panStartX);
        lab.panY = panOrigY + (e.clientY - panStartY);
        refreshCanvasAndStatus();
        return;
      }

      if (lastMetrics) {
        lab.cursorWorld = lastMetrics.screenToWorld(x, y);
      }

      // 1. Check Dimension hover first
      const hitDim =
        lab.selection.items.length === 1 && lastMetrics
          ? hitTestDimension(lastMetrics.dimensions, x, y)
          : null;

      if (hitDim) {
        const dimChanged = hoverDimId !== hitDim.id || lab.hover !== null;
        hoverDimId = hitDim.id;
        hoverDimTooltip = hitDim.tooltip;
        lab.hover = null;
        canvasEl.style.cursor = hitDim.controlMode === 'material' ? 'pointer' : 'ew-resize';
        if (dimChanged) refreshCanvasAndStatus();
        return;
      }

      // 2. Fallback to Pick-Buffer hover
      const nextHover = ctx.pickBuffer.pick(x, y);
      const changed =
        hoverDimId !== null ||
        nextHover?.kind !== lab.hover?.kind ||
        nextHover?.index !== lab.hover?.index;
      hoverDimId = null;
      hoverDimTooltip = null;
      lab.hover = nextHover;
      canvasEl.style.cursor = nextHover ? 'pointer' : 'crosshair';

      if (changed) {
        refreshCanvasAndStatus();
      } else {
        const cell = container.querySelector<HTMLElement>('#lab-status-bar .mono');
        if (cell && lab.cursorWorld) {
          cell.textContent = `z: ${Math.round(lab.cursorWorld.z)} mm, r: ${Math.round(Math.abs(lab.cursorWorld.r))} mm`;
        }
      }
    });

    canvasEl.addEventListener('pointerup', (e) => {
      if (dragState) {
        finishDrag(false);
        return;
      }
      if (isPanning) {
        isPanning = false;
        if (canvasEl.hasPointerCapture(e.pointerId)) {
          canvasEl.releasePointerCapture(e.pointerId);
        }
      }
    });

    canvasEl.addEventListener('pointerleave', () => {
      if (dragState || isPanning) return;
      if (lab.hover || hoverDimId || lab.cursorWorld) {
        lab.hover = null;
        hoverDimId = null;
        hoverDimTooltip = null;
        lab.cursorWorld = null;
        refreshCanvasAndStatus();
      }
    });

    canvasEl.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        ctx.zoom = Math.max(0.25, Math.min(6, ctx.zoom * factor));
        ctx.onZoomChange(ctx.zoom);
        refreshCanvasAndStatus();
      },
      { passive: false },
    );
  }

  // --- Bind Outliner ---
  container.querySelector('#lab-add-solid')?.addEventListener('click', () => {
    if (design.layers.length >= MAX_WARHEAD_LAYERS) return;
    ctx.history.pushSnapshot(design);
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
    lab.selection = selectSingle({ kind: 'layer', index: design.layers.length - 1 });
    ctx.onRequestFullRender();
  });

  container.querySelector('#lab-add-heat')?.addEventListener('click', () => {
    if (design.layers.length >= MAX_WARHEAD_LAYERS) return;
    ctx.history.pushSnapshot(design);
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
    lab.selection = selectSingle({ kind: 'layer', index: design.layers.length - 1 });
    ctx.onRequestFullRender();
  });

  container.querySelector('#lab-add-rocket')?.addEventListener('click', () => {
    ctx.history.pushSnapshot(design);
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
    lab.selection = selectSingle({ kind: 'stage', index: insertIdx });
    ctx.onRequestFullRender();
  });

  container.querySelector('#lab-add-prop')?.addEventListener('click', () => {
    ctx.history.pushSnapshot(design);
    const refD = computeGeometry(design).summary.warheadRefDiameter || 75;
    design.propulsion.push({
      type: 'propellant',
      diameter: Math.max(20, refD),
      length: 160,
      material: 'Double_Base_Propellant',
    });
    lab.selection = selectSingle({ kind: 'stage', index: design.propulsion.length - 1 });
    ctx.onRequestFullRender();
  });

  container.querySelectorAll<HTMLElement>('.outliner-item').forEach((row) => {
    row.addEventListener('click', (e) => {
      const targetEl = e.target as HTMLElement;
      const kind = row.dataset.okind as 'layer' | 'stage';
      const idx = Number(row.dataset.oidx);

      // Handle eye checkbox
      if (targetEl.matches('input[data-oeye]')) {
        const l = design.layers[idx];
        if (l) l.enabled = (targetEl as HTMLInputElement).checked;
        ctx.onRequestFullRender();
        return;
      }

      // Handle reorder/delete buttons
      const actBtn = targetEl.closest<HTMLButtonElement>('button[data-oact], button[data-osact]');
      if (actBtn) {
        e.stopPropagation();
        if (kind === 'layer') {
          const act = actBtn.dataset.oact;
          if (act === 'up' && idx > 0) {
            [design.layers[idx - 1], design.layers[idx]] = [
              design.layers[idx],
              design.layers[idx - 1],
            ];
            lab.selection = selectSingle({ kind: 'layer', index: idx - 1 });
          } else if (act === 'down' && idx < design.layers.length - 1) {
            [design.layers[idx], design.layers[idx + 1]] = [
              design.layers[idx + 1],
              design.layers[idx],
            ];
            lab.selection = selectSingle({ kind: 'layer', index: idx + 1 });
          } else if (act === 'del') {
            design.layers.splice(idx, 1);
            lab.selection = pruneSelection(
              lab.selection,
              design.layers.length,
              design.propulsion.length,
            );
          }
        } else {
          const act = actBtn.dataset.osact;
          if (act === 'up' && idx > 0) {
            [design.propulsion[idx - 1], design.propulsion[idx]] = [
              design.propulsion[idx],
              design.propulsion[idx - 1],
            ];
            lab.selection = selectSingle({ kind: 'stage', index: idx - 1 });
          } else if (act === 'down' && idx < design.propulsion.length - 1) {
            [design.propulsion[idx], design.propulsion[idx + 1]] = [
              design.propulsion[idx + 1],
              design.propulsion[idx],
            ];
            lab.selection = selectSingle({ kind: 'stage', index: idx + 1 });
          } else if (act === 'del') {
            design.propulsion.splice(idx, 1);
            lab.selection = pruneSelection(
              lab.selection,
              design.layers.length,
              design.propulsion.length,
            );
          }
        }
        ctx.onRequestFullRender();
        return;
      }

      const selTarget: SelectionTarget = { kind, index: idx };
      const multi = e.ctrlKey || e.metaKey || e.shiftKey;
      lab.selection = multi
        ? toggleMultiSelect(lab.selection, selTarget)
        : selectSingle(selTarget);
      ctx.onRequestFullRender();
    });
  });

  // --- Bind Inspector Events ---
  container.querySelector('#lab-btn-clear')?.addEventListener('click', () => {
    lab.selection = emptySelection();
    ctx.onRequestFullRender();
  });

  // Overview inspector (0 selected)
  container.querySelector<HTMLInputElement>('#lab-inp-name')?.addEventListener('input', (e) => {
    ctx.onDesignNameChange((e.target as HTMLInputElement).value);
    refreshCanvasAndStatus();
  });
  container.querySelector<HTMLInputElement>('#lab-inp-seating')?.addEventListener('input', (e) => {
    design.seatingDepth = toIntMm(Number((e.target as HTMLInputElement).value), 0);
    refreshCanvasAndStatus();
  });
  container.querySelector<HTMLSelectElement>('#lab-sel-fuze')?.addEventListener('change', (e) => {
    design.traits.fuze = (e.target as HTMLSelectElement).value as FuzeType;
    refreshCanvasAndStatus();
  });
  container.querySelectorAll<HTMLInputElement>('input[data-lab-trait]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const k = cb.dataset.labTrait as keyof AmmoDesign['traits'];
      if (k !== 'fuze') {
        design.traits[k] = cb.checked;
        refreshCanvasAndStatus();
      }
    });
  });

  // Single-layer inspector
  const singleForm = container.querySelector<HTMLElement>('#lab-single-form');
  if (singleForm && lab.selection.items.length === 1 && lab.selection.items[0].kind === 'layer') {
    const layerIdx = lab.selection.items[0].index;
    const onSingleEdit = (e: Event) => {
      const target = e.target as HTMLInputElement | HTMLSelectElement;
      const field = target.dataset.sfield;
      const layer = design.layers[layerIdx];
      if (!layer || !field) return;

      if (field === 'enabled') {
        layer.enabled = (target as HTMLInputElement).checked;
      } else if (field === 'discarding') {
        layer.discarding = (target as HTMLInputElement).checked;
      } else if (field === 'name') {
        layer.name = target.value;
        const nameSpan = container.querySelector<HTMLElement>(
          `.outliner-item[data-okind="layer"][data-oidx="${layerIdx}"] .outliner-name`,
        );
        if (nameSpan) nameSpan.textContent = `L${layerIdx + 1} ${layer.name}`;
      } else if (field === 'start') {
        layer.start = toSignedIntMm(Number(target.value));
      } else if (layer.kind === 'solid') {
        if (field === 'material') {
          layer.material = target.value;
        } else {
          const [seg, prop] = field.split('.') as ['tail' | 'body' | 'head', string];
          const val = Number(target.value);
          (layer[seg] as unknown as Record<string, number>)[prop] =
            prop === 'shape' ? val : toIntMm(val, 0);
        }
      } else {
        if (field === 'chargeMaterial') layer.chargeMaterial = target.value;
        else if (field === 'linerMaterial') layer.linerMaterial = target.value;
        else if (field === 'tail.length') layer.tail.length = toIntMm(Number(target.value), 0);
        else if (field === 'tail.shape') layer.tail.shape = Number(target.value);
        else if (field === 'body.length') layer.body.length = toIntMm(Number(target.value), 1);
        else if (field === 'body.diameter') layer.body.diameter = toIntMm(Number(target.value), 4);
        else if (field === 'linerDepth') layer.linerDepth = toIntMm(Number(target.value), 1);
        else if (field === 'linerThickness')
          layer.linerThickness = toIntMm(Number(target.value), 1);
        else if (field === 'linerShape') layer.linerShape = Number(target.value);

        enforceShapedChargeConstraints(layer);

        const depthEl = singleForm.querySelector<HTMLInputElement>('input[data-sfield="linerDepth"]');
        if (depthEl) {
          depthEl.max = String(layer.body.length);
          if (depthEl !== target || Number(depthEl.value) !== layer.linerDepth) {
            depthEl.value = String(layer.linerDepth);
          }
        }
        const maxThick = Math.max(1, Math.min(20, Math.floor(layer.body.diameter / 4)));
        const thickEl = singleForm.querySelector<HTMLInputElement>(
          'input[data-sfield="linerThickness"]',
        );
        if (thickEl) {
          thickEl.max = String(maxThick);
          if (thickEl !== target || Number(thickEl.value) !== layer.linerThickness) {
            thickEl.value = String(layer.linerThickness);
          }
        }
      }

      // Sync paired range/number inputs for shape fields
      if (field.endsWith('.shape') || field === 'linerShape') {
        singleForm
          .querySelectorAll<HTMLInputElement>(`input[data-sfield="${field}"]`)
          .forEach((inp) => {
            if (inp !== target) inp.value = target.value;
          });
      }

      refreshCanvasAndStatus();
    };
    singleForm.addEventListener('input', onSingleEdit);
    singleForm.addEventListener('change', onSingleEdit);
  }

  // Single-stage inspector
  const singleStageForm = container.querySelector<HTMLElement>('#lab-single-stage-form');
  if (
    singleStageForm &&
    lab.selection.items.length === 1 &&
    lab.selection.items[0].kind === 'stage'
  ) {
    const stIdx = lab.selection.items[0].index;
    singleStageForm.addEventListener('input', (e) => {
      const target = e.target as HTMLInputElement;
      const field = target.dataset.psfield;
      const st = design.propulsion[stIdx];
      if (!st || !field) return;
      if (field === 'diameter') st.diameter = toIntMm(Number(target.value), 1);
      else if (field === 'length') st.length = toIntMm(Number(target.value), 1);
      else if (field === 'burnTime') st.burnTime = Number(target.value);
      else if (field === 'seatingDepth') design.seatingDepth = toIntMm(Number(target.value), 0);
      refreshCanvasAndStatus();
    });
    singleStageForm.addEventListener('change', (e) => {
      const target = e.target as HTMLSelectElement;
      const field = target.dataset.psfield;
      const st = design.propulsion[stIdx];
      if (!st || !field) return;
      if (field === 'type') {
        st.type = target.value as PropulsionType;
        if (st.type === 'rocket' && st.burnTime === undefined) st.burnTime = 1.0;
        ctx.onRequestFullRender();
      } else if (field === 'material') {
        st.material = target.value;
        refreshCanvasAndStatus();
      }
    });
  }

  // Multi-select layer batch inspector
  const batchLayer = container.querySelector<HTMLElement>('#lab-batch-layer');
  if (batchLayer && lab.selection.items.length >= 2 && lab.selection.items[0].kind === 'layer') {
    const indices = lab.selection.items.map((it) => it.index);

    batchLayer.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
      if (!btn) return;

      // Handle batch clicks with undo snapshot
      if (btn.dataset.blact || btn.dataset.blstart || btn.dataset.bldiam || btn.id) {
        ctx.history.pushSnapshot(design);
      }
      if (btn.dataset.blact === 'en_on') {
        batchSetLayerEnabled(design, indices, true);
        ctx.onRequestFullRender();
      } else if (btn.dataset.blact === 'en_off') {
        batchSetLayerEnabled(design, indices, false);
        ctx.onRequestFullRender();
      } else if (btn.dataset.blact === 'disc_on') {
        batchSetLayerDiscarding(design, indices, true);
        refreshCanvasAndStatus();
      } else if (btn.dataset.blact === 'disc_off') {
        batchSetLayerDiscarding(design, indices, false);
        refreshCanvasAndStatus();
      } else if (btn.dataset.blstart) {
        batchDeltaLayerStart(design, indices, Number(btn.dataset.blstart));
        refreshCanvasAndStatus();
      } else if (btn.id === 'lab-delta-start-apply') {
        const inp = batchLayer.querySelector<HTMLInputElement>('#lab-delta-start-val');
        if (inp) batchDeltaLayerStart(design, indices, Number(inp.value));
        refreshCanvasAndStatus();
      } else if (btn.dataset.bldiam) {
        batchDeltaLayerDiameter(design, indices, Number(btn.dataset.bldiam));
        refreshCanvasAndStatus();
      } else if (btn.id === 'lab-delta-diam-apply') {
        const inp = batchLayer.querySelector<HTMLInputElement>('#lab-delta-diam-val');
        if (inp) batchDeltaLayerDiameter(design, indices, Number(inp.value));
        refreshCanvasAndStatus();
      } else if (btn.id === 'lab-batch-mat-apply') {
        const sel = batchLayer.querySelector<HTMLSelectElement>('#lab-batch-mat-sel');
        if (sel) batchSetSolidLayerMaterial(design, indices, sel.value);
        refreshCanvasAndStatus();
      }
    });
  }

  // Multi-select stage batch inspector
  const batchStage = container.querySelector<HTMLElement>('#lab-batch-stage');
  if (batchStage && lab.selection.items.length >= 2 && lab.selection.items[0].kind === 'stage') {
    const indices = lab.selection.items.map((it) => it.index);

    batchStage.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
      if (!btn) return;
      ctx.history.pushSnapshot(design);
      if (btn.id === 'lab-batch-smat-apply') {
        const sel = batchStage.querySelector<HTMLSelectElement>('#lab-batch-smat-sel');
        if (sel) batchSetStageMaterial(design, indices, sel.value);
        refreshCanvasAndStatus();
      } else if (btn.dataset.bsdiam) {
        batchDeltaStageDiameter(design, indices, Number(btn.dataset.bsdiam));
        ctx.onRequestFullRender();
      } else if (btn.dataset.bslen) {
        batchDeltaStageLength(design, indices, Number(btn.dataset.bslen));
        ctx.onRequestFullRender();
      }
    });
  }

  refreshCanvasAndStatus();
  return { refreshCanvasAndStatus };
}
