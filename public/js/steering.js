// The camera faces north. Undo its foreshortening so a diagonal on the
// screen points the hull along the same line on the ground.
const DIRS = {
  KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
};

export class Steering {
  constructor(verticalScale) {
    this.verticalScale = verticalScale;
    this.keys = new Set();
    this.reset();
  }

  reset(angle = 0) {
    this.keys.clear();
    this.angle = angle;
  }

  key(code, down) {
    if (!DIRS[code]) return false;
    if (down) this.keys.add(code);
    else this.keys.delete(code);
    // Count each direction once, even when both W and Up are held.
    const active = new Set([...this.keys].map(k => DIRS[k]));
    const x = active.has('right') - active.has('left');
    const y = active.has('down') - active.has('up');
    // Latch taps between simulation ticks. Releasing the last key keeps course.
    if (x || y) this.angle = Math.atan2(y / this.verticalScale, x);
    return true;
  }

  point(dx, dy) {
    // Ignore incidental mouse movement while steering with the keyboard
    // and avoid reversing when the pointer crosses the centre of the hull.
    if (this.keys.size || dx * dx + dy * dy < 16 * 16) return;
    this.angle = Math.atan2(dy / this.verticalScale, dx);
  }
}

// Pick the closest rim (pans have different radii and shrink at last light).
export function nearestGlass(point, pans) {
  let best = Infinity, index = -1;
  pans.forEach((pan, i) => {
    const d = Math.hypot(pan.x - point.x, pan.y - point.y) - pan.r;
    if (d < best) { best = d; index = i; }
  });
  return index;
}

// The gap inside a pair of boulders is narrower than a hull. Plan around
// their enclosing circle so two competing tangents cannot pin the pilot.
export function glassObstacles(rocks, hullRadius) {
  const obstacles = [];
  for (const rock of rocks) {
    const pair = obstacles.find(o => Math.hypot(o.x - rock.x, o.y - rock.y) < o.r + rock.r + 2 * hullRadius);
    if (!pair) { obstacles.push({ x: rock.x, y: rock.y, r: rock.r }); continue; }
    const dx = rock.x - pair.x, dy = rock.y - pair.y;
    const d = Math.hypot(dx, dy);
    const r = (d + pair.r + rock.r) / 2;
    pair.x += dx * (r - pair.r) / d;
    pair.y += dy * (r - pair.r) / d;
    pair.r = r;
  }
  return obstacles;
}

// One trip to the chosen pan. Aim tangent to the first rock in our way,
// then turn back toward the centre once the hull has room to pass.
// Only the pilot's heading changes. The usual movement and fuel rules apply.
export function glassHeading(p, pan, obstacles, hullRadius) {
  if (!pan) return null;
  const dx = pan.x - p.x, dy = pan.y - p.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= pan.r - hullRadius) return null;
  const ux = dx / distance, uy = dy / distance;
  let nearest = distance, bend = 0;
  for (const rock of obstacles) {
    const rx = rock.x - p.x, ry = rock.y - p.y;
    const ahead = rx * ux + ry * uy;
    if (ahead <= 0 || ahead >= nearest) continue;
    const side = rx * uy - ry * ux;
    const radius = rock.r + hullRadius + 10;
    if (Math.abs(side) >= radius) continue;
    nearest = ahead;
    const tangent = Math.asin(Math.min(1, radius / Math.hypot(rx, ry)));
    bend = (side < 0 ? -1 : 1) * (tangent - Math.atan2(Math.abs(side), ahead));
  }
  const a = Math.atan2(dy, dx) + bend;
  return Math.atan2(Math.sin(a), Math.cos(a));
}
