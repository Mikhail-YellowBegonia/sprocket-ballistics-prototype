import {
  clamp,
  headShapeToPower,
  toIntMm,
  toSignedIntMm,
  type ComputedGeometry,
} from '../model/geometry';
import type { SelectionTarget } from '../model/selection';
import type { AmmoDesign } from '../model/types';

export interface LinearDimItem {
  kind: 'linear-h';
  id: string;
  field: string;
  label: string;
  x1: number;
  x2: number;
  y: number;
  /** Extension line origin y on the part (top or bottom edge) */
  extY1: number;
  extY2: number;
}

export interface DiameterDimItem {
  kind: 'diameter-v';
  id: string;
  field: string;
  label: string;
  x: number;
  yTop: number;
  yBot: number;
  /** If diameter is too small on screen, place pill outside below yBot */
  detached: boolean;
}

export interface CalloutDimItem {
  kind: 'callout';
  id: string;
  field: string;
  label: string;
  /** Anchor point on the geometry */
  ax: number;
  ay: number;
  /** Elbow / label position */
  lx: number;
  ly: number;
  align: 'left' | 'right' | 'center';
  /** Visual cue when degraded from a short/zero linear dimension */
  degraded?: boolean;
}

export type BlueprintDimension = LinearDimItem | DiameterDimItem | CalloutDimItem;

const MIN_INLINE_PX = 36;
const MIN_DIAM_PX = 28;

const DIM_COLOR = '#b52a1c';
const DIM_EXT_COLOR = 'rgba(181, 42, 28, 0.42)';
const DIM_DEGRADED_COLOR = '#9e4718';
const DIM_BG = 'rgba(238, 244, 245, 0.92)';

export interface DimensionTransform {
  toX: (z: number) => number;
  toY: (r: number) => number;
  scale: number;
}

/**
 * Computes deterministic, non-overlapping blueprint dimensions for a single selected object.
 * Pure read-only layout descriptor (Phase A); designed so Phase B can hit-test & drag each item.
 */
