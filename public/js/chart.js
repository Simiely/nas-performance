export function setupCanvas(canvas) {
    const w = Math.max(1, Math.floor(canvas.clientWidth || canvas.parentElement?.clientWidth || 320));
    const h = Math.max(1, Math.floor(canvas.clientHeight || canvas.parentElement?.clientHeight || 140));
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.floor(w * dpr), bh = Math.floor(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }
export function drawPoint(ctx, x, y, color) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = "#1c1c1e";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }
export function drawSeries(ctx, points, color, fillTop, fillBottom, padTop, chartH, fill) {
    if (!points.length) return;
    if (fill && fillTop && points.length > 1) {
      const grad = ctx.createLinearGradient(0, padTop, 0, padTop + chartH);
      grad.addColorStop(0, fillTop);
      grad.addColorStop(1, fillBottom);
      ctx.beginPath();
      ctx.moveTo(points[0][0], padTop + chartH);
      for (const [x, y] of points) ctx.lineTo(x, y);
      ctx.lineTo(points[points.length - 1][0], padTop + chartH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.save();
    ctx.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
    if (points.length === 1) drawPoint(ctx, points[0][0], points[0][1], color);
  }

  export const AXIS_FONT = '11px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI", sans-serif';
  export const CHART_PAD_L = 38;
  export const CHART_PAD_R = 6;
