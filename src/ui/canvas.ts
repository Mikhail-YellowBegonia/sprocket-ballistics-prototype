import type {
  ComputedGeometry,
  ComputedPropulsionStage,
  ComputedShapedChargeLayer,
  ComputedWarheadLayer,
  ProfilePoint,
} from '../model/geometry';
import { VOID_MATERIAL_ID } from '../model/materials';
import type { SelectionTarget } from '../model/selection';
import type { AmmoDesign, HatchPattern, Material } from '../model/types';
import {
  buildBlueprintDimensions,
  drawBlueprintDimensions,
  type BlueprintDimension,
} from './dimensions';

export interface LockedViewportTransform {
  scale: number;
  startX: number;
  centerY: number;
  zMax: number;
}

export interface RenderOptions {
  zoom: number;
  panX?: number;
  panY?: number;
  /** Freeze viewport transform during interactive drags to prevent fitScale oscillation */
  lockedTransform?: LockedViewportTransform | null;
  showGrid: boolean;
  showDimensions: boolean;
  /** Phase A/B: render blueprint dimensions for single selected object */
  showBlueprintDimensions?: boolean;
  hoverDimId?: string | null;
  activeDimId?: string | null;
  traitLabels: string[];
  datumLabel: string;
  tipLabel: string;
  breechLabel: string;
  selection?: SelectionTarget[];
  hover?: SelectionTarget | null;
  showHitboxDebug?: boolean;
  hitboxInflatePx?: number;
  pickBuffer?: AmmoPickBuffer;
  /** Optional flight Center of Mass z-coordinate (mm) to draw classic ⊕ CoM marker */
  comZ?: number | null;
}

export interface CanvasViewportMetrics {
  cssW: number;
  cssH: number;
  scale: number;
  zMax: number;
  startX: number;
  centerY: number;
  dimensions: BlueprintDimension[];
  screenToWorld: (cssX: number, cssY: number) => { z: number; r: number };
}

const CANVAS_BG = '#eef4f5';
const GRID_MINOR = '#dce6e8';
const GRID_MAJOR = '#c0cfd4';
const OUTLINE_COLOR = '#111111';

/** High-contrast, well-separated RGB palette for both Pick-Buffer IDs and Hitbox Debug overlay */
const PICK_PALETTE: [number, number, number][] = [
  [230, 57, 70],
  [29, 155, 240],
  [46, 204, 113],
  [243, 156, 18],
  [155, 89, 182],
  [26, 188, 156],
  [231, 76, 140],
  [52, 73, 210],
  [180, 210, 40],
  [211, 84, 0],
  [0, 180, 216],
  [120, 60, 220],
  [60, 140, 60],
  [200, 120, 180],
  [90, 160, 200],
  [190, 60, 120],
  [100, 200, 160],
  [220, 160, 60],
  [70, 110, 170],
  [170, 90, 90],
];

interface PickEntry {
  rgb: [number, number, number];
  css: string;
  target: SelectionTarget;
}

