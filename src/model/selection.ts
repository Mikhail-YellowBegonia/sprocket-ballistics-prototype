import { enforceShapedChargeConstraints, toIntMm, toSignedIntMm } from './geometry';
import type { AmmoDesign } from './types';

export type SelectionKind = 'layer' | 'stage';

export interface SelectionTarget {
  kind: SelectionKind;
  index: number;
}

/**
 * Selection state without an "active" element distinction.
 * Invariant: all items share the same `kind` (no cross-domain multi-select).
 */
export interface SelectionState {
  items: SelectionTarget[];
}

export function emptySelection(): SelectionState {
  return { items: [] };
}

export function isSelected(state: SelectionState, target: SelectionTarget): boolean {
  return state.items.some((it) => it.kind === target.kind && it.index === target.index);
}

export function selectSingle(target: SelectionTarget | null): SelectionState {
  return target ? { items: [target] } : { items: [] };
}

/**
 * Toggles `target` in multi-select mode.
 * Cross-domain multi-select is forbidden: clicking an item of a different kind
 * replaces selection with a single selection of `target`.
 */
export function toggleMultiSelect(
  state: SelectionState,
  target: SelectionTarget,
): SelectionState {
  if (state.items.length === 0) {
    return { items: [target] };
  }
  if (state.items[0].kind !== target.kind) {
    return { items: [target] };
  }
  const exists = state.items.some((it) => it.index === target.index);
  if (exists) {
    return { items: state.items.filter((it) => it.index !== target.index) };
  }
  return {
    items: [...state.items, target].sort((a, b) => a.index - b.index),
  };
}

export function pruneSelection(
  state: SelectionState,
  layerCount: number,
  stageCount: number,
): SelectionState {
  const valid = state.items.filter((it) =>
    it.kind === 'layer'
      ? it.index >= 0 && it.index < layerCount
      : it.index >= 0 && it.index < stageCount,
  );
  return { items: valid };
}

// --- Whitelisted Batch Operations (Layer Multi-Select) ---

export function batchSetLayerEnabled(
  design: AmmoDesign,
  indices: number[],
  enabled: boolean,
): void {
  for (const i of indices) {
    const l = design.layers[i];
    if (l) l.enabled = enabled;
  }
}

export function batchSetLayerDiscarding(
  design: AmmoDesign,
  indices: number[],
  discarding: boolean,
): void {
  for (const i of indices) {
    const l = design.layers[i];
    if (l) l.discarding = discarding;
  }
}

export function batchDeltaLayerStart(
  design: AmmoDesign,
  indices: number[],
  deltaMm: number,
): void {
  const delta = toSignedIntMm(deltaMm);
  if (delta === 0) return;
  for (const i of indices) {
    const l = design.layers[i];
    if (!l) continue;
    l.start = toSignedIntMm(l.start + delta);
    if (l.kind === 'shaped_charge') enforceShapedChargeConstraints(l);
  }
}

/**
 * Experimental whitelisted batch delta on body diameter.
 * Enforces ShapedChargeLayer clamping automatically so invariants are never violated.
 */
export function batchDeltaLayerDiameter(
  design: AmmoDesign,
  indices: number[],
  deltaMm: number,
): void {
  const delta = toSignedIntMm(deltaMm);
  if (delta === 0) return;
  for (const i of indices) {
    const l = design.layers[i];
    if (!l) continue;
    if (l.kind === 'solid') {
      l.body.diameter = toIntMm(l.body.diameter + delta, 1);
    } else {
      l.body.diameter = toIntMm(l.body.diameter + delta, 4);
      enforceShapedChargeConstraints(l);
    }
  }
}

export function canBatchEditLayerMaterial(design: AmmoDesign, indices: number[]): boolean {
  if (indices.length < 2) return false;
  return indices.every((i) => design.layers[i]?.kind === 'solid');
}

export function batchSetSolidLayerMaterial(
  design: AmmoDesign,
  indices: number[],
  materialId: string,
): void {
  if (!canBatchEditLayerMaterial(design, indices)) return;
  for (const i of indices) {
    const l = design.layers[i];
    if (l && l.kind === 'solid') {
      l.material = materialId;
    }
  }
}

// --- Whitelisted Batch Operations (Stage Multi-Select) ---

export function batchSetStageMaterial(
  design: AmmoDesign,
  indices: number[],
  materialId: string,
): void {
  for (const i of indices) {
    const st = design.propulsion[i];
    if (st) st.material = materialId;
  }
}

export function batchDeltaStageDiameter(
  design: AmmoDesign,
  indices: number[],
  deltaMm: number,
): void {
  const delta = toSignedIntMm(deltaMm);
  if (delta === 0) return;
  for (const i of indices) {
    const st = design.propulsion[i];
    if (st) st.diameter = toIntMm(st.diameter + delta, 1);
  }
}

export function batchDeltaStageLength(
  design: AmmoDesign,
  indices: number[],
  deltaMm: number,
): void {
  const delta = toSignedIntMm(deltaMm);
  if (delta === 0) return;
  for (const i of indices) {
    const st = design.propulsion[i];
    if (st) st.length = toIntMm(st.length + delta, 1);
  }
}