export function buildBlueprintDimensions(
  design: AmmoDesign,
  geom: ComputedGeometry,
  target: SelectionTarget,
  xf: DimensionTransform,
): BlueprintDimension[] {
  const dims: BlueprintDimension[] = [];
  const { toX, toY } = xf;

  // Compute global outer envelope Y so top/bottom lanes never cut across the round silhouette
  const envTopY = toY(geom.bounds.rMax);
  const envBotY = toY(-geom.bounds.rMax);
  const topLane1 = envTopY - 22;
  const topLane2 = envTopY - 46;
  const botLane1 = envBotY + 24;

  if (target.kind === 'layer') {
    const layer = design.layers[target.index];
    if (!layer || !layer.enabled) return dims;

    const z0 = toSignedIntMm(layer.start);
    const tailL = toIntMm(layer.tail.length, 0);
    const bodyL = toIntMm(layer.body.length, layer.kind === 'shaped_charge' ? 1 : 0);
    const bodyD = toIntMm(layer.body.diameter, layer.kind === 'shaped_charge' ? 4 : 0);
    const R = bodyD / 2;

    const z1 = z0 + tailL;
    const z2 = z1 + bodyL;
    const headL = layer.kind === 'solid' ? toIntMm(layer.head.length, 0) : 0;
    const z3 = z2 + headL;

    const x0 = toX(z0);
    const x1 = toX(z1);
    const x2 = toX(z2);
    const x3 = toX(z3);

    const yTopPart = toY(R);
    const yBotPart = toY(-R);

    // 1. Top Lane 1: Tail L
    if (Math.abs(x0 - x1) >= MIN_INLINE_PX && tailL > 0) {
      dims.push({
        kind: 'linear-h',
        id: 'tail.length',
        field: 'tail.length',
        label: `T ${tailL}`,
        x1: x1,
        x2: x0,
        y: topLane1,
        extY1: yTopPart,
        extY2: toY(R * clamp(layer.tail.shape, 0.6, 1)),
      });
    } else {
      dims.push({
        kind: 'callout',
        id: 'tail.length',
        field: 'tail.length',
        label: `Tail: ${tailL}`,
        ax: x0,
        ay: toY(R * clamp(layer.tail.shape, 0.6, 1)),
        lx: x0 + 20,
        ly: topLane1,
        align: 'left',
        degraded: true,
      });
    }

    // 2. Top Lane 1: Body L
    if (Math.abs(x1 - x2) >= MIN_INLINE_PX && bodyL > 0) {
      dims.push({
        kind: 'linear-h',
        id: 'body.length',
        field: 'body.length',
        label: `Body ${bodyL}`,
        x1: x2,
        x2: x1,
        y: topLane1,
        extY1: yTopPart,
        extY2: yTopPart,
      });
    } else {
      dims.push({
        kind: 'callout',
        id: 'body.length',
        field: 'body.length',
        label: `Body: ${bodyL}`,
        ax: (x1 + x2) / 2,
        ay: yTopPart,
        lx: (x1 + x2) / 2,
        ly: topLane1,
        align: 'center',
        degraded: true,
      });
    }

    // 3. Top Lane 1: Head L (Solid only)
    if (layer.kind === 'solid') {
      if (Math.abs(x2 - x3) >= MIN_INLINE_PX && headL > 0) {
        dims.push({
          kind: 'linear-h',
          id: 'head.length',
          field: 'head.length',
          label: `Head ${headL}`,
          x1: x3,
          x2: x2,
          y: topLane1,
          extY1: toY(0),
          extY2: yTopPart,
        });
      } else {
        dims.push({
          kind: 'callout',
          id: 'head.length',
          field: 'head.length',
          label: `Head: ${headL}`,
          ax: x3,
          ay: headL > 0 ? toY(0) : yTopPart,
          lx: x3 - 20,
          ly: topLane1,
          align: 'right',
          degraded: true,
        });
      }
    }

    // 4. Top Lane 2: Start offset from z = 0 datum
    const xDatum = toX(0);
    if (Math.abs(xDatum - x0) >= MIN_INLINE_PX && z0 !== 0) {
      dims.push({
        kind: 'linear-h',
        id: 'start',
        field: 'start',
        label: `Start ${z0}`,
        x1: Math.min(x0, xDatum),
        x2: Math.max(x0, xDatum),
        y: topLane2,
        extY1: topLane1,
        extY2: envTopY,
      });
    } else {
      dims.push({
        kind: 'callout',
        id: 'start',
        field: 'start',
        label: `Start: ${z0}`,
        ax: x0,
        ay: topLane1 - 4,
        lx: x0,
        ly: topLane2,
        align: 'center',
        degraded: true,
      });
    }

    // 5. Radial Diameter Ø (at body midpoint)
    if (bodyD > 0) {
      const xMid = (x1 + x2) / 2;
      dims.push({
        kind: 'diameter-v',
        id: 'body.diameter',
        field: 'body.diameter',
        label: `Ø ${bodyD}`,
        x: xMid,
        yTop: yTopPart,
        yBot: yBotPart,
        detached: Math.abs(yBotPart - yTopPart) < MIN_DIAM_PX,
      });
    }

    // 6. Tail k callout (Lower-Right quadrant, when tailL > 0)
    if (tailL > 0) {
      const k = clamp(layer.tail.shape, 0.6, 1);
      const rMid = R * (k + (1 - k) * 0.5);
      const ax = toX(z0 + tailL * 0.5);
      const ay = toY(-rMid);
      dims.push({
        kind: 'callout',
        id: 'tail.shape',
        field: 'tail.shape',
        label: `k = ${k.toFixed(2)}`,
        ax,
        ay,
        lx: ax + 24,
        ly: Math.max(ay + 18, botLane1),
        align: 'left',
      });
    }

    // 7. Solid Head s callout (Lower-Left quadrant, when headL > 0)
    if (layer.kind === 'solid' && headL > 0) {
      const s = clamp(layer.head.shape, 0, 1);
      const p = headShapeToPower(s);
      const u = 0.48;
      const rAt = R * (1 - Math.pow(u, p));
      const ax = toX(z2 + headL * u);
      const ay = toY(-rAt);
      dims.push({
        kind: 'callout',
        id: 'head.shape',
        field: 'head.shape',
        label: `s = ${s.toFixed(2)}`,
        ax,
        ay,
        lx: ax - 24,
        ly: Math.max(ay + 18, botLane1),
        align: 'right',
      });
    }

    // 8. ShapedCharge Liner Depth (Bottom Lane 1) + Liner n/Thick callout (Upper-Left)
    if (layer.kind === 'shaped_charge') {
      const sc = geom.warheadLayers.find(
        (w) => w.kind === 'shaped_charge' && w.layerIndex === target.index,
      );
      if (sc && sc.kind === 'shaped_charge') {
        const xMouth = toX(sc.zMouth);
        const xApex = toX(sc.zApex);

        if (Math.abs(xApex - xMouth) >= MIN_INLINE_PX) {
          dims.push({
            kind: 'linear-h',
            id: 'linerDepth',
            field: 'linerDepth',
            label: `Liner Depth ${sc.clampedDepth}`,
            x1: xMouth,
            x2: xApex,
            y: botLane1,
            extY1: yBotPart,
            extY2: toY(0),
          });
        } else {
          dims.push({
            kind: 'callout',
            id: 'linerDepth',
            field: 'linerDepth',
            label: `Depth: ${sc.clampedDepth}`,
            ax: (xMouth + xApex) / 2,
            ay: toY(0),
            lx: xMouth - 18,
            ly: botLane1,
            align: 'right',
            degraded: true,
          });
        }

        // Liner curve callout (Upper-Left: ShapedCharge has no Head so space is open)
        const midPt = sc.linerOuterCurve[Math.floor(sc.linerOuterCurve.length * 0.55)];
        if (midPt) {
          const ax = toX(midPt.z);
          const ay = toY(midPt.r);
          dims.push({
            kind: 'callout',
            id: 'linerShape',
            field: 'linerShape',
            label: `n = ${layer.linerShape.toFixed(2)} · t = ${sc.clampedThickness}`,
            ax,
            ay,
            lx: xMouth - 22,
            ly: topLane1,
            align: 'right',
          });
        }
      }
    }
  } else {
    // Propulsion Stage dimensions
    const ps = geom.propulsionStages.find((s) => s.index === target.index);
    if (!ps || ps.radius <= 0) return dims;

    const xFront = toX(ps.zFront);
    const xRear = toX(ps.zRear);
    const yTopPart = toY(ps.radius);
    const yBotPart = toY(-ps.radius);
    const len = toIntMm(ps.stage.length, 1);
    const diam = toIntMm(ps.stage.diameter, 1);

    // Stage Length on Top Lane 1
    if (Math.abs(xRear - xFront) >= MIN_INLINE_PX) {
      dims.push({
        kind: 'linear-h',
        id: 'length',
        field: 'length',
        label: `Len ${len}`,
        x1: xFront,
        x2: xRear,
        y: topLane1,
        extY1: yTopPart,
        extY2: yTopPart,
      });
    } else {
      dims.push({
        kind: 'callout',
        id: 'length',
        field: 'length',
        label: `Len: ${len}`,
        ax: (xFront + xRear) / 2,
        ay: yTopPart,
        lx: (xFront + xRear) / 2,
        ly: topLane1,
        align: 'center',
        degraded: true,
      });
    }

    // Stage Diameter Ø
    const xMid = (xFront + xRear) / 2;
    dims.push({
      kind: 'diameter-v',
      id: 'diameter',
      field: 'diameter',
      label: `Ø ${diam}`,
      x: xMid,
      yTop: yTopPart,
      yBot: yBotPart,
      detached: Math.abs(yBotPart - yTopPart) < MIN_DIAM_PX,
    });

    // Optional BurnTime callout for Rocket (Bottom Lane 1)
    if (ps.stage.type === 'rocket') {
      dims.push({
        kind: 'callout',
        id: 'burnTime',
        field: 'burnTime',
        label: `Burn ${(ps.stage.burnTime ?? 1.0).toFixed(2)}s`,
        ax: xMid,
        ay: yBotPart,
        lx: xMid + 18,
        ly: botLane1,
        align: 'left',
      });
    }
  }

  return dims;
}

