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
