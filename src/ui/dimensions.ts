import {
  clamp,
  headShapeToPower,
  toIntMm,
  toSignedIntMm,
  type ComputedGeometry,
} from '../model/geometry';
import type { SelectionTarget } from '../model/selection';
import type { AmmoDesign, Material } from '../model/types';

export interface HitBoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface DimBase {
  id: string;
  field: string;
  /** Human-readable full label for tooltip/status bar */
  tooltip: string;
  /** Primary displayed value text (e.g. "105", "Ø75", "0.45", "Hardened Steel") */
  valueText: string;
  /** Optional small prefix/sub-label (e.g. "Tail", "Head", "s", "n", "t") */
  subLabel?: string;
  /** Drag mode for Phase B */
  controlMode: 'scrub-int' | 'scrub-float' | 'move-z' | 'material';
  /** Computed during layout/draw for hit-testing & ┌ ┐ └ ┘ hover brackets */
  hitRect: HitBoxRect;
}

export interface LinearDimItem extends DimBase {
  kind: 'linear-h';
  x1: number;
  x2: number;
  y: number;
  extY1: number;
  extY2: number;
}

export interface DiameterDimItem extends DimBase {
  kind: 'diameter-v';
  x: number;
  yTop: number;
  yBot: number;
  detached: boolean;
}

export interface CalloutDimItem extends DimBase {
  kind: 'callout';
  /** Arrowhead tip on geometry */
  ax: number;
  ay: number;
  /** Elbow bend point (end of diagonal segment) */
  ex: number;
  ey: number;
  /** End of horizontal landing shoulder */
  lx: number;
  ly: number;
  align: 'left' | 'right';
  degraded?: boolean;
}

export interface MaterialDimItem extends DimBase {
  kind: 'material';
  /** Position of the material text */
  x: number;
  y: number;
  align: 'left' | 'right' | 'center';
  /** Optional anchor point on part for subtle leader on hover */
  ax?: number;
  ay?: number;
}

export type BlueprintDimension =
  | LinearDimItem
  | DiameterDimItem
  | CalloutDimItem
  | MaterialDimItem;

export interface DimensionTransform {
  toX: (z: number) => number;
  toY: (r: number) => number;
  scale: number;
}

export interface DimensionRenderState {
  hoverDimId: string | null;
  activeDimId: string | null;
}

const MIN_INLINE_PX = 42;
const MIN_DIAM_PX = 30;
const LANDING_LEN = 18;
const HIT_INFLATE_X = 6;
const HIT_INFLATE_Y = 4;

const DIM_COLOR = '#a8261a';
const DIM_EXT_COLOR = 'rgba(168, 38, 26, 0.36)';
const DIM_ACTIVE_COLOR = '#e63b10';
const DIM_SUB_COLOR = 'rgba(130, 35, 25, 0.78)';
const DIM_MAT_COLOR = '#22333b';
const CANVAS_BG = '#eef4f5';

function emptyRect(): HitBoxRect {
  return { x: 0, y: 0, w: 0, h: 0 };
}

function makeCallout(
  id: string,
  field: string,
  tooltip: string,
  valueText: string,
  subLabel: string | undefined,
  controlMode: DimBase['controlMode'],
  ax: number,
  ay: number,
  ex: number,
  ey: number,
  dir: 'left' | 'right',
  degraded = false,
): CalloutDimItem {
  const lx = dir === 'right' ? ex + LANDING_LEN : ex - LANDING_LEN;
  return {
    kind: 'callout',
    id,
    field,
    tooltip,
    valueText,
    subLabel,
    controlMode,
    ax,
    ay,
    ex,
    ey,
    lx,
    ly: ey,
    align: dir === 'right' ? 'left' : 'right',
    degraded,
    hitRect: emptyRect(),
  };
}

/**
 * Computes deterministic, non-overlapping mechanical drafting dimensions
 * for a single selected object, including frameless material labels.
 */