function drawTick(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.beginPath();
  ctx.moveTo(x - 3, y + 3);
  ctx.lineTo(x + 3, y - 3);
  ctx.stroke();
}

function drawLabelPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  align: 'left' | 'right' | 'center',
  color: string,
  degraded = false,
): void {
  ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const metrics = ctx.measureText(text);
  const padX = 4;
  const w = metrics.width + padX * 2;
  const h = 14;

  let bx = x - w / 2;
  if (align === 'left') bx = x;
  else if (align === 'right') bx = x - w;
  const by = y - h / 2;

  ctx.fillStyle = DIM_BG;
  ctx.fillRect(bx, by, w, h);
  ctx.strokeStyle = degraded ? DIM_DEGRADED_COLOR : 'rgba(181, 42, 28, 0.55)';
  ctx.lineWidth = 1;
  ctx.strokeRect(bx + 0.5, by + 0.5, w - 1, h - 1);

  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, bx + w / 2, by + h / 2 + 0.5);
}

export function drawBlueprintDimensions(
  ctx: CanvasRenderingContext2D,
  dims: BlueprintDimension[],
): void {
  if (dims.length === 0) return;

  ctx.save();
  ctx.textBaseline = 'middle';

  for (const d of dims) {
    if (d.kind === 'linear-h') {
      const y = Math.round(d.y) + 0.5;
      const x1 = Math.round(d.x1) + 0.5;
      const x2 = Math.round(d.x2) + 0.5;

      // Extension lines
      ctx.strokeStyle = DIM_EXT_COLOR;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x1, d.extY1);
      ctx.lineTo(x1, y + (d.extY1 > y ? -4 : 4));
      ctx.moveTo(x2, d.extY2);
      ctx.lineTo(x2, y + (d.extY2 > y ? -4 : 4));
      ctx.stroke();

      // Main dimension line + architectural ticks
      ctx.strokeStyle = DIM_COLOR;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x1, y);
      ctx.lineTo(x2, y);
      ctx.stroke();
      drawTick(ctx, x1, y);
      drawTick(ctx, x2, y);

      // Endpoint handle dots (previewing Phase B draggable endpoints)
      ctx.fillStyle = DIM_COLOR;
      ctx.fillRect(x1 - 2, y - 2, 4, 4);
      ctx.fillRect(x2 - 2, y - 2, 4, 4);

      drawLabelPill(ctx, d.label, (x1 + x2) / 2, y, 'center', DIM_COLOR);
    } else if (d.kind === 'diameter-v') {
      const x = Math.round(d.x) + 0.5;
      const yTop = Math.round(d.yTop) + 0.5;
      const yBot = Math.round(d.yBot) + 0.5;

      ctx.strokeStyle = DIM_COLOR;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, yTop);
      ctx.lineTo(x, yBot);
      // Small horizontal caps at top & bottom
      ctx.moveTo(x - 4, yTop);
      ctx.lineTo(x + 4, yTop);
      ctx.moveTo(x - 4, yBot);
      ctx.lineTo(x + 4, yBot);
      ctx.stroke();

      // Endpoint handle dots
      ctx.fillStyle = DIM_COLOR;
      ctx.fillRect(x - 2, yTop - 2, 4, 4);
      ctx.fillRect(x - 2, yBot - 2, 4, 4);

      if (d.detached) {
        ctx.strokeStyle = DIM_EXT_COLOR;
        ctx.beginPath();
        ctx.moveTo(x, yBot);
        ctx.lineTo(x, yBot + 16);
        ctx.stroke();
        drawLabelPill(ctx, d.label, x, yBot + 18, 'center', DIM_COLOR, true);
      } else {
        drawLabelPill(ctx, d.label, x, (yTop + yBot) / 2, 'center', DIM_COLOR);
      }
    } else {
      // Callout leader
      const color = d.degraded ? DIM_DEGRADED_COLOR : DIM_COLOR;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(d.ax, d.ay);
      ctx.lineTo(d.lx, d.ly);
      ctx.stroke();

      // Small anchor dot
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(d.ax, d.ay, 2, 0, Math.PI * 2);
      ctx.fill();

      drawLabelPill(ctx, d.label, d.lx, d.ly, d.align, color, d.degraded);
    }
  }

  ctx.restore();
}
