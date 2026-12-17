import type {
  ComputedGeometry,
  ComputedShapedChargeLayer,
  ProfilePoint,
} from '../model/geometry';
import { VOID_MATERIAL_ID } from '../model/materials';
import type { AmmoDesign, HatchPattern, Material } from '../model/types';

export interface RenderOptions {
  zoom: number;
  showGrid: boolean;
  showDimensions: boolean;
  traitLabels: string[];
  datumLabel: string;
  tipLabel: string;
  breechLabel: string;
}

const CANVAS_BG = '#eef4f5';
const GRID_MINOR = '#dce6e8';
const GRID_MAJOR = '#c0cfd4';
const OUTLINE_COLOR = '#111111';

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
  if (points.length < 2) return;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(toX(points[0].z), toY(points[0].r));
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(toX(points[i].z), toY(points[i].r));
  }
  for (let i = points.length - 1; i >= 0; i--) {
    ctx.lineTo(toX(points[i].z), toY(-points[i].r));
  }
  ctx.closePath();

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
  // 1. Draw explosive charge body (Tail + Body, flat front at zMouth)
  drawSymmetricProfile(ctx, sc.chargeProfile, toX, toY, chargeFill, OUTLINE_COLOR, dashed);

  // 2. Clear interior hollow cone of liner to Void
  if (sc.linerVoidProfile.length >= 2) {
    drawSymmetricProfile(ctx, sc.linerVoidProfile, toX, toY, voidFill, null, false);
  }

  // 3. Draw liner wall as a single closed symmetric polygon
  const { linerOuterCurve, linerInnerCurve } = sc;
  if (linerOuterCurve.length < 2) return;

  ctx.save();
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

function drawRoundAt(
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

  // 1. Propulsion Stages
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

      // Central hollow grain bore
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

  // 2. Warhead Layers in array order (later overrides earlier)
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

  // 3. Outer warhead contour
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

export function renderAmmoCanvas(
  canvas: HTMLCanvasElement,
  _design: AmmoDesign,
  geom: ComputedGeometry,
  materialMap: Map<string, Material>,
  opts: RenderOptions,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 320;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = CANVAS_BG;
  ctx.fillRect(0, 0, cssW, cssH);

  const { zMin, zMax, rMax } = geom.bounds;
  const spanZ = Math.max(10, zMax - zMin);
  const spanR = Math.max(10, rMax * 2);

  const padLeft = 44;
  const padRight = 44;
  const padTop = 52;
  const padBottom = 64;
  const availW = Math.max(80, cssW - padLeft - padRight);
  const availH = Math.max(60, cssH - padTop - padBottom);

  const fitScale = Math.min(availW / spanZ, availH / spanR);
  const scale = fitScale * Math.max(0.25, Math.min(4, opts.zoom));

  const drawW = spanZ * scale;
  const startX = padLeft + (availW - drawW) / 2;
  const centerY = padTop + availH / 2;

  const toX = (z: number) => startX + (zMax - z) * scale;
  const toY = (r: number) => centerY - r * scale;

  // Grid
  if (opts.showGrid) {
    const step = chooseGridStep(scale);
    const minorStep = step / 2;

    ctx.lineWidth = 1;
    const zStart = Math.floor((zMin - 200) / minorStep) * minorStep;
    const zEnd = Math.ceil((zMax + 200) / minorStep) * minorStep;
    for (let z = zStart; z <= zEnd; z += minorStep) {
      const x = Math.round(toX(z)) + 0.5;
      if (x < 0 || x > cssW) continue;
      ctx.strokeStyle = Math.abs(z % step) < 1e-6 ? GRID_MAJOR : GRID_MINOR;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, cssH);
      ctx.stroke();
    }

    const rLimit = Math.ceil(cssH / 2 / scale / minorStep) * minorStep;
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

  // Orientation & Dimensions
  ctx.font = '11px Tahoma, "Segoe UI", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#55666c';
  ctx.fillText(`◀ ${opts.tipLabel}`, 10, 16);
  ctx.textAlign = 'right';
  ctx.fillText(`${opts.breechLabel} ▶`, cssW - 10, 16);

  if (opts.showDimensions) {
    const xTip = toX(zMax);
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

    ctx.fillStyle = '#a02020';
    ctx.fillText(opts.datumLabel, datumX, cssH - padBottom + 28);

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
  const cssH = canvas.clientHeight || 190;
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

  // Draw subtle belt link rails vertically across the propulsion zone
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
