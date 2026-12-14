// Deterministic minigame simulations, shared by browser and server.
// The browser plays them in real time and records taps as {k: stepIndex, x, y}.
// The server replays the same seed + taps to compute the real score, so a client
// cannot just claim a score.
(function (root) {
  const DT = 1 / 120;

  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ---------- target rush: hit targets for 15 s ---------- */
  class Aim {
    constructor(seed) {
      this.W = 360; this.H = 280; this.R = rng(seed);
      this.t = 0; this.k = 0; this.next = 0.3; this.T = []; this.score = 0; this.done = false; this.id = 0;
      this.dur = 15;
    }
    rnd(a, b) { return a + this.R() * (b - a); }
    radius(o) { return o.r * (1 - 0.5 * (this.t - o.born) / o.life); }
    step() {
      if (this.done) return;
      this.t += DT; this.k++;
      while (this.t >= this.next && this.next < this.dur) {
        const r = this.rnd(20, 30);
        this.T.push({ id: this.id++, x: this.rnd(r, this.W - r), y: this.rnd(r, this.H - r - 8), r, born: this.next, life: this.rnd(1.1, 1.6) });
        this.next += this.rnd(0.4, 0.7);
      }
      this.T = this.T.filter(o => this.t - o.born < o.life);
      if (this.t >= this.dur) this.done = true;
    }
    tap(x, y) {
      if (this.done || typeof x !== 'number' || typeof y !== 'number') return null;
      for (let i = this.T.length - 1; i >= 0; i--) {
        const o = this.T[i], r = this.radius(o);
        if ((x - o.x) ** 2 + (y - o.y) ** 2 < (r + 6) ** 2) { this.T.splice(i, 1); this.score++; return o; }
      }
      return null;
    }
  }

  /* ---------- jump run: jump over crates, speed rises ---------- */
  class Run {
    constructor(seed) {
      this.W = 360; this.H = 240; this.G = this.H - 38; this.R = rng(seed);
      this.t = 0; this.k = 0; this.py = this.G; this.vy = 0; this.O = []; this.score = 0;
      this.spd = 230; this.gap = 1; this.dist = 0; this.done = false; this.dur = 120;
    }
    rnd(a, b) { return a + this.R() * (b - a); }
    step() {
      if (this.done) return;
      this.t += DT; this.k++;
      this.dist += this.spd * DT; this.spd += 6 * DT;
      this.vy += 1500 * DT; this.py = Math.min(this.G, this.py + this.vy * DT); if (this.py >= this.G) this.vy = 0;
      this.gap -= DT;
      if (this.gap <= 0) { this.O.push({ x: this.W + 10, w: this.rnd(18, 30), h: this.rnd(22, 46), p: false }); this.gap = this.rnd(0.9, 1.7) * (230 / this.spd) + 0.35; }
      for (const o of this.O) {
        o.x -= this.spd * DT;
        if (!o.p && o.x + o.w < 50) { o.p = true; this.score++; }
        if (o.x < 76 && o.x + o.w > 50 && this.py > this.G - o.h) this.done = true;
      }
      this.O = this.O.filter(o => o.x > -40);
      if (this.t >= this.dur) this.done = true;
    }
    tap() { if (!this.done && this.py >= this.G - 0.5) { this.vy = -560; return true; } return null; }
  }

  /* ---------- stack tower: drop blocks, only the overlap stays ---------- */
  class Stack {
    constructor(seed) {
      this.W = 360; this.H = 300; this.bh = 22; this.R = rng(seed);
      this.t = 0; this.k = 0; this.B = [{ x: 100, w: 160 }]; this.score = 0; this.done = false; this.over = false; this.wait = 0;
      this.cur = { x: -160 + this.R() * 40, w: 160, d: 1 }; this.fall = []; this.dur = 180;
    }
    step() {
      if (this.done) return;
      this.t += DT; this.k++;
      if (!this.over) {
        this.cur.x += this.cur.d * (150 + this.score * 12) * DT;
        if (this.cur.x + this.cur.w > this.W + 20) this.cur.d = -1;
        if (this.cur.x < -20) this.cur.d = 1;
      } else { this.wait += DT; if (this.wait > 1) this.done = true; }
      if (this.t >= this.dur) this.done = true;
    }
    tap() {
      if (this.over || this.done) return null;
      const p = this.B[this.B.length - 1], c = this.cur, lv = this.B.length;
      const l = Math.max(p.x, c.x), r = Math.min(p.x + p.w, c.x + c.w);
      if (r - l <= 2) { this.over = true; this.fall.push({ x: c.x, w: c.w, lv }); return 'miss'; }
      if (c.x < l) this.fall.push({ x: c.x, w: l - c.x, lv });
      if (c.x + c.w > r) this.fall.push({ x: r, w: c.x + c.w - r, lv });
      this.B.push({ x: l, w: r - l }); this.score++;
      this.cur = { x: this.score % 2 ? this.W : -(r - l), w: r - l, d: this.score % 2 ? -1 : 1 };
      return 'ok';
    }
  }

  const GAMES = {
    aim: { name: 'target rush', help: 'hit as many targets as you can in 15 seconds', make: s => new Aim(s) },
    run: { name: 'jump run', help: 'tap or press space to jump. hit a crate and you are out', make: s => new Run(s) },
    stack: { name: 'stack tower', help: 'tap to drop the block. only the overlap stays', make: s => new Stack(s) },
  };
  const MIN_TAP_GAP = 6;      // steps (50 ms): faster taps are ignored, blocks simple autoclickers
  const MAX_STEPS = 180 * 120;

  /** Replay a game from seed and taps. Returns the score the server trusts. */
  function replay(game, seed, taps) {
    const g = GAMES[game].make(seed);
    const list = (Array.isArray(taps) ? taps : []).slice(0, 2000)
      .filter(t => t && Number.isInteger(t.k) && t.k >= 0)
      .sort((a, b) => a.k - b.k);
    let i = 0, lastK = -1e9;
    while (!g.done && g.k < MAX_STEPS) {
      while (i < list.length && list[i].k <= g.k) {
        const t = list[i++];
        if (t.k === g.k && t.k - lastK >= MIN_TAP_GAP) { lastK = t.k; g.tap(+t.x, +t.y); }
      }
      g.step();
    }
    return g.score;
  }

  const api = { DT, GAMES, replay, MIN_TAP_GAP, rng };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SharedGames = api;
})(typeof self !== 'undefined' ? self : this);
