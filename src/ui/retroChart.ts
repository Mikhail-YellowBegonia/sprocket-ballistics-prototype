/**
 * Lightweight Canvas 2D line chart styled after Windows 98 System Monitor /
 * Windows 2000 Perfmon / Excel 2000. Zero external dependencies.
 */

export interface ChartSeries {
  label: string;
  axis: 'left' | 'right';
  color: string;
  dashed?: boolean;
  lineWidth?: number;
  points: { x: number; y: number }[];
}

export interface ChartVLine {
  x: number;
  label: string;
  color?: string;
}

export interface ChartPeakMarker {
  x: number;
  y: number;
  axis: 'left' | 'right';
  label: string;
  color: string;
}

export interface RetroChartSpec {
  xMin?: number;
  xMax: number;
  xUnit: string;
  xDecimals?: number;
  leftMax: number;
  leftUnit: string;
  leftColor: string;
  rightMax?: number;
  rightUnit?: string;
  rightColor?: string;
  series: ChartSeries[];
  vLines?: ChartVLine[];
  peakMarkers?: ChartPeakMarker[];
  emptyMessage?: string;
}

const BG_OUTER = '#d4d0c8';
const BG_PLOT = '#ffffff';
const GRID_COLOR = '#c0c0c0';
const TOOLTIP_BG = '#ffffe1';
const FONT = '11px Tahoma, sans-serif';
const FONT_SM = '10px Tahoma, sans-serif';

function crisp(v: number): number {
  return Math.floor(v) + 0.5;
}

function fmtTick(val: number, forceDecimals?: number): string {
  if (forceDecimals !== undefined) return val.toFixed(forceDecimals);
  if (val >= 100) return Math.round(val).toString();
  if (val >= 10) return val.toFixed(1);
  return val.toFixed(2);
}

/** Draws a classic Win98 sunken 3D bevel rectangle. */
function drawSunkenBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.floor(x + w);
  const y1 = Math.floor(y + h);

  // Outer shadow (top & left)
  ctx.strokeStyle = '#808080';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x0 + 0.5, y1 - 0.5);
  ctx.lineTo(x0 + 0.5, y0 + 0.5);
  ctx.lineTo(x1 - 0.5, y0 + 0.5);
  ctx.stroke();

  // Inner dark shadow (top & left)
  ctx.strokeStyle = '#404040';
  ctx.beginPath();
  ctx.moveTo(x0 + 1.5, y1 - 1.5);
  ctx.lineTo(x0 + 1.5, y0 + 1.5);
  ctx.lineTo(x1 - 1.5, y0 + 1.5);
  ctx.stroke();

  // Outer highlight (bottom & right)
  ctx.strokeStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(x0 + 0.5, y1 - 0.5);
  ctx.lineTo(x1 - 0.5, y1 - 0.5);
  ctx.lineTo(x1 - 0.5, y0 + 0.5);
  ctx.stroke();

  // Inner light edge (bottom & right)
  ctx.strokeStyle = '#d4d0c8';
  ctx.beginPath();
  ctx.moveTo(x0 + 1.5, y1 - 1.5);
  ctx.lineTo(x1 - 1.5, y1 - 1.5);
  ctx.lineTo(x1 - 1.5, y0 + 1.5);
  ctx.stroke();
}