export class AmmoPickBuffer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private entries: PickEntry[] = [];

  constructor() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  rebuild(
    cssW: number,
    cssH: number,
    geom: ComputedGeometry,
    toX: (z: number) => number,
    toY: (r: number) => number,
    inflatePx: number,
  ): void {
    const w = Math.max(1, Math.round(cssW));
    const h = Math.max(1, Math.round(cssH));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const ctx = this.ctx;
    if (!ctx) return;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);
    this.entries = [];

    let colorIdx = 0;
    const alloc = (target: SelectionTarget): string => {
      const rgb = PICK_PALETTE[colorIdx % PICK_PALETTE.length];
      colorIdx += 1;
      const css = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
      this.entries.push({ rgb, css, target });
      return css;
    };

    const strokeW = Math.max(0, inflatePx * 2);

    // 1. Propulsion stages first (matches visual painter order)
    for (const ps of geom.propulsionStages) {
      if (ps.radius <= 0 || ps.zFront <= ps.zRear) continue;
      const color = alloc({ kind: 'stage', index: ps.index });
      drawStageHitPath(ctx, ps, toX, toY);
      ctx.fillStyle = color;
      ctx.fill();
      if (strokeW > 0) {
        ctx.strokeStyle = color;
        ctx.lineWidth = strokeW;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
    }

    // 2. Warhead layers in back-to-front override order
    for (const wl of geom.warheadLayers) {
      const color = alloc({ kind: 'layer', index: wl.layerIndex });
      drawWarheadLayerHitPath(ctx, wl, toX, toY);
      ctx.fillStyle = color;
      ctx.fill();
      if (strokeW > 0) {
        ctx.strokeStyle = color;
        ctx.lineWidth = strokeW;
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
    }
  }

  pick(cssX: number, cssY: number): SelectionTarget | null {
    const ctx = this.ctx;
    if (!ctx || this.entries.length === 0) return null;
    const x = Math.round(cssX);
    const y = Math.round(cssY);
    if (x < 0 || y < 0 || x >= this.canvas.width || y >= this.canvas.height) return null;

    const data = ctx.getImageData(x, y, 1, 1).data;
    if (data[3] < 128) return null;

    const r = data[0];
    const g = data[1];
    const b = data[2];

    let best: PickEntry | null = null;
    let bestDistSq = 40 * 40;
    for (const e of this.entries) {
      const dr = r - e.rgb[0];
      const dg = g - e.rgb[1];
      const db = b - e.rgb[2];
      const dSq = dr * dr + dg * dg + db * db;
      if (dSq === 0) return e.target;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = e;
      }
    }
    return best ? best.target : null;
  }
}

function buildSymmetricPath(
  ctx: CanvasRenderingContext2D,
  points: ProfilePoint[],
  toX: (z: number) => number,
  toY: (r: number) => number,
): boolean {
  if (points.length < 2) return false;
  ctx.beginPath();
  ctx.moveTo(toX(points[0].z), toY(points[0].r));
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(toX(points[i].z), toY(points[i].r));
  }
  for (let i = points.length - 1; i >= 0; i--) {
    ctx.lineTo(toX(points[i].z), toY(-points[i].r));
  }
  ctx.closePath();
  return true;
}

function drawStageHitPath(
  ctx: CanvasRenderingContext2D,
  ps: ComputedPropulsionStage,
  toX: (z: number) => number,
  toY: (r: number) => number,
): void {
  if (ps.renderMode === 'cased' && ps.casedProfile) {
    buildSymmetricPath(ctx, ps.casedProfile, toX, toY);
    return;
  }
  const x1 = toX(ps.zFront);
  const x2 = toX(ps.zRear);
  const y1 = toY(ps.radius);
  const y2 = toY(-ps.radius);
  const rectW = Math.max(1, x2 - x1);
  const rectH = Math.max(1, y2 - y1);

  if (ps.renderMode === 'bag_charge') {
    const gap = Math.min(2, rectW * 0.08);
    const rw = Math.max(1, rectW - gap);
    const cornerR = Math.min(10, rw * 0.22, rectH * 0.22);
    drawRoundedRect(ctx, x1 + gap / 2, y1, rw, rectH, cornerR);
  } else {
    ctx.beginPath();
    ctx.rect(x1, y1, rectW, rectH);
  }
}

function drawWarheadLayerHitPath(
  ctx: CanvasRenderingContext2D,
  wl: ComputedWarheadLayer,
  toX: (z: number) => number,
  toY: (r: number) => number,
): void {
  if (wl.kind === 'solid') {
    buildSymmetricPath(ctx, wl.profile, toX, toY);
  } else {
    buildSymmetricPath(ctx, wl.chargeProfile, toX, toY);
  }
}

