import type { ComputedGeometry, ProfilePoint } from '../model/geometry';
import type { AmmoDesign, HatchPattern, Material } from '../model/types';

export interface RenderOptions {
  zoom: number; // multiplier on fit scale (1 = fit)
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
  stroke = true,
): void {
  if (points.length < 2) return;

  ctx.beginPath();
  // Upper half
  ctx.moveTo(toX(points[0].z), toY(points[0].r));
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(toX(points[i].z), toY(points[i].r));
  }
  // Lower half (mirrored)
  for (let i = points.length - 1; i >= 0; i--) {
    ctx.lineTo(toX(points[i].z), toY(-points[i].r));
  }
  ctx.closePath();

  ctx.fillStyle = fillStyle;
  ctx.fill();

  if (stroke) {
    ctx.strokeStyle = OUTLINE_COLOR;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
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

export function renderAmmoCanvas(
  canvas: HTMLCanvasElement,
  design: AmmoDesign,
  geom: ComputedGeometry,
  materialMap: Map<string, Material>,
  opts: RenderOptions,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 340;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Clear background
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

  // Center the round in the available region; Tip (+z) on LEFT, Breech (-z) on RIGHT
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
    // Vertical grid lines anchored at z = 0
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

    // Horizontal grid lines anchored at r = 0
    const rLimit = Math.ceil((cssH / 2 / scale) / minorStep) * minorStep;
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

  // Centerline (r = 0)
  ctx.save();
  ctx.strokeStyle = '#6b848c';
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(12, Math.round(centerY) + 0.5);
  ctx.lineTo(cssW - 12, Math.round(centerY) + 0.5);
  ctx.stroke();
  ctx.restore();

  const getMat = (id: string): Material =>
    materialMap.get(id) ?? {
      id,
      name: id,
      density: 0,
      strength: 0,
      ductility: 0,
      tntEquivalent: 0,
      detonationVelocity: 0,
      insensitivity: 1,
      color: '#cccccc',
      hatch: 'solid',
    };

  // Track materials used for legend
  const usedMaterials = new Map<string, Material>();
  const registerMat = (id: string): Material => {
    const m = getMat(id);
    usedMaterials.set(m.id, m);
    return m;
  };

  // 1. Draw Propulsion Stages (behind warhead so seated base overlaps naturally)
  for (const ps of geom.propulsionStages) {
    if (ps.radius <= 0 || ps.zFront <= ps.zRear) continue;
    const mat = registerMat(ps.stage.material);
    const fill = createFillStyle(ctx, mat.color, mat.hatch);

    if (ps.renderMode === 'cased' && ps.casedProfile) {
      drawSymmetricProfile(ctx, ps.casedProfile, toX, toY, fill, true);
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

      // Outer rocket body
      ctx.fillStyle = fill;
      ctx.fillRect(x1, y1, rectW, rectH);
      ctx.strokeStyle = OUTLINE_COLOR;
      ctx.lineWidth = 1;
      ctx.strokeRect(x1, y1, rectW, rectH);

      // Central hollow grain bore (empty core)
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

  // 2. Draw Warhead Layers in override order: Shell -> Core -> Filling
  const { shell, core, filling } = design.warhead;

  if (shell.enabled && geom.warheadProfiles.shell.length > 0) {
    const mat = registerMat(shell.material);
    drawSymmetricProfile(
      ctx,
      geom.warheadProfiles.shell,
      toX,
      toY,
      createFillStyle(ctx, mat.color, mat.hatch),
      true,
    );
  }

  if (core.enabled && geom.warheadProfiles.core.length > 0) {
    const mat = registerMat(core.material);
    drawSymmetricProfile(
      ctx,
      geom.warheadProfiles.core,
      toX,
      toY,
      createFillStyle(ctx, mat.color, mat.hatch),
      true,
    );
  }

  if (filling.enabled && geom.warheadProfiles.filling.length > 0) {
    const mat = registerMat(filling.material);
    drawSymmetricProfile(
      ctx,
      geom.warheadProfiles.filling,
      toX,
      toY,
      createFillStyle(ctx, mat.color, mat.hatch),
      true,
    );
  }

  // 3. Stroke crisp outer warhead contour
  const contour = geom.warheadProfiles.outerContour;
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

  // 4. Datum line at z = 0 (Warhead Base)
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

  // 5. Dimensions & annotations
  ctx.font = '11px Tahoma, "Segoe UI", sans-serif';
  ctx.fillStyle = '#222222';

  // Orientation indicators
  ctx.textAlign = 'left';
  ctx.fillStyle = '#55666c';
  ctx.fillText(`◀ ${opts.tipLabel}`, 10, 16);
  ctx.textAlign = 'right';
  ctx.fillText(`${opts.breechLabel} ▶`, cssW - 10, 16);

  if (opts.showDimensions) {
    const xTip = toX(zMax);
    const xBreech = toX(zMin);

    // Top overall length bar
    const dimY = 30;
    ctx.strokeStyle = '#222222';
    ctx.fillStyle = '#111111';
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
    const totalText = `${geom.summary.totalLength.toFixed(1)} mm`;
    const textW = ctx.measureText(totalText).width + 8;
    const midX = (xTip + xBreech) / 2;
    ctx.fillStyle = CANVAS_BG;
    ctx.fillRect(midX - textW / 2, dimY - 7, textW, 13);
    ctx.fillStyle = '#111111';
    ctx.fillText(totalText, midX, dimY + 4);

    // Datum label
    ctx.fillStyle = '#a02020';
    ctx.textAlign = 'center';
    ctx.fillText(opts.datumLabel, datumX, cssH - padBottom + 28);

    // Scale indicator bottom-right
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
    ctx.textAlign = 'center';
    ctx.fillText(`${gridStep} mm`, barX + barPx / 2, barY - 4);
  }

  // 6. Material Legend (top-left below orientation label)
  let legX = 10;
  const legY = cssH - 18;
  ctx.textAlign = 'left';
  ctx.font = '10px Tahoma, "Segoe UI", sans-serif';
  for (const mat of usedMaterials.values()) {
    const label = mat.name;
    const itemW = 14 + ctx.measureText(label).width + 10;
    if (legX + itemW > cssW - 120) break;

    ctx.fillStyle = createFillStyle(ctx, mat.color, mat.hatch);
    ctx.fillRect(legX, legY - 8, 10, 10);
    ctx.strokeStyle = '#222222';
    ctx.lineWidth = 1;
    ctx.strokeRect(legX, legY - 8, 10, 10);

    ctx.fillStyle = '#222222';
    ctx.fillText(label, legX + 14, legY + 1);
    legX += itemW;
  }

  // 7. Trait tags strip (bottom-left above legend)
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
