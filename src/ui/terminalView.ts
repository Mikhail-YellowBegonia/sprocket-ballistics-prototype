import { t, type I18nKey, type Locale } from '../i18n';
import type { ComputedGeometry } from '../model/geometry';
import type { MassProperties } from '../model/mass';
import { VOID_MATERIAL_ID } from '../model/materials';
import {
  ARMOR_PRESETS,
  MAX_ARMOR_PLATES,
  type ArmorEffectKind,
} from '../model/sim/kePenetration';
import type { HeatConfig } from '../model/sim/shapedCharge';
import {
  penPhi,
  simulateTerminalEffects,
  type ExitFanSegment,
  type FuzeDetonationLocation,
  type StopSymbolKind,
  type TerminalEffectsConfig,
  type TerminalEffectsResult,
  type TerminalFuzeMode,
} from '../model/sim/terminalEffects';
import type { AmmoDesign, Material } from '../model/types';
import { drawRoundAt } from './canvas';
import { escapeHtml } from './helpers';
import { createRng, GLOBAL_VFX_SEED } from './noise';

export function createDefaultTerminalConfig(): TerminalEffectsConfig {
  return {
    sourceMode: 'kinetic',
    fuzeMode: 'base_delay',
    impactStandoffM: 0,
    impactVelocityMs: 850,
    plates: ARMOR_PRESETS[2].plates.map((p) => ({ ...p })),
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

function detLocLabel(locale: Locale, loc: FuzeDetonationLocation): string {
  const map: Record<FuzeDetonationLocation, I18nKey> = {
    none: 'term_det_none',
    front_air: 'term_det_front_air',
    front_contact: 'term_det_front_contact',
    behind_armor: 'term_det_behind',
    inside_spalled_rear: 'term_det_spalled',
    inside_vented_out: 'term_det_vented',
  };
  return t(locale, map[loc]);
}

/** Creates tiny repeatable CanvasPatterns for texture-coded Sankey granularity. */
function makeSankeyPattern(
  ctx: CanvasRenderingContext2D,
  kind: 'spall' | 'he',
): CanvasPattern | string {
  const tile = document.createElement('canvas');
  tile.width = 8;
  tile.height = 8;
  const tctx = tile.getContext('2d');
  if (!tctx) return kind === 'spall' ? '#1d5fa7' : '#e68a00';

  if (kind === 'spall') {
    tctx.fillStyle = 'rgba(29, 95, 167, 0.58)';
    tctx.fillRect(0, 0, 8, 8);
    tctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    tctx.lineWidth = 1;
    tctx.beginPath();
    tctx.moveTo(0, 8);
    tctx.lineTo(8, 0);
    tctx.stroke();
  } else {
    tctx.fillStyle = 'rgba(235, 140, 16, 0.68)';
    tctx.fillRect(0, 0, 8, 8);
    tctx.fillStyle = 'rgba(140, 30, 0, 0.55)';
    tctx.fillRect(1, 1, 2, 2);
    tctx.fillRect(5, 5, 2, 2);
  }
  return ctx.createPattern(tile, 'repeat') ?? '#1d5fa7';
}

/** Finds the primary penetrator layer index (highest rho*strength solid core, or shaped_charge layer). */
function findPrimaryLayerIndex(
  geom: ComputedGeometry,
  matMap: Map<string, Material>,
  sourceMode: 'kinetic' | 'heat_transposed',
): number {
  if (sourceMode === 'heat_transposed') {
    const sc = geom.warheadLayers.find((w) => w.kind === 'shaped_charge');
    if (sc) return sc.layerIndex;
  }
  let bestIdx = -1;
  let bestScore = -1;
  for (const wl of geom.warheadLayers) {
    if (wl.layer.discarding || wl.kind !== 'solid') continue;
    const mat = matMap.get(wl.layer.material);
    if (!mat || mat.isVoid || mat.tntEquivalent > 0) continue;
    const score = mat.density * Math.max(50, mat.strength);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = wl.layerIndex;
    }
  }
  return bestIdx;
}

function blastVerdictText(locale: Locale, res: TerminalEffectsResult): string {
  const p = Math.round(res.cabinOverpressureKPa);
  if (p >= 250) return t(locale, 'term_blast_catastrophic', { p });
  if (p >= 100) return t(locale, 'term_blast_lethal', { p });
  if (p >= 35) return t(locale, 'term_blast_severe', { p });
  if (p >= 10) return t(locale, 'term_blast_light', { p });
  if (res.frontReflectedKPa >= 10 && res.frontReflectedKPa < 9000) {
    return t(locale, 'term_front_blast', { p: Math.round(res.frontReflectedKPa) });
  }
  return t(locale, 'term_blast_none');
}

interface FanHitRegion {
  id: string;
  ox: number;
  oy: number;
  dir: 1 | -1;
  radPx: number;
  halfRad: number;
  fan: ExitFanSegment;
}

interface PlateHitRegion {
  layerIndex: number;
  x0: number;
  x1: number;
  padT: number;
  plateH: number;
}

interface TerminalHoverState {
  fanId: string | null;
  plateIndex: number | null;
  mx: number;
  my: number;
}

interface CutawayHitCache {
  fans: FanHitRegion[];
  plates: PlateHitRegion[];
}

/**
 * Draws all 3 HE tiers (Fine / Medium / Heavy) + Spall + Shatter + Main as distinct sectors:
 * - Radius = total destructive potential, Angle = dispersion cone angle
 * - When hovered: sector becomes translucent and reveals individual deterministic fragment trajectories!
 */
function drawDispersionFans(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  maxReachPx: number,
  fans: ExitFanSegment[],
  dir: 1 | -1,
  idPrefix: string,
  hoveredFanId: string | null,
  hitOut: FanHitRegion[],
): void {
  if (fans.length === 0) return;

  // Widest first so narrower/denser sectors & main core sit cleanly on top
  const sorted = [...fans].sort((a, b) => b.halfAngleDeg - a.halfAngleDeg);

  const styleMap: Record<
    ExitFanSegment['kind'],
    { fill: string; hoverFill: string; stroke: string; text: string; rays: number }
  > = {
    he_fine: {
      fill: 'rgba(240, 196, 25, 0.16)',
      hoverFill: 'rgba(240, 196, 25, 0.06)',
      stroke: '#b8860b',
      text: '#8a6500',
      rays: 22,
    },
    he_medium: {
      fill: 'rgba(230, 138, 0, 0.20)',
      hoverFill: 'rgba(230, 138, 0, 0.07)',
      stroke: '#cc5500',
      text: '#994400',
      rays: 18,
    },
    he_heavy: {
      fill: 'rgba(204, 68, 0, 0.26)',
      hoverFill: 'rgba(204, 68, 0, 0.08)',
      stroke: '#992200',
      text: '#801a00',
      rays: 12,
    },
    armor_spall: {
      fill: 'rgba(29, 95, 167, 0.22)',
      hoverFill: 'rgba(29, 95, 167, 0.07)',
      stroke: '#104080',
      text: '#104080',
      rays: 16,
    },
    shatter: {
      fill: 'rgba(0, 145, 145, 0.26)',
      hoverFill: 'rgba(0, 145, 145, 0.08)',
      stroke: '#006666',
      text: '#005555',
      rays: 7,
    },
    main: {
      fill: 'rgba(0, 140, 0, 0.85)',
      hoverFill: 'rgba(0, 160, 0, 0.95)',
      stroke: '#004d00',
      text: '#005500',
      rays: 0,
    },
  };

  for (let idx = 0; idx < sorted.length; idx++) {
    const fan = sorted[idx];
    const id = `${idPrefix}_${fan.kind}_${idx}`;
    const st = styleMap[fan.kind];
    const radPx = Math.max(26, fan.reachNorm * maxReachPx);
    const halfRad = (Math.min(80, fan.halfAngleDeg) * Math.PI) / 180;
    const isHovered = hoveredFanId === id;

    hitOut.push({ id, ox, oy, dir, radPx, halfRad: Math.max(0.12, halfRad), fan });

    if (fan.kind === 'main') {
      const endX = ox + dir * radPx;
      ctx.save();
      ctx.fillStyle = isHovered ? st.hoverFill : st.fill;
      ctx.strokeStyle = isHovered ? '#000000' : st.stroke;
      ctx.lineWidth = isHovered ? 1.8 : 1.2;
      ctx.beginPath();
      ctx.moveTo(ox, oy - 3.5);
      ctx.lineTo(endX - dir * 10, oy - 3.5);
      ctx.lineTo(endX - dir * 10, oy - 7);
      ctx.lineTo(endX, oy);
      ctx.lineTo(endX - dir * 10, oy + 7);
      ctx.lineTo(endX - dir * 10, oy + 3.5);
      ctx.lineTo(ox, oy + 3.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      continue;
    }

    const baseAngle = dir === 1 ? 0 : Math.PI;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.arc(ox, oy, radPx, baseAngle - halfRad, baseAngle + halfRad);
    ctx.closePath();
    ctx.fillStyle = isHovered ? st.hoverFill : st.fill;
    ctx.fill();
    ctx.strokeStyle = isHovered ? '#000000' : st.stroke;
    ctx.lineWidth = isHovered ? 1.5 : 1;
    ctx.stroke();

    // Progressive disclosure: on hover, reveal individual deterministic fragment trajectories!
    if (isHovered && st.rays > 0) {
      const rng = createRng(GLOBAL_VFX_SEED ^ (idx * 7919 + 0x31a7));
      const nRays = Math.min(st.rays, Math.max(3, fan.count));
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = fan.kind === 'he_heavy' || fan.kind === 'shatter' ? 1.4 : 1.0;
      for (let i = 0; i < nRays; i++) {
        const a = baseAngle + (rng() * 2 - 1) * halfRad * 0.94;
        const len = radPx * (0.45 + 0.55 * rng());
        const tx = ox + Math.cos(a) * len;
        const ty = oy + Math.sin(a) * len;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(tx, ty);
        ctx.stroke();
        // Fragment tip dot
        ctx.fillStyle = st.stroke;
        ctx.fillRect(tx - 1.5, ty - 1.5, 3, 3);
      }
    }
    ctx.restore();
  }
}

/** Draws a classic Win98 #ffffe1 tooltip box inside the canvas bounds. */
function drawCanvasTooltip(
  ctx: CanvasRenderingContext2D,
  mx: number,
  my: number,
  cssW: number,
  cssH: number,
  lines: string[],
): void {
  if (lines.length === 0) return;
  ctx.save();
  ctx.font = '10px Tahoma, sans-serif';
  const padX = 7;
  const padY = 5;
  const lineH = 13;
  let boxW = 0;
  for (const l of lines) boxW = Math.max(boxW, ctx.measureText(l).width);
  boxW = Math.ceil(boxW) + padX * 2;
  const boxH = lines.length * lineH + padY * 2;

  let bx = mx + 12;
  let by = my + 12;
  if (bx + boxW > cssW - 6) bx = Math.max(6, mx - boxW - 10);
  if (by + boxH > cssH - 6) by = Math.max(6, my - boxH - 10);

  ctx.fillStyle = '#ffffe1';
  ctx.fillRect(bx, by, boxW, boxH);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.floor(bx) + 0.5, Math.floor(by) + 0.5, boxW, boxH);

  ctx.fillStyle = '#000000';
  lines.forEach((line, i) => {
    if (i === 0) ctx.font = 'bold 10px Tahoma, sans-serif';
    else ctx.font = '10px Tahoma, sans-serif';
    ctx.fillText(line, bx + padX, by + padY + 9 + i * lineH);
  });
  ctx.restore();
}

/** Draws distinct engineering symbols for the 3 in-armor termination modes. */
function drawStopSymbol(
  ctx: CanvasRenderingContext2D,
  kind: StopSymbolKind,
  x: number,
  y: number,
  entryX: number,
): void {
  if (kind === 'none') return;
  ctx.save();

  if (kind === 'stopped') {
    // Blunt stop bar ┫ (hard embedded stop)
    ctx.strokeStyle = '#800000';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(x, y - 12);
    ctx.lineTo(x, y + 12);
    ctx.stroke();
    ctx.fillStyle = '#cc0000';
    ctx.beginPath();
    ctx.arc(x - 3, y, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1;
    ctx.stroke();
  } else if (kind === 'shattered') {
    // Fracture star ✕ + micro-debris dots
    ctx.strokeStyle = '#007777';
    ctx.lineWidth = 2.2;
    const r = 8;
    ctx.beginPath();
    ctx.moveTo(x - r, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.moveTo(x - r, y + r);
    ctx.lineTo(x + r, y - r);
    ctx.stroke();
    ctx.fillStyle = '#008b8b';
    for (const [dx, dy] of [
      [-11, -4],
      [-9, 7],
      [7, -9],
      [9, 6],
    ]) {
      ctx.fillRect(x + dx - 1.5, y + dy - 1.5, 3, 3);
    }
  } else {
    // Stopped + Detonated: 8-point orange-gold burst star ✺
    const spikes = 8;
    const rOut = 11;
    const rIn = 4.5;
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i++) {
      const ang = (i * Math.PI) / spikes;
      const rad = i % 2 === 0 ? rOut : rIn;
      const px = x + Math.cos(ang) * rad;
      const py = y + Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = '#ff9900';
    ctx.fill();
    ctx.strokeStyle = '#992200';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    if (kind === 'detonated_spall') {
      // Rightward internal shockwave arc pushing toward rear face
      ctx.strokeStyle = '#cc4400';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.arc(x + 4, y, 16, -Math.PI * 0.42, Math.PI * 0.42);
      ctx.stroke();
    } else if (kind === 'detonated_vent') {
      // Leftward vent plume escaping back out of entry hole
      ctx.fillStyle = 'rgba(235, 130, 15, 0.32)';
      ctx.strokeStyle = '#cc5500';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(entryX, y);
      ctx.arc(entryX, y, 26, Math.PI - 0.55, Math.PI + 0.55);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  ctx.restore();
}

/**
 * Renders the full-width 2D Terminal Effects Cutaway:
 * [Left: Approach Silhouette] | [Center: Armor Stack + Stacked Textured Sankey] | [Right: Cabin Dispersion Fans]
 */
function renderTerminalCutawayCanvas(
  canvas: HTMLCanvasElement,
  geom: ComputedGeometry,
  matMap: Map<string, Material>,
  res: TerminalEffectsResult,
  locale: Locale,
  hover: TerminalHoverState,
): CutawayHitCache {
  const hitCache: CutawayHitCache = { fans: [], plates: [] };
  const ctx = canvas.getContext('2d');
  if (!ctx) return hitCache;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 960;
  const cssH = canvas.clientHeight || 320;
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
    ctx.fillText(t(locale, (res.errorCode ?? 'err_sim_l1_blocked') as I18nKey), 16, 30);
    return hitCache;
  }

  const layers = res.stack.layers;
  if (layers.length === 0) return hitCache;

  // Horizontal 3-zone layout
  const padT = 44;
  const padB = 34;
  const plateH = Math.max(110, cssH - padT - padB);
  const centerY = padT + plateH * 0.5;

  const approachW = Math.max(130, Math.min(200, Math.round(cssW * 0.19)));
  const cabinW = Math.max(150, Math.min(230, Math.round(cssW * 0.24)));
  const armorLeft = approachW + 14;
  const armorRight = Math.max(armorLeft + 180, cssW - cabinW - 14);
  const armorW = armorRight - armorLeft;

  // Subtle Cabin background zone on the right
  ctx.fillStyle = 'rgba(215, 226, 232, 0.45)';
  ctx.fillRect(armorRight + 4, padT - 6, cssW - armorRight - 10, plateH + 12);
  ctx.fillStyle = '#486581';
  ctx.font = '10px Tahoma, sans-serif';
  ctx.fillText(t(locale, 'term_cabin_zone'), armorRight + 10, padT + 8);

  // --- Zone 1: Left Incoming Round Silhouette (facing RIGHT toward Plate 0) ---
  const flyLayers = geom.warheadLayers.filter((w) => !w.layer.discarding);
  if (flyLayers.length > 0) {
    let zMin = Infinity;
    let zMax = -Infinity;
    let rMax = 5;
    for (const wl of flyLayers) {
      const prof = wl.kind === 'solid' ? wl.profile : wl.chargeProfile;
      if (prof.length >= 2) {
        zMin = Math.min(zMin, prof[0].z);
        zMax = Math.max(zMax, prof[prof.length - 1].z);
        for (const pt of prof) if (pt.r > rMax) rMax = pt.r;
      }
    }
    if (Number.isFinite(zMin) && zMax > zMin) {
      const spanZ = zMax - zMin;
      const silScale = Math.min((approachW - 22) / spanZ, (plateH * 0.36) / rMax);
      const tipX = armorLeft - 14;
      // Tip (+z) points RIGHT toward Plate 0!
      const toSilX = (z: number) => tipX - (zMax - z) * silScale;
      const toSilY = (r: number) => centerY - r * silScale;

      const flyGeom: ComputedGeometry = {
        ...geom,
        warheadLayers: flyLayers,
        propulsionStages: [],
        outerContour: [],
      };

      // Translucent full flying warhead
      ctx.save();
      ctx.globalAlpha = 0.24;
      drawRoundAt(ctx, flyGeom, matMap, toSilX, toSilY);
      ctx.restore();

      // Highlight primary penetrator core or shaped charge liner OPAQUE
      const primaryIdx = findPrimaryLayerIndex(geom, matMap, res.sourceMode);
      const primaryLayer = flyLayers.find((w) => w.layerIndex === primaryIdx);
      if (primaryLayer) {
        const coreGeom: ComputedGeometry = {
          ...geom,
          warheadLayers: [primaryLayer],
          propulsionStages: [],
          outerContour: [],
        };
        ctx.save();
        ctx.globalAlpha = 1.0;
        drawRoundAt(ctx, coreGeom, matMap, toSilX, toSilY);
        ctx.restore();
      }
    }
  }

  // --- Zone 2: Formatted Armor Stack (tilted plates + sloped trapezoid Void gaps) ---
  const layerSpanMm = layers.map((l) =>
    l.isVoid
      ? l.thicknessMm
      : l.thicknessMm / Math.max(0.2, Math.cos((l.obliquityDeg * Math.PI) / 180)),
  );
  const totalLosMm = Math.max(40, layerSpanMm.reduce((a, b) => a + b, 0));
  const scaleX = armorW / totalLosMm;
  const slantOf = (deg: number) =>
    Math.min(plateH * 0.34, Math.tan((deg * Math.PI) / 180) * (plateH * 0.22));

  interface LayerQuad {
    x0: number;
    x1: number;
    tlX: number;
    trX: number;
    brX: number;
    blX: number;
  }
  const quads: LayerQuad[] = [];
  let curX = armorLeft;

  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    const wPx = Math.max(l.isVoid ? 6 : 8, layerSpanMm[i] * scaleX);
    const x0 = curX;
    const x1 = curX + wPx;
    if (!l.isVoid) {
      const s = slantOf(l.obliquityDeg);
      quads.push({ x0, x1, tlX: x0 + s, trX: x1 + s, brX: x1 - s, blX: x0 - s });
    } else {
      const prevDeg = i > 0 && !layers[i - 1].isVoid ? layers[i - 1].obliquityDeg : 0;
      const nextDeg =
        i < layers.length - 1 && !layers[i + 1].isVoid ? layers[i + 1].obliquityDeg : prevDeg;
      const sL = slantOf(prevDeg);
      const sR = slantOf(nextDeg);
      const tlX = x0 + sL;
      const blX = x0 - sL;
      const trX = Math.max(tlX + 2, x1 + sR);
      const brX = Math.max(blX + 2, x1 - sR);
      quads.push({ x0, x1, tlX, trX, brX, blX });
    }
    curX = x1;
  }

  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    const q = quads[i];
    const midX = (q.x0 + q.x1) * 0.5;
    const isPlateHovered = hover.plateIndex === i;
    hitCache.plates.push({ layerIndex: i, x0: q.x0, x1: q.x1, padT, plateH });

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
      ctx.strokeStyle = isPlateHovered ? '#000080' : '#78909c';
      ctx.lineWidth = isPlateHovered ? 1.5 : 1;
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
      ctx.strokeStyle = isPlateHovered ? '#000080' : '#111111';
      ctx.lineWidth = isPlateHovered ? 2 : 1;
      ctx.stroke();
      ctx.fillStyle = '#111111';
      ctx.font = '10px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${l.thicknessMm}@${l.obliquityDeg}°`, midX, padT + plateH + 14);
      if (l.trigramEffects.length > 0) {
        ctx.fillStyle = '#000080';
        ctx.font = 'bold 9px Tahoma, sans-serif';
        ctx.fillText(effectLabel(locale, l.trigramEffects[0].kind), midX, padT - 6 - (i % 2) * 11);
      }
    }
    ctx.restore();
  }

  // --- Vertically Stacked Textured Sankey Bands ---
  const faceXAtY = (topX: number, botX: number, y: number): number =>
    topX + ((y - padT) / Math.max(1, plateH)) * (botX - topX);

  const phiRef = Math.max(
    1e-6,
    penPhi(res.ke.initialPenetrator),
    ...res.sankeySlices.map((s) => s.mainInPhi + s.shatterInPhi + s.spallInPhi + s.heInPhi),
  );
  const MAX_BAND_H = 46;
  const hOf = (phi: number) => (phi <= 1e-6 ? 0 : Math.max(3, (phi / phiRef) * MAX_BAND_H));

  const spallPattern = makeSankeyPattern(ctx, 'spall');
  const hePattern = makeSankeyPattern(ctx, 'he');

  const drawStackedBand = (
    q: LayerQuad,
    yInTop: number,
    hIn: number,
    yOutTop: number,
    hOut: number,
    frac: number,
    stopped: boolean,
    fill: string | CanvasPattern,
    stroke: string,
    splitSubRibbons = 1,
  ) => {
    if (hIn <= 0.1 && hOut <= 0.1) return;
    const drawOne = (yt0: number, hi: number, yt1: number, ho: number) => {
      const yb0 = yt0 + hi;
      const yb1 = yt1 + ho;
      const xLTop = faceXAtY(q.tlX, q.blX, yt0);
      const xLBot = faceXAtY(q.tlX, q.blX, yb0);
      const xRTopFull = faceXAtY(q.trX, q.brX, yt1);
      const xRBotFull = faceXAtY(q.trX, q.brX, yb1);
      const xRTop = stopped ? xLTop + (xRTopFull - xLTop) * frac : xRTopFull;
      const xRBot = stopped ? xLBot + (xRBotFull - xLBot) * frac : xRBotFull;

      ctx.beginPath();
      ctx.moveTo(xLTop, yt0);
      ctx.lineTo(xRTop, yt1);
      ctx.lineTo(xRBot, yb1);
      ctx.lineTo(xLBot, yb0);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 0.85;
      ctx.stroke();
    };

    if (splitSubRibbons <= 1) {
      drawOne(yInTop, hIn, yOutTop, hOut);
    } else {
      const gap = 1.2;
      const subIn = Math.max(1, (hIn - gap * (splitSubRibbons - 1)) / splitSubRibbons);
      const subOut = Math.max(0.5, (hOut - gap * (splitSubRibbons - 1)) / splitSubRibbons);
      for (let k = 0; k < splitSubRibbons; k++) {
        drawOne(yInTop + k * (subIn + gap), subIn, yOutTop + k * (subOut + gap), subOut);
      }
    }
  };

  for (const sl of res.sankeySlices) {
    const q = quads[sl.layerIndex];
    if (!q) continue;
    const stopped = sl.outcome === 'stopped' || sl.outcome === 'shattered';

    if (sl.outcome === 'ricochet') {
      const hIn = hOf(sl.mainInPhi);
      const xHit = faceXAtY(q.tlX, q.blX, centerY);
      ctx.save();
      ctx.fillStyle = 'rgba(204, 24, 16, 0.45)';
      ctx.strokeStyle = '#800000';
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(faceXAtY(q.tlX, q.blX, centerY - hIn * 0.5), centerY - hIn * 0.5);
      ctx.lineTo(xHit - 28, centerY - 46 - hIn * 0.3);
      ctx.lineTo(xHit - 28, centerY - 46 + hIn * 0.3);
      ctx.lineTo(faceXAtY(q.tlX, q.blX, centerY + hIn * 0.5), centerY + hIn * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#a00000';
      ctx.font = 'bold 10px Tahoma, sans-serif';
      ctx.fillText(outcomeLabel(locale, 'ricochet'), xHit - 28, centerY - 52);
      ctx.restore();
      break;
    }

    // Vertical stack order (centered on centerY): Main (crimson) | Shatter (cyan 3-split) | Spall (blue hatch) | HE (amber dots)
    const hMainIn = hOf(sl.mainInPhi);
    const hMainOut = stopped ? 0.8 : hOf(sl.mainOutPhi);
    const hShatIn = hOf(sl.shatterInPhi);
    const hShatOut = stopped ? 0.5 : hOf(sl.shatterOutPhi);
    const hSpallIn = hOf(sl.spallInPhi);
    const hSpallOut = hOf(sl.spallOutPhi);
    const hHeIn = hOf(sl.heInPhi);
    const hHeOut = stopped ? 0.5 : hOf(sl.heOutPhi);

    const totIn = hMainIn + hShatIn + hSpallIn + hHeIn;
    const totOut = hMainOut + hShatOut + hSpallOut + hHeOut;
    let yIn = centerY - totIn * 0.5;
    let yOut = centerY - totOut * 0.5;

    if (hMainIn > 0 || hMainOut > 0) {
      drawStackedBand(
        q,
        yIn,
        hMainIn,
        yOut,
        hMainOut,
        sl.depthFrac,
        stopped,
        sl.isVoid ? 'rgba(204, 80, 20, 0.35)' : 'rgba(204, 24, 16, 0.72)',
        '#800000',
        1,
      );
      yIn += hMainIn;
      yOut += hMainOut;
    }
    if (hShatIn > 0 || hShatOut > 0) {
      drawStackedBand(
        q,
        yIn,
        Math.max(1, hShatIn),
        yOut,
        hShatOut,
        sl.depthFrac,
        stopped,
        'rgba(0, 145, 145, 0.72)',
        '#005f5f',
        3,
      );
      yIn += hShatIn;
      yOut += hShatOut;
    }
    if (hSpallIn > 0 || hSpallOut > 0) {
      drawStackedBand(
        q,
        yIn,
        Math.max(1, hSpallIn),
        yOut,
        hSpallOut,
        1,
        false,
        spallPattern,
        '#104080',
        1,
      );
      yIn += hSpallIn;
      yOut += hSpallOut;
    }
    if (hHeIn > 0 || hHeOut > 0) {
      drawStackedBand(
        q,
        yIn,
        hHeIn,
        yOut,
        hHeOut,
        sl.depthFrac,
        stopped,
        hePattern,
        '#994400',
        1,
      );
    }

    if (stopped) {
      const xEntry = faceXAtY(q.tlX, q.blX, centerY);
      const stopX = xEntry + (q.x1 - q.x0) * sl.depthFrac;
      const firstEntryX = faceXAtY(quads[0].tlX, quads[0].blX, centerY);
      drawStopSymbol(ctx, res.stopSymbol, stopX, centerY, firstEntryX);
    }
  }

  // --- Front-of-Armor Burst (Impact Fuze, visually offset by impactStandoffM) ---
  if (res.frontFans.length > 0 || (res.fuzeMode === 'impact' && res.impactStandoffM > 0.01)) {
    const firstQ = quads[0];
    const plate0X = faceXAtY(firstQ.tlX, firstQ.blX, centerY);
    const maxOffsetPx = Math.max(24, approachW * 0.62);
    const offsetPx = Math.min(maxOffsetPx, (res.impactStandoffM / 5) * maxOffsetPx);
    const fx = plate0X - 4 - offsetPx;

    if (res.impactStandoffM > 0.01) {
      ctx.save();
      ctx.strokeStyle = '#993300';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(fx, centerY + 18);
      ctx.lineTo(plate0X, centerY + 18);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#802000';
      ctx.font = 'bold 9px Tahoma, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${res.impactStandoffM.toFixed(1)} m`, (fx + plate0X) * 0.5, centerY + 30);
      ctx.restore();
    }

    if (res.frontFans.length > 0) {
      drawDispersionFans(
        ctx,
        fx,
        centerY,
        Math.min(82, approachW * 0.55),
        res.frontFans,
        -1,
        'front',
        hover.fanId,
        hitCache.fans,
      );
    }
    drawStopSymbol(ctx, 'detonated_spall', fx, centerY, fx);
  }

  // --- Zone 3: Right Behind-Armor Cabin Dispersion Fans & Explicit Overpressure Badge ---
  const lastQ = quads[quads.length - 1];
  const exitX = faceXAtY(lastQ.trX, lastQ.brX, centerY);
  const fanMaxReach = Math.max(60, Math.min(plateH * 0.56, cssW - exitX - 18));

  if (res.cabinOverpressureKPa > 10) {
    const ringR = Math.min(fanMaxReach * 0.85, 20 + Math.sqrt(res.cabinOverpressureKPa) * 3.5);
    ctx.save();
    ctx.fillStyle = 'rgba(230, 120, 20, 0.12)';
    ctx.strokeStyle = '#cc5500';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.arc(exitX + 14, centerY, ringR, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  if (res.exitFans.length > 0) {
    drawDispersionFans(
      ctx,
      exitX,
      centerY,
      fanMaxReach,
      res.exitFans,
      1,
      'exit',
      hover.fanId,
      hitCache.fans,
    );
  }

  // Explicit Overpressure Verdict badge directly visible at bottom-right of Cabin Zone
  const blastText = blastVerdictText(locale, res);
  ctx.save();
  ctx.font = 'bold 10px Tahoma, sans-serif';
  const btw = ctx.measureText(blastText).width;
  const bbx = Math.max(armorRight + 8, cssW - btw - 20);
  const bby = cssH - 22;
  ctx.fillStyle = res.cabinOverpressureKPa >= 35 ? '#f2dede' : '#ffffe1';
  ctx.fillRect(bbx, bby, btw + 10, 16);
  ctx.strokeStyle = res.cabinOverpressureKPa >= 35 ? '#a00000' : '#666666';
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.floor(bbx) + 0.5, Math.floor(bby) + 0.5, Math.ceil(btw + 10), 16);
  ctx.fillStyle = res.cabinOverpressureKPa >= 35 ? '#a00000' : '#222222';
  ctx.fillText(blastText, bbx + 5, bby + 11);
  ctx.restore();

  // Compact top-left color/texture legend
  const legItems = [
    { color: '#cc1810', label: t(locale, 'term_leg_main') },
    { color: '#008b8b', label: t(locale, 'term_leg_shatter') },
    { color: '#1d5fa7', label: t(locale, 'term_leg_spall') },
    { color: '#e68a00', label: t(locale, 'term_leg_he') },
  ];
  let lx = 10;
  ctx.font = '10px Tahoma, sans-serif';
  for (const item of legItems) {
    ctx.fillStyle = item.color;
    ctx.fillRect(lx, 8, 10, 8);
    ctx.strokeStyle = '#222';
    ctx.strokeRect(lx + 0.5, 8.5, 9, 7);
    ctx.fillStyle = '#111';
    ctx.fillText(item.label, lx + 13, 16);
    lx += 13 + ctx.measureText(item.label).width + 12;
  }

  // Interactive Hover Tooltip (Fan sector takes priority over armor plate)
  if (hover.fanId) {
    const hit = hitCache.fans.find((f) => f.id === hover.fanId);
    if (hit) {
      const f = hit.fan;
      drawCanvasTooltip(ctx, hover.mx, hover.my, cssW, cssH, [
        `${f.sourceName}  (±${f.halfAngleDeg.toFixed(0)}°)`,
        `${t(locale, 'he_col_count')}: ${f.count.toLocaleString()}   |   ${t(locale, 'he_col_mass')}: ${f.meanMassG.toFixed(1)} g`,
        `${t(locale, 'he_col_vel')}: ${Math.round(f.velocityMs)} m/s   |   RHA: ${f.rhaPenMm.toFixed(1)} mm`,
      ]);
    }
  } else if (hover.plateIndex !== null && layers[hover.plateIndex]) {
    const l = layers[hover.plateIndex];
    const sl = res.sankeySlices.find((s) => s.layerIndex === hover.plateIndex);
    const effs = l.trigramEffects.map((e) => effectLabel(locale, e.kind));
    if (sl?.triggeredShatter) effs.push(t(locale, 'term_tag_shatter'));
    if (sl?.triggeredSpall) effs.push(t(locale, 'term_tag_spall'));
    const losMm = l.isVoid
      ? l.thicknessMm
      : Math.round(l.thicknessMm / Math.max(0.2, Math.cos((l.obliquityDeg * Math.PI) / 180)));
    drawCanvasTooltip(ctx, hover.mx, hover.my, cssW, cssH, [
      `#${hover.plateIndex + 1} ${l.materialName}`,
      `${l.thicknessMm} mm @ ${l.obliquityDeg}° (LOS ${losMm} mm)`,
      `${t(locale, 'ke_col_effects')}: ${effs.length ? effs.join(', ') : '—'}`,
      `${t(locale, 'ke_col_outcome')}: ${sl ? outcomeLabel(locale, sl.outcome) : '—'}`,
    ]);
  }

  return hitCache;
}

export function renderTerminalSubView(
  container: HTMLElement,
  opts: {
    locale: Locale;
    design: AmmoDesign;
    geom: ComputedGeometry;
    mass: MassProperties;
    materials: Material[];
    matMap: Map<string, Material>;
    term: TerminalEffectsConfig;
    heat: HeatConfig;
    maxRangeM: number;
    targetRangeM: number;
    pipeEnabled: boolean;
    sampleVelAtRange: (rangeM: number) => number;
    onRangeChange: (rangeM: number) => void;
    onTogglePipe: (enabled: boolean) => void;
  },
): void {
  const tr = (key: I18nKey, params?: Record<string, string | number>) =>
    t(opts.locale, key, params);

  const solidMaterials = opts.materials.filter(
    (m) => !m.isVoid && m.id !== VOID_MATERIAL_ID && m.density > 0,
  );
  const renderSolidMatOpts = (selectedId: string) =>
    solidMaterials
      .map(
        (m) =>
          `<option value="${escapeHtml(m.id)}" ${m.id === selectedId ? 'selected' : ''}>${escapeHtml(m.name)}</option>`,
      )
      .join('');

  container.innerHTML = `
    <div class="term-shell">
      <fieldset style="margin-bottom: 8px;">
        <legend>${tr('term_sec_cutaway')}</legend>
        <div class="canvas-frame">
          <canvas id="term-cutaway-canvas" style="height: 320px;"></canvas>
        </div>
        <div style="font-size: 11px; color: #444; margin-top: 3px;">${tr('term_hover_hint')}</div>
      </fieldset>

      <div class="sim-workspace">
        <div class="sim-col-left">
          <fieldset>
            <legend>${tr('ke_sec_source')}</legend>
            <div class="sim-form-grid">
              <div class="row">
                <label><input type="radio" name="term-src" value="kinetic" ${opts.term.sourceMode === 'kinetic' ? 'checked' : ''} /> ${tr('ke_src_kinetic')}</label>
                <label><input type="radio" name="term-src" value="heat_transposed" ${opts.term.sourceMode === 'heat_transposed' ? 'checked' : ''} /> ${tr('ke_src_heat')}</label>
              </div>
              <label>${tr('term_fuze_mode')}
                <select id="term-fuze-sel">
                  <option value="none" ${opts.term.fuzeMode === 'none' ? 'selected' : ''}>${tr('term_fuze_none')}</option>
                  <option value="impact" ${opts.term.fuzeMode === 'impact' ? 'selected' : ''}>${tr('term_fuze_impact')}</option>
                  <option id="term-opt-delay" value="base_delay" ${opts.term.fuzeMode === 'base_delay' ? 'selected' : ''} ${opts.term.sourceMode === 'heat_transposed' ? 'disabled' : ''}>${tr('term_fuze_delay')}</option>
                </select>
              </label>
              <label id="term-standoff-row" style="${opts.term.fuzeMode === 'impact' ? '' : 'display:none;'}">${tr('term_standoff')}
                <span class="sim-input-unit">
                  <input id="term-standoff-inp" type="number" step="0.5" min="0" max="10" value="${opts.term.impactStandoffM}" /> m
                </span>
              </label>
              <label id="term-vel-row" style="${opts.term.sourceMode === 'heat_transposed' ? 'display:none;' : ''}">${tr('ke_impact_vel')}
                <span class="sim-input-unit">
                  <input id="term-vel-inp" type="number" step="10" min="50" max="3000" value="${opts.term.impactVelocityMs}" /> m/s
                </span>
              </label>
              <label style="font-size: 11px; color: #0a246a;">
                <span><input id="term-pipe-chk" type="checkbox" ${opts.pipeEnabled ? 'checked' : ''} /> ${tr('term_pipe_range')}</span>
                <span class="sim-input-unit">
                  <input id="term-range-num" type="number" step="50" min="0" max="${opts.maxRangeM}" value="${opts.targetRangeM}" /> m
                </span>
              </label>
              <input id="term-range-rng" type="range" step="50" min="0" max="${opts.maxRangeM}" value="${opts.targetRangeM}" style="width: 100%;" />
            </div>
          </fieldset>

          <fieldset>
            <legend>${tr('ke_sec_armor')}</legend>
            <div class="row">
              <select id="term-armor-preset">
                <option value="">${tr('ke_preset_pick')}</option>
                ${ARMOR_PRESETS.map((p) => `<option value="${p.id}">${tr(p.labelKey as I18nKey)}</option>`).join('')}
              </select>
              <button id="term-add-plate" class="small-btn" ${opts.term.plates.length >= MAX_ARMOR_PLATES ? 'disabled' : ''}>${tr('ke_btn_add_plate')}</button>
            </div>
            <div class="table-wrap">
              <table class="data-table" id="term-armor-table">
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
                  ${opts.term.plates
                    .map(
                      (pl, idx) => `
                    <tr data-plate="${idx}">
                      <td>${idx + 1}</td>
                      <td><select data-afield="materialId">${renderSolidMatOpts(pl.materialId)}</select></td>
                      <td><input class="num-xs" type="number" step="1" min="1" max="1000" data-afield="thicknessMm" value="${pl.thicknessMm}" /></td>
                      <td><input class="num-xs" type="number" step="1" min="0" max="80" data-afield="obliquityDeg" value="${pl.obliquityDeg}" /></td>
                      <td>${
                        idx < opts.term.plates.length - 1
                          ? `<input class="num-xs" type="number" step="1" min="0" max="1000" data-afield="gapAfterMm" value="${pl.gapAfterMm}" />`
                          : '—'
                      }</td>
                      <td><button class="small-btn" data-aact="del" ${opts.term.plates.length <= 1 ? 'disabled' : ''}>✕</button></td>
                    </tr>
                  `,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
            <div id="term-wedge-note" class="sim-note" style="display:none;"></div>
          </fieldset>
        </div>

        <div class="sim-col-right">
          <fieldset>
            <legend>${tr('term_sec_summary')}</legend>
            <div id="term-summary-grid" class="summary-grid" style="margin-bottom: 6px;"></div>
            <div id="term-tree-table" class="table-wrap"></div>
          </fieldset>
        </div>
      </div>
    </div>
  `;

  let lastResult: TerminalEffectsResult | null = null;
  let lastHits: CutawayHitCache = { fans: [], plates: [] };
  const hoverState: TerminalHoverState = { fanId: null, plateIndex: null, mx: 0, my: 0 };

  function redrawCanvasOnly(): void {
    const canvas = container.querySelector<HTMLCanvasElement>('#term-cutaway-canvas');
    if (canvas && lastResult) {
      lastHits = renderTerminalCutawayCanvas(
        canvas,
        opts.geom,
        opts.matMap,
        lastResult,
        opts.locale,
        hoverState,
      );
    }
  }

  function evaluateAndDraw(): void {
    const res = simulateTerminalEffects(
      opts.design,
      opts.geom,
      opts.mass,
      opts.matMap,
      opts.term,
      opts.heat,
    );
    lastResult = res;

    const wedgeEl = container.querySelector<HTMLElement>('#term-wedge-note');
    if (wedgeEl) {
      if (res.stack.wedgeGapFixes.length > 0) {
        wedgeEl.style.display = '';
        wedgeEl.textContent = tr('ke_wedge_fix_note', {
          plates: res.stack.wedgeGapFixes.join(', '),
        });
      } else {
        wedgeEl.style.display = 'none';
      }
    }

    const sumEl = container.querySelector<HTMLElement>('#term-summary-grid');
    const treeEl = container.querySelector<HTMLElement>('#term-tree-table');
    if (sumEl && treeEl) {
      if (!res.valid) {
        sumEl.innerHTML = `<div class="diag-error" style="grid-column:1/-1;">${escapeHtml(
          tr((res.errorCode ?? 'err_sim_l1_blocked') as I18nKey),
        )}</div>`;
        treeEl.innerHTML = '';
      } else {
        const verdictCls = res.defeatedArmor
          ? 'diag-ok'
          : res.hasCabinDamage
            ? 'diag-warning'
            : 'diag-error';
        const verdictTxt = res.defeatedArmor
          ? tr('ke_verdict_pen')
          : res.hasCabinDamage
            ? tr('term_verdict_spall_only')
            : tr('ke_verdict_fail');

        sumEl.innerHTML = `
          <div class="summary-item" style="grid-column:1/-1;"><span>${tr('ke_verdict')}</span><span class="${verdictCls}">${verdictTxt}</span></div>
          <div class="summary-item" style="grid-column:1/-1;"><span>${tr('term_blast_verdict')}</span><span class="summary-val">${escapeHtml(blastVerdictText(opts.locale, res))}</span></div>
          <div class="summary-item"><span>${tr('term_out_fuze_det')}</span><span class="summary-val">${detLocLabel(opts.locale, res.detonationLocation)}</span></div>
          <div class="summary-item"><span>${tr('ke_res_vel')}</span><span class="summary-val">${Math.round(res.ke.residualVelocityMs)} m/s</span></div>
          <div class="summary-item"><span>${tr('ke_res_ke')}</span><span class="summary-val">${res.ke.residualEnergyKJ.toFixed(1)} kJ</span></div>
          <div class="summary-item"><span>${tr('ke_rha_ref')}</span><span class="summary-val">${Math.round(res.ke.rhaRef0Mm)} / ${Math.round(res.ke.rhaRef30Mm)} / ${Math.round(res.ke.rhaRef60Mm)} mm</span></div>
        `;

        treeEl.innerHTML = `
          <table class="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>${tr('col_material')}</th>
                <th>${tr('ke_col_los')}</th>
                <th>${tr('ke_col_effects')}</th>
                <th>${tr('ke_col_outcome')}</th>
              </tr>
            </thead>
            <tbody>
              ${res.sankeySlices
                .map((sl) => {
                  const l = res.stack.layers[sl.layerIndex];
                  const tags: string[] = l.trigramEffects.map((e) => effectLabel(opts.locale, e.kind));
                  if (sl.triggeredShatter) tags.push(tr('term_tag_shatter'));
                  if (sl.triggeredSpall) tags.push(tr('term_tag_spall'));
                  return `
                    <tr>
                      <td>${sl.layerIndex + 1}</td>
                      <td>${escapeHtml(l.materialName)}</td>
                      <td>${l.thicknessMm}@${l.obliquityDeg}°</td>
                      <td>${escapeHtml(tags.length ? tags.join(', ') : '—')}</td>
                      <td>${outcomeLabel(opts.locale, sl.outcome)}</td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        `;
      }
    }

    redrawCanvasOnly();
  }

  // Bind inputs
  container.querySelectorAll<HTMLInputElement>('input[name="term-src"]').forEach((r) => {
    r.addEventListener('change', () => {
      if (!r.checked) return;
      opts.term.sourceMode = r.value === 'heat_transposed' ? 'heat_transposed' : 'kinetic';
      const velRow = container.querySelector<HTMLElement>('#term-vel-row');
      if (velRow) velRow.style.display = opts.term.sourceMode === 'heat_transposed' ? 'none' : '';
      // Enforce HEAT constraint: disable Base Delay in UI & auto-switch to Impact
      const delayOpt = container.querySelector<HTMLOptionElement>('#term-opt-delay');
      const fuzeSel = container.querySelector<HTMLSelectElement>('#term-fuze-sel');
      const stRow = container.querySelector<HTMLElement>('#term-standoff-row');
      if (delayOpt) delayOpt.disabled = opts.term.sourceMode === 'heat_transposed';
      if (opts.term.sourceMode === 'heat_transposed' && opts.term.fuzeMode === 'base_delay') {
        opts.term.fuzeMode = 'impact';
        if (fuzeSel) fuzeSel.value = 'impact';
        if (stRow) stRow.style.display = '';
      }
      evaluateAndDraw();
    });
  });

  container.querySelector<HTMLSelectElement>('#term-fuze-sel')?.addEventListener('change', (e) => {
    opts.term.fuzeMode = (e.target as HTMLSelectElement).value as TerminalFuzeMode;
    const stRow = container.querySelector<HTMLElement>('#term-standoff-row');
    if (stRow) stRow.style.display = opts.term.fuzeMode === 'impact' ? '' : 'none';
    evaluateAndDraw();
  });

  const stInp = container.querySelector<HTMLInputElement>('#term-standoff-inp');
  stInp?.addEventListener('input', () => {
    const v = parseFloat(stInp.value);
    if (Number.isFinite(v)) {
      opts.term.impactStandoffM = Math.max(0, Math.min(10, v));
      evaluateAndDraw();
    }
  });

  const velInp = container.querySelector<HTMLInputElement>('#term-vel-inp');
  const pipeChk = container.querySelector<HTMLInputElement>('#term-pipe-chk');
  const rangeNum = container.querySelector<HTMLInputElement>('#term-range-num');
  const rangeRng = container.querySelector<HTMLInputElement>('#term-range-rng');

  const applyRange = (rawM: number) => {
    const r = Math.max(0, Math.min(opts.maxRangeM, Math.round(rawM || 0)));
    opts.targetRangeM = r;
    if (rangeNum) rangeNum.value = String(r);
    if (rangeRng) rangeRng.value = String(r);
    if (pipeChk && !pipeChk.checked) {
      pipeChk.checked = true;
      opts.pipeEnabled = true;
      opts.onTogglePipe(true);
    }
    opts.onRangeChange(r);
    const v = opts.sampleVelAtRange(r);
    opts.heat.warheadVelocityMs = v;
    opts.term.impactVelocityMs = Math.max(50, v);
    if (velInp) velInp.value = String(opts.term.impactVelocityMs);
    evaluateAndDraw();
  };

  rangeRng?.addEventListener('input', () => applyRange(parseInt(rangeRng.value, 10)));
  rangeNum?.addEventListener('change', () => applyRange(parseInt(rangeNum.value, 10)));

  pipeChk?.addEventListener('change', () => {
    opts.pipeEnabled = pipeChk.checked;
    opts.onTogglePipe(pipeChk.checked);
    if (pipeChk.checked) {
      const v = opts.sampleVelAtRange(opts.targetRangeM);
      opts.heat.warheadVelocityMs = v;
      opts.term.impactVelocityMs = Math.max(50, v);
      if (velInp) velInp.value = String(opts.term.impactVelocityMs);
    }
    evaluateAndDraw();
  });

  velInp?.addEventListener('input', () => {
    const v = parseInt(velInp.value, 10);
    if (Number.isFinite(v)) {
      opts.term.impactVelocityMs = Math.max(50, Math.min(3000, v));
      if (pipeChk && pipeChk.checked) {
        pipeChk.checked = false;
        opts.pipeEnabled = false;
        opts.onTogglePipe(false);
      }
      evaluateAndDraw();
    }
  });

  container.querySelector<HTMLSelectElement>('#term-armor-preset')?.addEventListener('change', (e) => {
    const id = (e.target as HTMLSelectElement).value;
    const preset = ARMOR_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    opts.term.plates = preset.plates.map((p) => ({ ...p }));
    renderTerminalSubView(container, opts);
  });

  container.querySelector('#term-add-plate')?.addEventListener('click', () => {
    if (opts.term.plates.length >= MAX_ARMOR_PLATES) return;
    const last = opts.term.plates[opts.term.plates.length - 1];
    opts.term.plates.push({
      materialId: 'Steel_RHA',
      thicknessMm: 50,
      obliquityDeg: last ? last.obliquityDeg : 30,
      gapAfterMm: 0,
    });
    renderTerminalSubView(container, opts);
  });

  const tbl = container.querySelector('#term-armor-table');
  tbl?.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const trEl = el.closest('tr[data-plate]') as HTMLElement | null;
    if (!trEl || !el.dataset.afield) return;
    const pl = opts.term.plates[Number(trEl.dataset.plate)];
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
    if (!trEl || opts.term.plates.length <= 1) return;
    opts.term.plates.splice(Number(trEl.dataset.plate), 1);
    renderTerminalSubView(container, opts);
  });

  // Interactive Hover hit-testing on Cutaway Canvas (fans checked narrowest-first)
  const cutawayCanvas = container.querySelector<HTMLCanvasElement>('#term-cutaway-canvas');
  cutawayCanvas?.addEventListener('pointermove', (ev) => {
    const rect = cutawayCanvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;

    // 1. Check fans from topmost (narrowest, end of array) to widest
    let hitFanId: string | null = null;
    for (let i = lastHits.fans.length - 1; i >= 0; i--) {
      const f = lastHits.fans[i];
      const dx = mx - f.ox;
      const dy = my - f.oy;
      const dist = Math.hypot(dx, dy);
      if (dist > f.radPx + 4 || dist < 4) continue;
      if (f.dir === 1 && dx < -2) continue;
      if (f.dir === -1 && dx > 2) continue;
      const ang = Math.atan2(dy, f.dir === 1 ? dx : -dx);
      if (Math.abs(ang) <= f.halfRad) {
        hitFanId = f.id;
        break;
      }
    }

    // 2. Check armor plates if no fan hit
    let hitPlate: number | null = null;
    if (!hitFanId) {
      for (const p of lastHits.plates) {
        if (mx >= p.x0 && mx <= p.x1 && my >= p.padT && my <= p.padT + p.plateH) {
          hitPlate = p.layerIndex;
          break;
        }
      }
    }

    hoverState.fanId = hitFanId;
    hoverState.plateIndex = hitPlate;
    hoverState.mx = mx;
    hoverState.my = my;
    cutawayCanvas.style.cursor = hitFanId || hitPlate !== null ? 'crosshair' : 'default';
    redrawCanvasOnly();
  });

  cutawayCanvas?.addEventListener('pointerleave', () => {
    if (hoverState.fanId !== null || hoverState.plateIndex !== null) {
      hoverState.fanId = null;
      hoverState.plateIndex = null;
      redrawCanvasOnly();
    }
  });

  evaluateAndDraw();
}