function createFillStyle(
  ctx: CanvasRenderingContext2D,
  color: string,
  hatch: HatchPattern,
): string | CanvasPattern {
  if (hatch === 'solid') return color;

  const tile = document.createElement('canvas');
  const size = hatch === 'dots' ? 8 : 10;
  tile.width = size;
  tile.height = size;
  const tctx = tile.getContext('2d');
  if (!tctx) return color;

  if (hatch === 'void') {
    tctx.fillStyle = CANVAS_BG;
    tctx.fillRect(0, 0, size, size);
    tctx.strokeStyle = 'rgba(120, 140, 148, 0.25)';
    tctx.lineWidth = 1;
    tctx.beginPath();
    tctx.moveTo(0, size);
    tctx.lineTo(size, 0);
    tctx.stroke();
    return ctx.createPattern(tile, 'repeat') ?? CANVAS_BG;
  }

  tctx.fillStyle = color;
  tctx.fillRect(0, 0, size, size);

  tctx.strokeStyle = 'rgba(0, 0, 0, 0.28)';
  tctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
  tctx.lineWidth = 1;

  if (hatch === 'diagonal' || hatch === 'cross') {
    tctx.beginPath();
    tctx.moveTo(0, size);
    tctx.lineTo(size, 0);
    tctx.moveTo(-size / 2, size / 2);
    tctx.lineTo(size / 2, -size / 2);
    tctx.moveTo(size / 2, size * 1.5);
    tctx.lineTo(size * 1.5, size / 2);
    tctx.stroke();
  }

  if (hatch === 'cross') {
    tctx.beginPath();
    tctx.moveTo(0, 0);
    tctx.lineTo(size, size);
    tctx.moveTo(-size / 2, size / 2);
    tctx.lineTo(size / 2, size * 1.5);
    tctx.moveTo(size / 2, -size / 2);
    tctx.lineTo(size * 1.5, size / 2);
    tctx.stroke();
  }

  if (hatch === 'dots') {
    tctx.fillRect(2, 2, 1.5, 1.5);
    tctx.fillRect(6, 6, 1.5, 1.5);
  }

  return ctx.createPattern(tile, 'repeat') ?? color;
}

function drawSymmetricProfile(
  ctx: CanvasRenderingContext2D,
  points: ProfilePoint[],
  toX: (z: number) => number,
  toY: (r: number) => number,
  fillStyle: string | CanvasPattern,
  strokeStyle: string | null = OUTLINE_COLOR,
  dashed = false,
): void {
  if (!buildSymmetricPath(ctx, points, toX, toY)) return;

  ctx.save();
  ctx.fillStyle = fillStyle;
  ctx.fill();

  if (strokeStyle) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = 1;
    if (dashed) ctx.setLineDash([4, 3]);
    ctx.stroke();
  }
  ctx.restore();
}

