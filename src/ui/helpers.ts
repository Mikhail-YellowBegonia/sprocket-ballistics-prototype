import { t, type I18nKey, type Locale } from '../i18n';
import type { AmmoDesign, Material } from '../model/types';

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderMaterialOptions(materials: Material[], selectedId: string): string {
  return materials
    .map(
      (m) =>
        `<option value="${escapeHtml(m.id)}" ${m.id === selectedId ? 'selected' : ''}>${escapeHtml(m.name)}</option>`,
    )
    .join('');
}

export function buildTraitLabels(design: AmmoDesign, locale: Locale): string[] {
  const tr = (key: I18nKey) => t(locale, key);
  const tags: string[] = [];
  const trt = design.traits;
  if (design.layers.some((l) => l.enabled && l.discarding)) tags.push(tr('col_discard'));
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

export function formatMass(kg: number): string {
  if (kg <= 0) return '0 g';
  if (kg < 1) return `${Math.round(kg * 1000)} g`;
  return `${kg.toFixed(2)} kg`;
}