export function drawRetroChart(canvas: HTMLCanvasElement, spec: RetroChartSpec): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 720;
  const cssH = canvas.clientHeight || 220;
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = BG_OUTER;
  ctx.fillRect(0, 0, cssW, cssH);

  const hasRight = spec.rightMax !== undefined && spec.rightMax > 0;
  const padL = 54;
  const padR = hasRight ? 54 : 18;
  const padT = 30;
  const padB = 28;
  const plotW = Math.max(40, Math.floor(cssW - padL - padR));
  const plotH = Math.max(40, Math.floor(cssH - padT - padB));

  // Recessed plot background
  ctx.fillStyle = BG_PLOT;
  ctx.fillRect(padL, padT, plotW, plotH);

  if (spec.emptyMessage) {
    drawSunkenBox(ctx, padL - 2, padT - 2, plotW + 4, plotH + 4);
    ctx.fillStyle = '#800000';
    ctx.font = FONT;
    ctx.fillText(spec.emptyMessage, padL + 10, padT + 22);
    return;
  }

  const xMin = spec.xMin ?? 0;
  const xSpan = Math.max(1e-6, spec.xMax - xMin);
  const leftMax = Math.max(1e-6, spec.leftMax);
  const rightMax = Math.max(1e-6, spec.rightMax ?? 1);

  const toPx = (x: number) => padL + ((x - xMin) / xSpan) * plotW;
  const toPy = (y: number, axis: 'left' | 'right') => {
    const maxV = axis === 'left' ? leftMax : rightMax;
    return padT + plotH - Math.max(0, Math.min(1.05, y / maxV)) * plotH;
  };

  // Perfmon / Excel 2000 crisp pixel-aligned grid (4 rows x 5 cols)
  const yDivs = 4;
  const xDivs = 5;
  ctx.strokeStyle = GRID_COLOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < yDivs; i++) {
    const y = crisp(padT + (plotH * i) / yDivs);
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
  }
  for (let i = 1; i < xDivs; i++) {
    const x = crisp(padL + (plotW * i) / xDivs);
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
  }
  ctx.stroke();

  // Clip data lines inside plot area
  ctx.save();
  ctx.beginPath();
  ctx.rect(padL, padT, plotW, plotH);
  ctx.clip();

  // Optional vertical event lines (e.g. Burnout)
  if (spec.vLines) {
    for (const vl of spec.vLines) {
      if (vl.x <= xMin || vl.x >= spec.xMax) continue;
      const vx = crisp(toPx(vl.x));
      ctx.save();
      ctx.strokeStyle = vl.color ?? '#404040';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(vx, padT);
      ctx.lineTo(vx, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      // Classic Win98 yellow tag
      ctx.font = FONT_SM;
      const tw = ctx.measureText(vl.label).width;
      const bx = Math.min(padL + plotW - tw - 10, vx + 3);
      const by = padT + 4;
      ctx.fillStyle = TOOLTIP_BG;
      ctx.fillRect(bx, by, tw + 6, 14);
      ctx.strokeStyle = '#000000';
      ctx.strokeRect(crisp(bx), crisp(by), Math.round(tw + 6), 14);
      ctx.fillStyle = '#000000';
      ctx.fillText(vl.label, bx + 3, by + 10);
      ctx.restore();
    }
  }

  // Series polylines
  for (const s of spec.series) {
    if (s.points.length < 2) continue;
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.lineWidth ?? 1.5;
    if (s.dashed) ctx.setLineDash([4, 2]);
    ctx.beginPath();
    s.points.forEach((pt, idx) => {
      const px = toPx(pt.x);
      const py = toPy(pt.y, s.axis);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
    ctx.restore();
  }

  // Classic Excel 2000 square peak markers + Win98 tooltip box
  if (spec.peakMarkers) {
    for (const pm of spec.peakMarkers) {
      const px = toPx(pm.x);
      const py = toPy(pm.y, pm.axis);
      ctx.fillStyle = pm.color;
      ctx.fillRect(Math.round(px) - 3, Math.round(py) - 3, 6, 6);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1;
      ctx.strokeRect(crisp(px - 3), crisp(py - 3), 6, 6);

      ctx.font = FONT_SM;
      const tw = ctx.measureText(pm.label).width;
      const bx = Math.min(padL + plotW - tw - 10, Math.max(padL + 3, px + 6));
      const by = Math.max(padT + 3, py - 15);
      ctx.fillStyle = TOOLTIP_BG;
      ctx.fillRect(bx, by, tw + 6, 14);
      ctx.strokeStyle = '#000000';
      ctx.strokeRect(crisp(bx), crisp(by), Math.round(tw + 6), 14);
      ctx.fillStyle = '#000000';
      ctx.fillText(pm.label, bx + 3, by + 10);
    }
  }

  ctx.restore();

  // Sunken 3D Win32 plot frame
  drawSunkenBox(ctx, padL - 2, padT - 2, plotW + 4, plotH + 4);

  // External tick marks + axis labels
  ctx.font = FONT_SM;
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1;

  // Left Y axis ticks & values
  ctx.textAlign = 'right';
  for (let i = 0; i <= yDivs; i++) {
    const val = (leftMax * (yDivs - i)) / yDivs;
    const y = crisp(padT + (plotH * i) / yDivs);
    ctx.beginPath();
    ctx.moveTo(padL - 5, y);
    ctx.lineTo(padL - 2, y);
    ctx.stroke();
    ctx.fillStyle = spec.leftColor;
    ctx.fillText(fmtTick(val), padL - 7, y + 3);
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = spec.leftColor;
  ctx.font = FONT;
  ctx.fillText(spec.leftUnit, 4, padT - 9);

  // Right Y axis ticks & values
  if (hasRight && spec.rightUnit) {
    ctx.font = FONT_SM;
    ctx.textAlign = 'left';
    for (let i = 0; i <= yDivs; i++) {
      const val = (rightMax * (yDivs - i)) / yDivs;
      const y = crisp(padT + (plotH * i) / yDivs);
      ctx.beginPath();
      ctx.moveTo(padL + plotW + 2, y);
      ctx.lineTo(padL + plotW + 5, y);
      ctx.stroke();
      ctx.fillStyle = spec.rightColor ?? '#000080';
      ctx.fillText(fmtTick(val), padL + plotW + 7, y + 3);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = spec.rightColor ?? '#000080';
    ctx.font = FONT;
    ctx.fillText(spec.rightUnit, cssW - 4, padT - 9);
  }

  // Bottom X axis ticks & values
  ctx.font = FONT_SM;
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  for (let i = 0; i <= xDivs; i++) {
    const val = xMin + (xSpan * i) / xDivs;
    const x = crisp(padL + (plotW * i) / xDivs);
    ctx.beginPath();
    ctx.moveTo(x, padT + plotH + 2);
    ctx.lineTo(x, padT + plotH + 5);
    ctx.stroke();
    const label = `${fmtTick(val, spec.xDecimals)} ${spec.xUnit}`;
    ctx.fillText(label, x, padT + plotH + 17);
  }

  // Excel 2000 boxed top legend strip
  ctx.font = FONT_SM;
  ctx.textAlign = 'left';
  const gap = 12;
  const swatchW = 16;
  let totalLegendW = 8;
  const widths = spec.series.map((s) => swatchW + 4 + ctx.measureText(s.label).width);
  for (let i = 0; i < widths.length; i++) {
    totalLegendW += widths[i] + (i > 0 ? gap : 0);
  }
  totalLegendW += 4;

  const legX = Math.max(padL, Math.round(padL + (plotW - totalLegendW) / 2));
  const legY = 5;
  const legH = 18;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(legX, legY, totalLegendW, legH);
  ctx.strokeStyle = '#000000';
  ctx.strokeRect(crisp(legX), crisp(legY), Math.round(totalLegendW), legH);

  let curX = legX + 6;
  const midY = crisp(legY + legH / 2);
  for (let i = 0; i < spec.series.length; i++) {
    const s = spec.series[i];
    ctx.save();
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.lineWidth ?? 1.5;
    if (s.dashed) ctx.setLineDash([4, 2]);
    ctx.beginPath();
    ctx.moveTo(curX, midY);
    ctx.lineTo(curX + swatchW, midY);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = '#000000';
    ctx.fillText(s.label, curX + swatchW + 4, legY + 12);
    curX += widths[i] + gap;
  }
}