function drawShapedChargeLayer(
  ctx: CanvasRenderingContext2D,
  sc: ComputedShapedChargeLayer,
  toX: (z: number) => number,
  toY: (r: number) => number,
  chargeFill: string | CanvasPattern,
  linerFill: string | CanvasPattern,
  voidFill: string | CanvasPattern,
  dashed = false,
): void {
  drawSymmetricProfile(ctx, sc.chargeProfile, toX, toY, chargeFill, OUTLINE_COLOR, dashed);

  if (sc.linerVoidProfile.length >= 2) {
    drawSymmetricProfile(ctx, sc.linerVoidProfile, toX, toY, voidFill, null, false);
  }

  const { linerOuterCurve, linerInnerCurve } = sc;
  if (linerOuterCurve.length < 2) return;

  ctx.save();
  const isTruncatedOpen = linerInnerCurve.length >= 2 && linerInnerCurve[0].r > 0.25;
  if (isTruncatedOpen) {
    // Open-apex truncated liner: draw upper and lower walls as two clean separate bands
    for (const sign of [1, -1] as const) {
      ctx.beginPath();
      ctx.moveTo(toX(linerOuterCurve[0].z), toY(sign * linerOuterCurve[0].r));
      for (let i = 1; i < linerOuterCurve.length; i++) {
        ctx.lineTo(toX(linerOuterCurve[i].z), toY(sign * linerOuterCurve[i].r));
      }
      for (let i = linerInnerCurve.length - 1; i >= 0; i--) {
        ctx.lineTo(toX(linerInnerCurve[i].z), toY(sign * linerInnerCurve[i].r));
      }
      ctx.closePath();
      ctx.fillStyle = linerFill;
      ctx.fill();
      ctx.strokeStyle = OUTLINE_COLOR;
      ctx.lineWidth = 1;
      if (dashed) ctx.setLineDash([4, 3]);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  ctx.beginPath();
  if (linerInnerCurve.length >= 2) {
    ctx.moveTo(toX(linerOuterCurve[0].z), toY(linerOuterCurve[0].r));
    for (let i = 1; i < linerOuterCurve.length; i++) {
      ctx.lineTo(toX(linerOuterCurve[i].z), toY(linerOuterCurve[i].r));
    }
    for (let i = linerInnerCurve.length - 1; i >= 0; i--) {
      ctx.lineTo(toX(linerInnerCurve[i].z), toY(linerInnerCurve[i].r));
    }
    for (let i = 1; i < linerInnerCurve.length; i++) {
      ctx.lineTo(toX(linerInnerCurve[i].z), toY(-linerInnerCurve[i].r));
    }
    for (let i = linerOuterCurve.length - 1; i >= 0; i--) {
      ctx.lineTo(toX(linerOuterCurve[i].z), toY(-linerOuterCurve[i].r));
    }
  } else {
    ctx.moveTo(toX(linerOuterCurve[0].z), toY(linerOuterCurve[0].r));
    for (let i = 1; i < linerOuterCurve.length; i++) {
      ctx.lineTo(toX(linerOuterCurve[i].z), toY(linerOuterCurve[i].r));
    }
    for (let i = linerOuterCurve.length - 1; i >= 0; i--) {
      ctx.lineTo(toX(linerOuterCurve[i].z), toY(-linerOuterCurve[i].r));
    }
  }
  ctx.closePath();

  ctx.fillStyle = linerFill;
  ctx.fill();
  ctx.strokeStyle = OUTLINE_COLOR;
  ctx.lineWidth = 1;
  if (dashed) ctx.setLineDash([4, 3]);
  ctx.stroke();
  ctx.restore();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.arcTo(x + w, y, x + w, y + rad, rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.arcTo(x + w, y + h, x + w - rad, y + h, rad);
  ctx.lineTo(x + rad, y + h);
  ctx.arcTo(x, y + h, x, y + h - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
}

function chooseGridStep(scale: number): number {
  const candidates = [5, 10, 20, 50, 100, 200, 500];
  for (const step of candidates) {
    if (step * scale >= 24) return step;
  }
  return 500;
}

export function drawRoundAt(
  ctx: CanvasRenderingContext2D,
  geom: ComputedGeometry,
  materialMap: Map<string, Material>,
  toX: (z: number) => number,
  toY: (r: number) => number,
  usedMaterials?: Map<string, Material>,
): void {
  const getMat = (id: string): Material => {
    const m = materialMap.get(id) ?? {
      id,
      name: id,
      density: 0,
      strength: 0,
      ductility: 0,
      tntEquivalent: 0,
      detonationVelocity: 0,
      insensitivity: 1,
      color: '#cccccc',
      hatch: 'solid' as HatchPattern,
    };
    if (usedMaterials) usedMaterials.set(m.id, m);
    return m;
  };

  const voidFill = createFillStyle(ctx, CANVAS_BG, 'void');

  for (const ps of geom.propulsionStages) {
    if (ps.radius <= 0 || ps.zFront <= ps.zRear) continue;
    const mat = getMat(ps.stage.material);
    const fill = createFillStyle(ctx, mat.color, mat.hatch);

    if (ps.renderMode === 'cased' && ps.casedProfile) {
      drawSymmetricProfile(ctx, ps.casedProfile, toX, toY, fill, OUTLINE_COLOR, false);
    } else if (ps.renderMode === 'bag_charge') {
      const x1 = toX(ps.zFront);
      const x2 = toX(ps.zRear);
      const y1 = toY(ps.radius);
      const y2 = toY(-ps.radius);
      const gap = Math.min(2, (x2 - x1) * 0.08);
      const rectX = x1 + gap / 2;
      const rectW = Math.max(1, x2 - x1 - gap);
      const rectH = Math.max(1, y2 - y1);
      const cornerR = Math.min(10, rectW * 0.22, rectH * 0.22);

      drawRoundedRect(ctx, rectX, y1, rectW, rectH, cornerR);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = OUTLINE_COLOR;
      ctx.lineWidth = 1;
      ctx.stroke();
    } else if (ps.renderMode === 'rocket') {
      const x1 = toX(ps.zFront);
      const x2 = toX(ps.zRear);
      const y1 = toY(ps.radius);
      const y2 = toY(-ps.radius);
      const rectW = Math.max(1, x2 - x1);
      const rectH = Math.max(1, y2 - y1);

      ctx.fillStyle = fill;
      ctx.fillRect(x1, y1, rectW, rectH);
      ctx.strokeStyle = OUTLINE_COLOR;
      ctx.lineWidth = 1;
      ctx.strokeRect(x1, y1, rectW, rectH);

      const boreR = ps.radius * 0.28;
      const by1 = toY(boreR);
      const by2 = toY(-boreR);
      const borePadLeft = Math.min(rectW * 0.12, 12);
      const boreX = x1 + borePadLeft;
      const boreW = Math.max(1, x2 - boreX);
      const boreH = Math.max(1, by2 - by1);

      ctx.fillStyle = CANVAS_BG;
      ctx.fillRect(boreX, by1, boreW, boreH);
      ctx.strokeStyle = '#333333';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x2, by1);
      ctx.lineTo(boreX, by1);
      ctx.lineTo(boreX, by2);
      ctx.lineTo(x2, by2);
      ctx.stroke();
    }
  }

  for (const wl of geom.warheadLayers) {
    if (wl.kind === 'solid') {
      const mat = getMat(wl.layer.material);
      const isVoid = wl.isVoid || mat.id === VOID_MATERIAL_ID || mat.isVoid === true;
      const fill = isVoid ? voidFill : createFillStyle(ctx, mat.color, mat.hatch);
      const strokeColor = isVoid ? '#7a8e96' : OUTLINE_COLOR;
      const dashed = isVoid || wl.layer.discarding;
      drawSymmetricProfile(ctx, wl.profile, toX, toY, fill, strokeColor, dashed);
    } else {
      const chargeMat = getMat(wl.layer.chargeMaterial);
      const linerMat = getMat(wl.layer.linerMaterial);
      const chargeFill =
        chargeMat.id === VOID_MATERIAL_ID || chargeMat.isVoid
          ? voidFill
          : createFillStyle(ctx, chargeMat.color, chargeMat.hatch);
      const linerFill =
        linerMat.id === VOID_MATERIAL_ID || linerMat.isVoid
          ? voidFill
          : createFillStyle(ctx, linerMat.color, linerMat.hatch);
      drawShapedChargeLayer(
        ctx,
        wl,
        toX,
        toY,
        chargeFill,
        linerFill,
        voidFill,
        wl.layer.discarding,
      );
    }
  }

  const contour = geom.outerContour;
  if (contour.length >= 2) {
    ctx.save();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(toX(contour[0].z), toY(contour[0].r));
    for (let i = 1; i < contour.length; i++) {
      ctx.lineTo(toX(contour[i].z), toY(contour[i].r));
    }
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(toX(contour[0].z), toY(-contour[0].r));
    for (let i = 1; i < contour.length; i++) {
      ctx.lineTo(toX(contour[i].z), toY(-contour[i].r));
    }
    ctx.stroke();
    ctx.restore();
  }
}

function drawHighlightTarget(
  ctx: CanvasRenderingContext2D,
  geom: ComputedGeometry,
  target: SelectionTarget,
  toX: (z: number) => number,
  toY: (r: number) => number,
  style: 'hover' | 'selected',
): void {
  ctx.save();
  if (target.kind === 'layer') {
    const wl = geom.warheadLayers.find((w) => w.layerIndex === target.index);
    if (!wl) {
      ctx.restore();
      return;
    }
    drawWarheadLayerHitPath(ctx, wl, toX, toY);
  } else {
    const ps = geom.propulsionStages.find((s) => s.index === target.index);
    if (!ps) {
      ctx.restore();
      return;
    }
    drawStageHitPath(ctx, ps, toX, toY);
  }

  if (style === 'hover') {
    ctx.strokeStyle = 'rgba(240, 140, 20, 0.72)';
    ctx.lineWidth = 2;
    ctx.stroke();
  } else {
    ctx.strokeStyle = '#e63b10';
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }
  ctx.restore();
}

export function renderAmmoCanvas(
  canvas: HTMLCanvasElement,
  design: AmmoDesign,
  geom: ComputedGeometry,
  materialMap: Map<string, Material>,
  opts: RenderOptions,
): CanvasViewportMetrics {
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 320;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  const { zMin, zMax: geomZMax, rMax } = geom.bounds;
  const spanZ = Math.max(10, geomZMax - zMin);
  const spanR = Math.max(10, rMax * 2);

  const padLeft = 56;
  const padRight = 56;
  const padTop = 76;
  const padBottom = 72;
  const availW = Math.max(80, cssW - padLeft - padRight);
  const availH = Math.max(60, cssH - padTop - padBottom);

  const fitScale = Math.min(availW / spanZ, availH / spanR);
  const scale = opts.lockedTransform
    ? opts.lockedTransform.scale
    : fitScale * Math.max(0.25, Math.min(6, opts.zoom));
  const zMax = opts.lockedTransform ? opts.lockedTransform.zMax : geomZMax;
  const drawW = spanZ * scale;
  const startX = opts.lockedTransform
    ? opts.lockedTransform.startX
    : padLeft + (availW - drawW) / 2 + (opts.panX ?? 0);
  const centerY = opts.lockedTransform
    ? opts.lockedTransform.centerY
    : padTop + availH / 2 + (opts.panY ?? 0);

  const toX = (z: number) => startX + (zMax - z) * scale;
  const toY = (r: number) => centerY - r * scale;

  const metrics: CanvasViewportMetrics = {
    cssW,
    cssH,
    scale,
    zMax,
    startX,
    centerY,
    dimensions: [],
    screenToWorld: (cssX: number, cssY: number) => ({
      z: zMax - (cssX - startX) / scale,
      r: (centerY - cssY) / scale,
    }),
  };

  if (!ctx) return metrics;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = CANVAS_BG;
  ctx.fillRect(0, 0, cssW, cssH);

  // Grid
  if (opts.showGrid) {
    const step = chooseGridStep(scale);
    const minorStep = step / 2;

    ctx.lineWidth = 1;
    const zStart = Math.floor((zMin - 400) / minorStep) * minorStep;
    const zEnd = Math.ceil((zMax + 400) / minorStep) * minorStep;
    for (let z = zStart; z <= zEnd; z += minorStep) {
      const x = Math.round(toX(z)) + 0.5;
      if (x < 0 || x > cssW) continue;
      ctx.strokeStyle = Math.abs(z % step) < 1e-6 ? GRID_MAJOR : GRID_MINOR;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, cssH);
      ctx.stroke();
    }

    const rLimit = Math.ceil((cssH / scale) / minorStep) * minorStep;
    for (let r = -rLimit; r <= rLimit; r += minorStep) {
      const y = Math.round(toY(r)) + 0.5;
      if (y < 0 || y > cssH) continue;
      ctx.strokeStyle = Math.abs(r % step) < 1e-6 ? GRID_MAJOR : GRID_MINOR;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(cssW, y);
      ctx.stroke();
    }
  }

  // Centerline
  ctx.save();
  ctx.strokeStyle = '#6b848c';
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(12, Math.round(centerY) + 0.5);
  ctx.lineTo(cssW - 12, Math.round(centerY) + 0.5);
  ctx.stroke();
  ctx.restore();

  const usedMaterials = new Map<string, Material>();
  drawRoundAt(ctx, geom, materialMap, toX, toY, usedMaterials);

  // Rebuild pick buffer if provided
  if (opts.pickBuffer) {
    opts.pickBuffer.rebuild(cssW, cssH, geom, toX, toY, opts.hitboxInflatePx ?? 4);
    if (opts.showHitboxDebug) {
      ctx.save();
      ctx.globalAlpha = 0.45;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(opts.pickBuffer.canvas, 0, 0, cssW, cssH);
      ctx.restore();
    }
  }

  // Hover & Selection Highlight VFX
  const selectedList = opts.selection ?? [];
  if (
    opts.hover &&
    !selectedList.some((s) => s.kind === opts.hover!.kind && s.index === opts.hover!.index)
  ) {
    drawHighlightTarget(ctx, geom, opts.hover, toX, toY, 'hover');
  }
  for (const sel of selectedList) {
    drawHighlightTarget(ctx, geom, sel, toX, toY, 'selected');
  }

  // Datum line z = 0
  const datumX = Math.round(toX(0)) + 0.5;
  ctx.save();
  ctx.strokeStyle = '#b03030';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(datumX, padTop - 16);
  ctx.lineTo(datumX, cssH - padBottom + 16);
  ctx.stroke();
  ctx.restore();

  // Classic aerospace/drafting CoM marker (alternating-quadrant circle ⊕)
  if (opts.comZ !== undefined && opts.comZ !== null && Number.isFinite(opts.comZ)) {
    const cx = toX(opts.comZ);
    const cy = toY(0);
    const rad = 5.5;
    ctx.save();
    // White circle base
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    // Two alternating dark quadrants
    ctx.fillStyle = '#144c8a';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, rad, -Math.PI / 2, 0);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, rad, Math.PI / 2, Math.PI);
    ctx.closePath();
    ctx.fill();
    // Outer ring & crosshair ticks
    ctx.strokeStyle = '#144c8a';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.moveTo(cx - rad - 3, cy);
    ctx.lineTo(cx + rad + 3, cy);
    ctx.moveTo(cx, cy - rad - 3);
    ctx.lineTo(cx, cy + rad + 3);
    ctx.stroke();
    ctx.restore();
  }

  // Phase A/B: Single-selection Blueprint Dimensions
  const showBlueprint =
    Boolean(opts.showBlueprintDimensions) && selectedList.length === 1;
  if (showBlueprint) {
    const bpDims = buildBlueprintDimensions(
      design,
      geom,
      selectedList[0],
      {
        toX,
        toY,
        scale,
      },
      materialMap,
    );
    metrics.dimensions = bpDims;
    drawBlueprintDimensions(ctx, bpDims, {
      hoverDimId: opts.hoverDimId ?? null,
      activeDimId: opts.activeDimId ?? null,
    });
  }

  // Orientation & Dimensions
  ctx.font = '11px Tahoma, "Segoe UI", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#55666c';
  ctx.fillText(`◀ ${opts.tipLabel}`, 10, 16);
  ctx.textAlign = 'right';
  ctx.fillText(`${opts.breechLabel} ▶`, cssW - 10, 16);

  if (opts.showDimensions) {
    if (!showBlueprint) {
      const xTip = toX(geomZMax);
      const xBreech = toX(zMin);
      const dimY = 30;

      ctx.strokeStyle = '#222222';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xTip, dimY - 4);
      ctx.lineTo(xTip, dimY + 4);
      ctx.moveTo(xBreech, dimY - 4);
      ctx.lineTo(xBreech, dimY + 4);
      ctx.moveTo(xTip, dimY);
      ctx.lineTo(xBreech, dimY);
      ctx.stroke();

      ctx.textAlign = 'center';
      const totalText = `${geom.summary.totalLength} mm`;
      const textW = ctx.measureText(totalText).width + 8;
      const midX = (xTip + xBreech) / 2;
      ctx.fillStyle = CANVAS_BG;
      ctx.fillRect(midX - textW / 2, dimY - 7, textW, 13);
      ctx.fillStyle = '#111111';
      ctx.fillText(totalText, midX, dimY + 4);
    }

    ctx.textAlign = 'center';
    ctx.fillStyle = '#a02020';
    ctx.fillText(opts.datumLabel, datumX, cssH - padBottom + 34);

    const gridStep = chooseGridStep(scale);
    const barPx = gridStep * scale;
    const barX = cssW - 16 - barPx;
    const barY = cssH - 12;
    ctx.strokeStyle = '#222222';
    ctx.beginPath();
    ctx.moveTo(barX, barY - 3);
    ctx.lineTo(barX, barY);
    ctx.lineTo(barX + barPx, barY);
    ctx.lineTo(barX + barPx, barY - 3);
    ctx.stroke();
    ctx.fillStyle = '#222222';
    ctx.fillText(`${gridStep} mm`, barX + barPx / 2, barY - 4);
  }

  // Material Legend
  let legX = 10;
  const legY = cssH - 18;
  ctx.textAlign = 'left';
  ctx.font = '10px Tahoma, "Segoe UI", sans-serif';
  for (const mat of usedMaterials.values()) {
    const label = mat.name;
    const itemW = 14 + ctx.measureText(label).width + 10;
    if (legX + itemW > cssW - 110) break;

    ctx.fillStyle = createFillStyle(ctx, mat.color, mat.hatch);
    ctx.fillRect(legX, legY - 8, 10, 10);
    ctx.strokeStyle = '#222222';
    ctx.lineWidth = 1;
    ctx.strokeRect(legX, legY - 8, 10, 10);

    ctx.fillStyle = '#222222';
    ctx.fillText(label, legX + 14, legY + 1);
    legX += itemW;
  }

  // Trait tags strip
  if (opts.traitLabels.length > 0) {
    let tx = 10;
    const ty = cssH - 36;
    ctx.font = 'bold 10px Tahoma, "Segoe UI", sans-serif';
    for (const tag of opts.traitLabels) {
      const w = ctx.measureText(tag).width + 8;
      if (tx + w > cssW - 12) break;
      ctx.fillStyle = '#d4d0c8';
      ctx.fillRect(tx, ty - 10, w, 13);
      ctx.strokeStyle = '#666666';
      ctx.lineWidth = 1;
      ctx.strokeRect(tx, ty - 10, w, 13);
      ctx.fillStyle = '#111111';
      ctx.fillText(tag, tx + 4, ty);
      tx += w + 4;
    }
  }

  return metrics;
}

