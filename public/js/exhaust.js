// Track the pilot only. Distances are in world units, age is in seconds.
const LIFE = 0.44;
export const LIMIT = 24;

export class Exhaust {
  points = [];

  sample(p, time, height = 0) {
    const points = this.points;
    const last = points[0];
    if (!p || !last || p.id !== last.id || time - last.t > 0.12 ||
        Math.hypot(p.x - last.x, p.y - last.y) > 80) points.length = 0;
    if (!p) return;
    while (points.length && time - points.at(-1).t > LIFE) points.pop();
    if (points.length && Math.hypot(p.x - last.x, p.y - last.y) < 4) return;
    const dx = Math.cos(p.a), dy = Math.sin(p.a);
    points.unshift({ id: p.id, t: time, x: p.x, y: p.y, h: height,
      dx, dy, heat: p.flags & 1 ? 1 : p.flags & 2 ? 0.72 : 0.38 });
    if (points.length > LIMIT) points.pop();
  }

  // Each station spans both nozzles. The two renderers share the same path.
  trace(time, emit) {
    for (let i = 0; i < this.points.length; i++) {
      const p = this.points[i], fade = Math.max(0, 1 - (time - p.t) / LIFE);
      for (const side of [-1, 1]) {
        emit(i, side, p.x - 14 * p.dx - side * 9 * p.dy, p.y - 14 * p.dy + side * 9 * p.dx,
          p, fade * p.heat);
      }
    }
  }
}