export function buildBlueprintDimensions(
  design: AmmoDesign,
  geom: ComputedGeometry,
  target: SelectionTarget,
  xf: DimensionTransform,
  materialMap: Map<string, Material>,
): BlueprintDimension[] {
  const dims: BlueprintDimension[] = [];
  const { toX, toY } = xf;

  const matName = (id: string) => materialMap.get(id)?.name ?? id;

  const envTopY = toY(geom.bounds.rMax);
  const envBotY = toY(-geom.bounds.rMax);
  const topLane1 = envTopY - 22;
  const topLane2 = envTopY - 46;
  const botLane1 = envBotY + 24;
  const botLane2 = envBotY + 46;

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
    const tailEdgeY = toY(R * clamp(layer.tail.shape, 0.6, 1));
    if (Math.abs(x0 - x1) >= MIN_INLINE_PX && tailL > 0) {
      dims.push({
        kind: 'linear-h',
        id: 'tail.length',
        field: 'tail.length',
        tooltip: 'Tail Length (mm)',
        valueText: String(tailL),
        controlMode: 'scrub-int',
        x1,
        x2: x0,
        y: topLane1,
        extY1: yTopPart,
        extY2: tailEdgeY,
        hitRect: emptyRect(),
      });
    } else {
      dims.push(
        makeCallout(
          'tail.length',
          'tail.length',
          'Tail Length (mm)',
          String(tailL),
          'Tail',
          'scrub-int',
          x0,
          tailEdgeY,
          x0 + 16,
          topLane1,
          'right',
          true,
        ),
      );
    }

    // 2. Top Lane 1: Body L
    if (Math.abs(x1 - x2) >= MIN_INLINE_PX && bodyL > 0) {
      dims.push({
        kind: 'linear-h',
        id: 'body.length',
        field: 'body.length',
        tooltip: 'Body Length (mm)',
        valueText: String(bodyL),
        controlMode: 'scrub-int',
        x1: x2,
        x2: x1,
        y: topLane1,
        extY1: yTopPart,
        extY2: yTopPart,
        hitRect: emptyRect(),
      });
    } else {
      dims.push(
        makeCallout(
          'body.length',
          'body.length',
          'Body Length (mm)',
          String(bodyL),
          'Body',
          'scrub-int',
          (x1 + x2) / 2,
          yTopPart,
          (x1 + x2) / 2 + 12,
          topLane1,
          'right',
          true,
        ),
      );
    }

    // 3. Top Lane 1: Head L (Solid only)
    if (layer.kind === 'solid') {
      if (Math.abs(x2 - x3) >= MIN_INLINE_PX && headL > 0) {
        dims.push({
          kind: 'linear-h',
          id: 'head.length',
          field: 'head.length',
          tooltip: 'Head Length (mm)',
          valueText: String(headL),
          controlMode: 'scrub-int',
          x1: x3,
          x2,
          y: topLane1,
          extY1: toY(0),
          extY2: yTopPart,
          hitRect: emptyRect(),
        });
      } else {
        dims.push(
          makeCallout(
            'head.length',
            'head.length',
            'Head Length (mm)',
            String(headL),
            'Head',
            'scrub-int',
            x3,
            headL > 0 ? toY(0) : yTopPart,
            x3 - 16,
            topLane1,
            'left',
            true,
          ),
        );
      }
    }

    // 4. Top Lane 2: Start offset from z = 0 datum
    const xDatum = toX(0);
    if (Math.abs(xDatum - x0) >= MIN_INLINE_PX && z0 !== 0) {
      dims.push({
        kind: 'linear-h',
        id: 'start',
        field: 'start',
        tooltip: 'Start Offset from z=0 (mm)',
        valueText: String(z0),
        subLabel: 'Start',
        controlMode: 'move-z',
        x1: Math.min(x0, xDatum),
        x2: Math.max(x0, xDatum),
        y: topLane2,
        extY1: topLane1,
        extY2: envTopY,
        hitRect: emptyRect(),
      });
    } else {
      dims.push(
        makeCallout(
          'start',
          'start',
          'Start Offset from z=0 (mm)',
          String(z0),
          'Start',
          'move-z',
          x0,
          topLane1 - 4,
          x0 + 14,
          topLane2,
          'right',
          true,
        ),
      );
    }

    // 5. Radial Diameter Ø (at body midpoint)
    const xMid = (x1 + x2) / 2;
    if (bodyD > 0) {
      dims.push({
        kind: 'diameter-v',
        id: 'body.diameter',
        field: 'body.diameter',
        tooltip: 'Body Diameter (mm)',
        valueText: `Ø${bodyD}`,
        controlMode: 'scrub-int',
        x: xMid,
        yTop: yTopPart,
        yBot: yBotPart,
        detached: Math.abs(yBotPart - yTopPart) < MIN_DIAM_PX,
        hitRect: emptyRect(),
      });
    }

    // 6. Tail k callout (Lower-Right, when tailL > 0)
    if (tailL > 0) {
      const k = clamp(layer.tail.shape, 0.6, 1);
      const rMid = R * (k + (1 - k) * 0.5);
      const ax = toX(z0 + tailL * 0.5);
      const ay = toY(-rMid);
      dims.push(
        makeCallout(
          'tail.shape',
          'tail.shape',
          'Tail Taper Ratio k (0.60–1.00)',
          k.toFixed(2),
          'k',
          'scrub-float',
          ax,
          ay,
          ax + 18,
          Math.max(ay + 18, botLane1),
          'right',
        ),
      );
    }

    // 7. Solid Head s callout (Lower-Left, when headL > 0)
    if (layer.kind === 'solid' && headL > 0) {
      const s = clamp(layer.head.shape, 0, 1);
      const p = headShapeToPower(s);
      const u = 0.48;
      const rAt = R * (1 - Math.pow(u, p));
      const ax = toX(z2 + headL * u);
      const ay = toY(-rAt);
      dims.push(
        makeCallout(
          'head.shape',
          'head.shape',
          'Head Power Shape s (0.00–1.00)',
          s.toFixed(2),
          's',
          'scrub-float',
          ax,
          ay,
          ax - 18,
          Math.max(ay + 18, botLane1),
          'left',
        ),
      );
    }

    // 8. ShapedCharge Liner Depth + Parallel Stacked Liner n & t callouts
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
            tooltip: 'Liner Depth (mm)',
            valueText: String(sc.clampedDepth),
            subLabel: 'Depth',
            controlMode: 'scrub-int',
            x1: xMouth,
            x2: xApex,
            y: botLane1,
            extY1: yBotPart,
            extY2: toY(0),
            hitRect: emptyRect(),
          });
        } else {
          dims.push(
            makeCallout(
              'linerDepth',
              'linerDepth',
              'Liner Depth (mm)',
              String(sc.clampedDepth),
              'Depth',
              'scrub-int',
              (xMouth + xApex) / 2,
              toY(0),
              xMouth - 14,
              botLane1,
              'left',
              true,
            ),
          );
        }

        // Parallel stacked callouts on Upper-Left (guaranteed non-intersecting!)
        const upperPt = sc.linerOuterCurve[Math.floor(sc.linerOuterCurve.length * 0.65)];
        const lowerPt = sc.linerOuterCurve[Math.floor(sc.linerOuterCurve.length * 0.38)];
        const stackX = xMouth - 18;
        if (upperPt) {
          dims.push(
            makeCallout(
              'linerShape',
              'linerShape',
              'Liner Superellipse n (0.40–2.50)',
              layer.linerShape.toFixed(2),
              'n',
              'scrub-float',
              toX(upperPt.z),
              toY(upperPt.r),
              stackX,
              topLane1,
              'left',
            ),
          );
        }
        if (lowerPt) {
          dims.push(
            makeCallout(
              'linerThickness',
              'linerThickness',
              'Liner Wall Thickness (mm)',
              String(sc.clampedThickness),
              't',
              'scrub-int',
              toX(lowerPt.z),
              toY(lowerPt.r),
              stackX,
              topLane1 + 18,
              'left',
            ),
          );
        }
      }

      // Material callouts for ShapedCharge (stacked cleanly on Bottom Lane 2)
      dims.push({
        kind: 'material',
        id: 'chargeMaterial',
        field: 'chargeMaterial',
        tooltip: 'Charge Material',
        valueText: matName(layer.chargeMaterial),
        subLabel: 'Charge',
        controlMode: 'material',
        x: xMid,
        y: botLane2,
        align: 'center',
        hitRect: emptyRect(),
      });
      dims.push({
        kind: 'material',
        id: 'linerMaterial',
        field: 'linerMaterial',
        tooltip: 'Liner Material',
        valueText: matName(layer.linerMaterial),
        subLabel: 'Liner',
        controlMode: 'material',
        x: x2 - 20,
        y: topLane2,
        align: 'right',
        hitRect: emptyRect(),
      });
    } else {
      // Solid Material callout (Bottom Lane 1/2 open center)
      dims.push({
        kind: 'material',
        id: 'material',
        field: 'material',
        tooltip: 'Layer Material',
        valueText: matName(layer.material),
        controlMode: 'material',
        x: xMid,
        y: botLane2,
        align: 'center',
        hitRect: emptyRect(),
      });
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
    const xMid = (xFront + xRear) / 2;

    if (Math.abs(xRear - xFront) >= MIN_INLINE_PX) {
      dims.push({
        kind: 'linear-h',
        id: 'length',
        field: 'length',
        tooltip: 'Stage Length (mm)',
        valueText: String(len),
        controlMode: 'scrub-int',
        x1: xFront,
        x2: xRear,
        y: topLane1,
        extY1: yTopPart,
        extY2: yTopPart,
        hitRect: emptyRect(),
      });
    } else {
      dims.push(
        makeCallout(
          'length',
          'length',
          'Stage Length (mm)',
          String(len),
          'Len',
          'scrub-int',
          xMid,
          yTopPart,
          xMid + 14,
          topLane1,
          'right',
          true,
        ),
      );
    }

    dims.push({
      kind: 'diameter-v',
      id: 'diameter',
      field: 'diameter',
      tooltip: 'Stage Diameter (mm)',
      valueText: `Ø${diam}`,
      controlMode: 'scrub-int',
      x: xMid,
      yTop: yTopPart,
      yBot: yBotPart,
      detached: Math.abs(yBotPart - yTopPart) < MIN_DIAM_PX,
      hitRect: emptyRect(),
    });

    if (ps.stage.type === 'rocket') {
      dims.push(
        makeCallout(
          'burnTime',
          'burnTime',
          'Rocket Burn Time (s)',
          `${(ps.stage.burnTime ?? 1.0).toFixed(2)}s`,
          'Burn',
          'scrub-float',
          xMid,
          yBotPart,
          xMid + 18,
          botLane1,
          'right',
        ),
      );
    }

    // Frontmost propulsion stage owns the Case Neck (seatingDepth) control
    if (ps.index === 0) {
      const neck = toIntMm(design.seatingDepth, 0);
      const xDatum = toX(0);
      if (Math.abs(xDatum - xFront) >= MIN_INLINE_PX && neck > 0) {
        dims.push({
          kind: 'linear-h',
          id: 'seatingDepth',
          field: 'seatingDepth',
          tooltip: 'Case Neck (mm)',
          valueText: String(neck),
          subLabel: 'Neck',
          controlMode: 'scrub-int',
          x1: Math.min(xFront, xDatum),
          x2: Math.max(xFront, xDatum),
          y: topLane2,
          extY1: topLane1,
          extY2: envTopY,
          hitRect: emptyRect(),
        });
      } else {
        dims.push(
          makeCallout(
            'seatingDepth',
            'seatingDepth',
            'Case Neck (mm)',
            String(neck),
            'Neck',
            'scrub-int',
            xFront,
            yTopPart,
            xFront - 16,
            topLane2,
            'left',
            true,
          ),
        );
      }
    }

    dims.push({
      kind: 'material',
      id: 'material',
      field: 'material',
      tooltip: 'Propellant Material',
      valueText: matName(ps.stage.material),
      controlMode: 'material',
      x: xMid,
      y: botLane2,
      align: 'center',
      hitRect: emptyRect(),
    });
  }

  return dims;
}