export function renderBeltCanvas(
  canvas: HTMLCanvasElement,
  items: { round: AmmoDesign; geom: ComputedGeometry }[],
  materialMap: Map<string, Material>,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 460;
  const cssH = canvas.clientHeight || 185;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = CANVAS_BG;
  ctx.fillRect(0, 0, cssW, cssH);

  if (items.length === 0) return;

  const zMin = Math.min(...items.map((it) => it.geom.bounds.zMin), 0);
  const zMax = Math.max(...items.map((it) => it.geom.bounds.zMax), 10);
  const rMax = Math.max(...items.map((it) => it.geom.bounds.rMax), 10);

  const spanZ = Math.max(10, zMax - zMin);
  const labelW = 115;
  const padRight = 14;
  const padY = 10;

  const availW = Math.max(80, cssW - labelW - padRight);
  const slotH = (cssH - padY * 2) / items.length;

  const scale = Math.min(availW / spanZ, (slotH * 0.78) / (rMax * 2));
  const drawW = spanZ * scale;
  const startX = labelW + (availW - drawW) / 2;

  const toX = (z: number) => startX + (zMax - z) * scale;

  if (items.length >= 2) {
    const linkZ = zMin + (0 - zMin) * 0.45;
    const linkX = toX(linkZ);
    ctx.save();
    ctx.fillStyle = '#9aa4aa';
    ctx.fillRect(linkX - 5, padY + slotH * 0.3, 10, slotH * (items.length - 1) + slotH * 0.4);
    ctx.strokeStyle = '#444444';
    ctx.strokeRect(linkX - 5, padY + slotH * 0.3, 10, slotH * (items.length - 1) + slotH * 0.4);
    ctx.restore();
  }

  ctx.font = '10px Tahoma, "Segoe UI", sans-serif';
  ctx.textAlign = 'left';

  for (let i = 0; i < items.length; i++) {
    const { round, geom } = items[i];
    const cy = padY + slotH * (i + 0.5);
    const toY = (r: number) => cy - r * scale;

    drawRoundAt(ctx, geom, materialMap, toX, toY);

    ctx.fillStyle = '#222222';
    const shortName = round.name.length > 16 ? `${round.name.slice(0, 15)}…` : round.name;
    ctx.fillText(`#${i + 1} ${shortName}`, 6, cy + 3);
  }
}