/** Hit-tests all blueprint dimension controls using their inflated text bounding boxes. */
export function hitTestDimension(
  dims: BlueprintDimension[],
  cssX: number,
  cssY: number,
): BlueprintDimension | null {
  for (let i = dims.length - 1; i >= 0; i--) {
    const r = dims[i].hitRect;
    if (r.w <= 0 || r.h <= 0) continue;
    if (cssX >= r.x && cssX <= r.x + r.w && cssY >= r.y && cssY <= r.y + r.h) {
      return dims[i];
    }
  }
  return null;
}

/** Sharp filled mechanical drafting arrowhead pointing from (fromX, fromY) to (tipX, tipY). */
function drawArrowhead(
  ctx: CanvasRenderingContext2D,
  tipX: number,
  tipY: number,
  fromX: number,
  fromY: number,
  color: string,
  len = 7,
  halfW = 2.3,
): void {
  const dx = tipX - fromX;
  const dy = tipY - fromY;
  const d = Math.hypot(dx, dy);
  if (d < 1e-3) return;
  const ux = dx / d;
  const uy = dy / d;
  const px = -uy;
  const py = ux;

  const bx = tipX - ux * len;
  const by = tipY - uy * len;

  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(bx + px * halfW, by + py * halfW);
  ctx.lineTo(bx - px * halfW, by - py * halfW);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/** Draws subtle ┌ ┐ └ ┘ corner brackets around a rectangle (hover / active cue). */
function drawCornerBrackets(
  ctx: CanvasRenderingContext2D,
  r: HitBoxRect,
  color: string,
  active: boolean,
): void {
  const arm = 4;
  const x0 = Math.round(r.x) + 0.5;
  const y0 = Math.round(r.y) + 0.5;
  const x1 = Math.round(r.x + r.w) - 0.5;
  const y1 = Math.round(r.y + r.h) - 0.5;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = active ? 1.5 : 1.2;
  ctx.beginPath();
  // Top-left ┌
  ctx.moveTo(x0, y0 + arm);
  ctx.lineTo(x0, y0);
  ctx.lineTo(x0 + arm, y0);
  // Top-right ┐
  ctx.moveTo(x1 - arm, y0);
  ctx.lineTo(x1, y0);
  ctx.lineTo(x1, y0 + arm);
  // Bottom-left └
  ctx.moveTo(x0, y1 - arm);
  ctx.lineTo(x0, y1);
  ctx.lineTo(x0 + arm, y1);
  // Bottom-right ┘
  ctx.moveTo(x1 - arm, y1);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x1, y1 - arm);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draws frameless mechanical-drafting text (optional small sub-label + main number)
 * and populates `dim.hitRect`. When active (dragging), formats numeric controls as `[ - val + ]`.
 */
function drawDraftingText(
  ctx: CanvasRenderingContext2D,
  dim: BlueprintDimension,
  x: number,
  y: number,
  align: 'left' | 'right' | 'center',
  color: string,
  isHover: boolean,
  isActive: boolean,
  haloOverSolid = false,
): { totalW: number } {
  const isMaterial = dim.kind === 'material';
  const mainText = isActive && !isMaterial
    ? `-  ${dim.valueText}  +`
    : isMaterial && isHover
      ? `${dim.valueText} ▾`
      : dim.valueText;

  const mainFont = isMaterial
    ? '11px Tahoma, "Segoe UI", sans-serif'
    : '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const subFont = '9px Tahoma, "Segoe UI", sans-serif';

  ctx.font = mainFont;
  const mainW = ctx.measureText(mainText).width;
  let subW = 0;
  const gap = dim.subLabel && !isActive ? 3 : 0;
  if (dim.subLabel && !isActive) {
    ctx.font = subFont;
    subW = ctx.measureText(dim.subLabel).width;
  }

  const totalW = subW + gap + mainW;
  const textH = 12;

  let startX = x - totalW / 2;
  if (align === 'left') startX = x;
  else if (align === 'right') startX = x - totalW;

  // Store inflated hitbox rect for picking & hover brackets
  dim.hitRect = {
    x: startX - HIT_INFLATE_X,
    y: y - textH / 2 - HIT_INFLATE_Y,
    w: totalW + HIT_INFLATE_X * 2,
    h: textH + HIT_INFLATE_Y * 2,
  };

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  // Optional subtle halo (no box!) when sitting over dark solid fill (e.g. Ø75)
  const drawWithHalo = (txt: string, tx: number, ty: number, fill: string, font: string) => {
    ctx.font = font;
    if (haloOverSolid) {
      ctx.save();
      ctx.strokeStyle = CANVAS_BG;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.strokeText(txt, tx, ty);
      ctx.restore();
    }
    ctx.fillStyle = fill;
    ctx.fillText(txt, tx, ty);
  };

  if (dim.subLabel && !isActive) {
    drawWithHalo(dim.subLabel, startX, y + 0.5, isHover ? DIM_ACTIVE_COLOR : DIM_SUB_COLOR, subFont);
  }
  drawWithHalo(mainText, startX + subW + gap, y + 0.5, color, mainFont);

  if (isHover || isActive) {
    drawCornerBrackets(ctx, dim.hitRect, isActive ? DIM_ACTIVE_COLOR : DIM_COLOR, isActive);
  }

  return { totalW };
}

export function drawBlueprintDimensions(
  ctx: CanvasRenderingContext2D,
  dims: BlueprintDimension[],
  state: DimensionRenderState = { hoverDimId: null, activeDimId: null },
): void {
  if (dims.length === 0) return;

  ctx.save();
  ctx.textBaseline = 'middle';

  for (const d of dims) {
    const isActive = state.activeDimId === d.id;
    const isHover = state.hoverDimId === d.id;
    const lineColor = isActive ? DIM_ACTIVE_COLOR : DIM_COLOR;
    const extColor = isActive ? 'rgba(230, 59, 16, 0.72)' : DIM_EXT_COLOR;
    const lineW = isActive ? 1.5 : 1;

    if (d.kind === 'linear-h') {
      const y = Math.round(d.y) + 0.5;
      const x1 = Math.round(d.x1) + 0.5;
      const x2 = Math.round(d.x2) + 0.5;
      const midX = (x1 + x2) / 2;

      // Extension lines
      ctx.strokeStyle = extColor;
      ctx.lineWidth = lineW;
      ctx.beginPath();
      ctx.moveTo(x1, d.extY1);
      ctx.lineTo(x1, y + (d.extY1 > y ? -4 : 4));
      ctx.moveTo(x2, d.extY2);
      ctx.lineTo(x2, y + (d.extY2 > y ? -4 : 4));
      ctx.stroke();

      // Draw frameless text first to know exact gap width
      const { totalW } = drawDraftingText(ctx, d, midX, y, 'center', lineColor, isHover, isActive);
      const gapHalf = totalW / 2 + 4;

      // Broken main dimension line around centered text
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = lineW;
      ctx.beginPath();
      if (midX - gapHalf > x1 + 4) {
        ctx.moveTo(x1, y);
        ctx.lineTo(midX - gapHalf, y);
      }
      if (midX + gapHalf < x2 - 4) {
        ctx.moveTo(midX + gapHalf, y);
        ctx.lineTo(x2, y);
      }
      ctx.stroke();

      // Sharp filled arrowheads pointing outward to extension lines
      drawArrowhead(ctx, x1, y, x2, y, lineColor);
      drawArrowhead(ctx, x2, y, x1, y, lineColor);
    } else if (d.kind === 'diameter-v') {
      const x = Math.round(d.x) + 0.5;
      const yTop = Math.round(d.yTop) + 0.5;
      const yBot = Math.round(d.yBot) + 0.5;
      const midY = (yTop + yBot) / 2;

      if (d.detached) {
        ctx.strokeStyle = lineColor;
        ctx.lineWidth = lineW;
        ctx.beginPath();
        ctx.moveTo(x, yTop);
        ctx.lineTo(x, yBot);
        ctx.stroke();
        drawArrowhead(ctx, x, yTop, x, yBot, lineColor, 6, 2);
        drawArrowhead(ctx, x, yBot, x, yTop, lineColor, 6, 2);

        ctx.strokeStyle = extColor;
        ctx.beginPath();
        ctx.moveTo(x, yBot);
        ctx.lineTo(x, yBot + 14);
        ctx.stroke();

        drawDraftingText(ctx, d, x, yBot + 20, 'center', lineColor, isHover, isActive, false);
      } else {
        drawDraftingText(ctx, d, x, midY, 'center', lineColor, isHover, isActive, true);
        const gapHalf = 9;
        ctx.strokeStyle = lineColor;
        ctx.lineWidth = lineW;
        ctx.beginPath();
        if (midY - gapHalf > yTop + 4) {
          ctx.moveTo(x, yTop);
          ctx.lineTo(x, midY - gapHalf);
        }
        if (midY + gapHalf < yBot - 4) {
          ctx.moveTo(x, midY + gapHalf);
          ctx.lineTo(x, yBot);
        }
        ctx.stroke();
        drawArrowhead(ctx, x, yTop, x, yBot, lineColor);
        drawArrowhead(ctx, x, yBot, x, yTop, lineColor);
      }
    } else if (d.kind === 'callout') {
      // Two-segment mechanical leader: diagonal (ax,ay -> ex,ey) + horizontal landing (ex,ey -> lx,ly)
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = lineW;
      ctx.beginPath();
      ctx.moveTo(d.ax, d.ay);
      ctx.lineTo(d.ex, d.ey);
      ctx.lineTo(d.lx, d.ly);
      ctx.stroke();

      // Sharp arrowhead pointing at geometry anchor
      drawArrowhead(ctx, d.ax, d.ay, d.ex, d.ey, lineColor, 6.5, 2.1);

      const textX = d.align === 'left' ? d.lx + 4 : d.lx - 4;
      drawDraftingText(ctx, d, textX, d.ly, d.align, lineColor, isHover, isActive);
    } else if (d.kind === 'material') {
      const matColor = isActive ? DIM_ACTIVE_COLOR : isHover ? DIM_COLOR : DIM_MAT_COLOR;
      drawDraftingText(ctx, d, d.x, d.y, d.align, matColor, isHover, isActive);
    }
  }

  ctx.restore();
}
