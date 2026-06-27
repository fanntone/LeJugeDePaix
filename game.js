"use strict";

/* ============================================================
   JUDGE'S FORTUNE — a coin-op slot built on the antique
   "Le Juge de Paix" ball game.

   Tap SPIN (costs a bet): a roller flings 3 steel balls around a
   3x3 grid of 9 holes; they settle into holes. Payout combines the
   landed hole values with combos:
     - 連線 LINE  : 3 balls on a row / column / diagonal  -> x3
     - 同色 SET   : 3 balls all in the same colour group   -> x2
     - oval + / - : a 4th ball lands in the bonus oval      -> x2 / /2
   AUTO keeps spinning; TURBO speeds everything up.
   ============================================================ */

const canvas = document.getElementById("game");
const mainCtx = canvas.getContext("2d");
let ctx = mainCtx;                       // swapped to bgCtx while caching the static scene
let dpr = 1;
const bgCanvas = document.createElement("canvas");  // cached static board
const bgCtx = bgCanvas.getContext("2d");
const ballSprite = document.createElement("canvas"); // cached steel-ball sprite

// ---- Board: 3x3 grid. cat 0=gold 1=teal 2=pink (colour category).
const CAT_COLORS = ["#ffd23f", "#2ec4b6", "#ff6b9d"];
const CAT_GLOW = ["#fff3b0", "#9af0e6", "#ffc2d6"];
const GRID = [
  { value: 250, cat: 0 }, { value: 100, cat: 1 }, { value: 500, cat: 0 },
  { value: 50,  cat: 1 }, { value: 1000, cat: 0 }, { value: 30,  cat: 2 },
  { value: 10,  cat: 2 }, { value: 300, cat: 2 }, { value: 20,  cat: 1 },
];
const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],   // rows
  [0, 3, 6], [1, 4, 7], [2, 5, 8],   // cols
  [0, 4, 8], [2, 4, 6],              // diagonals
];
const PAN_BALLS = 3;

const OVAL_HOLES = [
  { kind: "+", x: 0.32, y: 0.5, mult: 2 },
  { kind: "−", x: 0.68, y: 0.5, mult: 0.5 },
];

// ---- Combos / economy (tunable) ---------------------------------
// High-volatility payout: ordinary spins pay little, combos pay big.
const LINE_MULT = 12;          // 3 balls in a row/col/diagonal
const SET_MULT = 8;            // 3 balls same colour category
const GOLD_JACKPOT = 10;       // extra x on the gold set (250/500/1000) = the jackpot
const BETS = [10, 20, 50];
const START_CREDITS = 200;
const TOPUP = 200;
const PAYOUT_DIVISOR = 3638;   // tuned by 200k-spin Monte Carlo: RTP ~95%, high variance
const BIGWIN_RATIO = 10;       // win >= bet * this => big-win celebration

// ---- Physics ----------------------------------------------------
const FRICTION = 0.951;
const WALL_BOUNCE = 0.42;
const BALL_BOUNCE = 0.5;
const SPIN_JITTER = 0.011;
const SPIN_SWIRL = 0.018;
const HOME_TRIGGER = 0.013;
const HOME_SPEED = 0.026;
const SETTLE_TIMEOUT = 600;

// ---- Slot timing (steps @60fps); divided by turbo factor --------
const T_SPIN = 70, T_DWELL = 30, T_TALLY = 26, T_PAYOUT = 30, T_AUTOGAP = 35;

const geo = {
  cx: 0, cy: 0, R: 0,
  panX: 0, panY: 0, panSize: 0, wall: 0, ballR: 0, holeR: 0, gap: 0,
  ovX: 0, ovY: 0, ovRx: 0, ovRy: 0, ovHoleR: 0,
};

// ---- State ------------------------------------------------------
let grid = [], ovalHoles = [], panBalls = [], ovalBall = null;
let phase = "idle";        // idle spinning settling dwell tally payout
let timer = 0, settleTicks = 0, autoGap = 0;
let result = null, revealIndex = 0, payAnim = 0;
let credits = load("ljp_credits", START_CREDITS);
let bestWin = load("ljp_bestwin", 0);
let betIndex = load("ljp_betidx", 0);
let lastWin = 0, creditsShown = credits;
let auto = false, turbo = false, message = "", messageT = 0;
let pops = [], particles = [], shake = 0, tnow = 0;
let bigFlash = 0;

function bet() { return BETS[betIndex]; }
function turboF() { return turbo ? 2.6 : 1; }
function dur(t) { return Math.max(1, Math.round(t / turboF())); }
function load(k, d) { const v = Number(localStorage.getItem(k)); return Number.isFinite(v) && localStorage.getItem(k) !== null ? v : d; }
function save(k, v) { localStorage.setItem(k, String(v)); }

const els = {
  credits: document.getElementById("credits"),
  bet: document.getElementById("bet"),
  win: document.getElementById("win"),
};

// ---- Audio ------------------------------------------------------
const Sound = {
  ctx: null, muted: false,
  ensure() { if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)(); },
  blip(freq, dur = 0.08, type = "triangle", gain = 0.16) {
    if (this.muted || !this.ctx) return;
    const t = this.ctx.currentTime, o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.ctx.destination); o.start(t); o.stop(t + dur);
  },
  chime(arr, s = 0.08) { arr.forEach((f, i) => setTimeout(() => this.blip(f, 0.18, "sine", 0.18), i * s * 1000)); },
};

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------
function layout() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssSize = canvas.clientWidth || 560;
  canvas.width = Math.round(cssSize * dpr);
  canvas.height = Math.round(cssSize * dpr);
  mainCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const S = cssSize;
  geo.cx = S / 2; geo.cy = S / 2; geo.R = S / 2;
  geo.panSize = S * 0.56;
  geo.panX = geo.cx - geo.panSize / 2;
  geo.panY = geo.cy - geo.panSize / 2 + S * 0.06;
  geo.wall = geo.panSize * 0.05;
  geo.gap = geo.panSize * 0.30;
  geo.ballR = geo.panSize * 0.058;
  geo.holeR = geo.panSize * 0.092;

  geo.ovRx = geo.panSize * 0.42;
  geo.ovRy = S * 0.075;
  geo.ovX = geo.cx;
  geo.ovY = geo.panY - geo.ovRy - S * 0.04;
  geo.ovHoleR = geo.ovRy * 0.5;

  grid.forEach((h, i) => {
    const c = i % 3, r = (i / 3) | 0;
    h.px = geo.panX + geo.panSize / 2 + (c - 1) * geo.gap;
    h.py = geo.panY + geo.panSize / 2 + (r - 1) * geo.gap;
  });
  ovalHoles.forEach((h) => { h.px = geo.ovX + (h.x - 0.5) * 2 * geo.ovRx; h.py = geo.ovY + (h.y - 0.5) * 2 * geo.ovRy; });

  buildBallSprite();
  buildBackground();
}

// Render the unchanging board once into an offscreen canvas; reused each frame.
function buildBackground() {
  const S = canvas.clientWidth;
  bgCanvas.width = canvas.width; bgCanvas.height = canvas.height;
  const prev = ctx; ctx = bgCtx;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, S, S);
  drawDisc(S); drawOval(); drawPan(); drawHolesStatic();
  ctx = prev;
}

// Bake the steel ball (shadow + sphere + glint) into a sprite, drawn via drawImage.
function buildBallSprite() {
  const r = Math.max(8, Math.round(geo.ballR * dpr * 1.4));
  const size = r * 2;
  ballSprite.width = size; ballSprite.height = size;
  const c = ballSprite.getContext("2d");
  c.clearRect(0, 0, size, size);
  const cx = size / 2, cy = size / 2, br = r / 1.4;
  c.fillStyle = "rgba(0,0,0,0.4)";
  c.beginPath(); c.ellipse(cx + br * 0.18, cy + br * 0.3, br * 0.95, br * 0.7, 0, 0, Math.PI * 2); c.fill();
  const g = c.createRadialGradient(cx - br * 0.35, cy - br * 0.4, br * 0.1, cx, cy, br);
  g.addColorStop(0, "#ffffff"); g.addColorStop(0.25, "#e2e6ea"); g.addColorStop(0.7, "#8a9098"); g.addColorStop(1, "#33373d");
  c.fillStyle = g; c.beginPath(); c.arc(cx, cy, br, 0, Math.PI * 2); c.fill();
  c.lineWidth = Math.max(1.5, br * 0.12); c.strokeStyle = "#23262b"; c.beginPath(); c.arc(cx, cy, br, 0, Math.PI * 2); c.stroke();
  c.fillStyle = "rgba(255,255,255,0.95)"; c.beginPath(); c.arc(cx - br * 0.3, cy - br * 0.36, br * 0.18, 0, Math.PI * 2); c.fill();
}

function panBounds() {
  const m = geo.wall + geo.ballR;
  return { left: geo.panX + m, right: geo.panX + geo.panSize - m, top: geo.panY + m, bottom: geo.panY + geo.panSize - m };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
function freshBall(x, y) { return { x, y, vx: 0, vy: 0, captured: false, hole: null, sink: 0, homing: false, target: null }; }

function newGame() {
  grid = GRID.map((d, i) => ({ ...d, idx: i, filled: false, px: 0, py: 0, glow: 0 }));
  ovalHoles = OVAL_HOLES.map((d) => ({ ...d, filled: false }));
  layout();
  const b = panBounds();
  panBalls = [];
  for (let i = 0; i < PAN_BALLS; i++) panBalls.push(freshBall(b.left + Math.random() * (b.right - b.left), b.top + Math.random() * (b.bottom - b.top)));
  ovalBall = freshBall(geo.ovX, geo.ovY);
  phase = "idle"; result = null; pops = []; particles = [];
  updateHUD();
}

// ---------------------------------------------------------------------------
// Spin sequencing
// ---------------------------------------------------------------------------
function trySpin() {
  if (phase !== "idle") return;
  if (credits < bet()) { flash("餘額不足，請投幣"); auto = false; syncToggles(); return; }
  Sound.ensure();
  credits -= bet(); save("ljp_credits", credits);
  lastWin = 0; result = null; pops = [];
  grid.forEach((h) => { h.filled = false; h.glow = 0; });
  ovalHoles.forEach((h) => (h.filled = false));
  [...panBalls, ovalBall].forEach((ball) => {
    ball.captured = false; ball.hole = null; ball.sink = 0; ball.homing = false; ball.target = null;
    const a = Math.random() * Math.PI * 2, m = geo.panSize * 0.02;
    ball.vx += Math.cos(a) * m; ball.vy += Math.sin(a) * m;
  });
  phase = "spinning"; timer = dur(T_SPIN); settleTicks = 0;
  Sound.blip(160, 0.05, "square", 0.12);
  updateHUD();
}

function computeResult() {
  const landed = grid.filter((h) => h.filled);
  const base = landed.reduce((s, h) => s + h.value, 0);
  const idxs = landed.map((h) => h.idx);
  const isLine = LINES.some((L) => L.every((i) => idxs.includes(i)));
  const cats = landed.map((h) => h.cat);
  const sameSet = landed.length === 3 && cats.every((c) => c === cats[0]);
  const ovalHole = ovalHoles.find((h) => h.filled);
  const ovalMult = ovalHole ? ovalHole.mult : 1;

  let mult = 1, jackpot = false;
  const steps = [{ label: `基本 ${base}`, color: "#ffffff" }];
  if (isLine) { mult *= LINE_MULT; steps.push({ label: `連線 ×${LINE_MULT}`, color: "#ffd23f" }); }
  if (sameSet) {
    mult *= SET_MULT;
    steps.push({ label: `同色 ×${SET_MULT}`, color: CAT_COLORS[cats[0]] });
    if (cats[0] === 0) { mult *= GOLD_JACKPOT; jackpot = true; steps.push({ label: `★ 金牌大獎 ×${GOLD_JACKPOT} ★`, color: "#ffd23f" }); }
  }
  if (ovalMult !== 1) steps.push({ label: ovalMult > 1 ? "＋ ×2" : "－ ÷2", color: ovalMult > 1 ? "#8fe6ad" : "#e89494" });
  mult *= ovalMult;

  const total = Math.max(0, Math.round(base * mult * bet() / PAYOUT_DIVISOR));
  return { landed, base, mult, total, steps, isLine, sameSet, jackpot, cat: sameSet ? cats[0] : -1 };
}

function enterTally() {
  result = computeResult();
  revealIndex = 0; phase = "tally"; timer = dur(T_TALLY);
  result.landed.forEach((h) => (h.glow = 1));
  if (result.isLine) Sound.blip(700, 0.1, "sawtooth", 0.14);
}

function revealStep() {
  const s = result.steps[revealIndex];
  if (!s) return;
  pops.push({ x: geo.cx, y: geo.panY - geo.panSize * 0.04, text: s.label, age: 0, life: 50, color: s.color, big: revealIndex > 0 });
  Sound.blip(440 + revealIndex * 120, 0.1, "triangle", 0.16);
  if (result.isLine && revealIndex === 0) shake = Math.max(shake, 6);
  revealIndex++;
}

function enterPayout() {
  phase = "payout"; timer = dur(T_PAYOUT); payAnim = 0;
  lastWin = result.total;
  const big = result.total >= bet() * BIGWIN_RATIO;
  if (result.total > bestWin) { bestWin = result.total; save("ljp_bestwin", bestWin); }
  if (result.total > 0) {
    pops.push({ x: geo.cx, y: geo.cy + geo.panSize * 0.1, text: "+" + result.total, age: -6, life: 70, color: "#ffd23f", mega: true });
    if (big) { burstCoins(); shake = Math.max(shake, 14); bigFlash = 1; Sound.chime([523, 659, 784, 1046, 1318]); }
    else Sound.chime([523, 659, 784]);
    if (result.jackpot) { flash("★ 金牌大獎 ★"); burstCoins(); shake = Math.max(shake, 24); }
  } else { flash("再接再厲！"); Sound.blip(200, 0.18, "sine", 0.12); }
}

function finishPayout() {
  credits += result.total; save("ljp_credits", credits);
  creditsShown = credits;
  phase = "idle"; updateHUD();
  if (auto) autoGap = dur(T_AUTOGAP);
}

// ---------------------------------------------------------------------------
// Physics (agitate -> friction settle -> home into nearest empty hole)
// ---------------------------------------------------------------------------
function agitate(ball, cx, cy) {
  const ja = Math.random() * Math.PI * 2;
  ball.vx += Math.cos(ja) * geo.panSize * SPIN_JITTER;
  ball.vy += Math.sin(ja) * geo.panSize * SPIN_JITTER;
  const dx = ball.x - cx, dy = ball.y - cy, r = Math.hypot(dx, dy) || 1;
  ball.vx += (-dy / r) * geo.panSize * SPIN_SWIRL;
  ball.vy += (dx / r) * geo.panSize * SPIN_SWIRL;
}
function attract(ball, holes, holeR) {
  for (const h of holes) {
    if (h.filled) continue;
    const dx = h.px - ball.x, dy = h.py - ball.y, d = Math.hypot(dx, dy);
    if (d < holeR * 1.7 && d > 0.0001) {
      const pull = (1 - d / (holeR * 1.7)) * geo.panSize * 0.0008;
      ball.vx += (dx / d) * pull; ball.vy += (dy / d) * pull;
    }
  }
}
function stepRect(ball, b) {
  ball.vx *= FRICTION; ball.vy *= FRICTION; ball.x += ball.vx; ball.y += ball.vy;
  if (ball.x < b.left) { ball.x = b.left; ball.vx = -ball.vx * WALL_BOUNCE; }
  if (ball.x > b.right) { ball.x = b.right; ball.vx = -ball.vx * WALL_BOUNCE; }
  if (ball.y < b.top) { ball.y = b.top; ball.vy = -ball.vy * WALL_BOUNCE; }
  if (ball.y > b.bottom) { ball.y = b.bottom; ball.vy = -ball.vy * WALL_BOUNCE; }
}
function stepEllipse(ball) {
  ball.vx *= FRICTION; ball.vy *= FRICTION; ball.x += ball.vx; ball.y += ball.vy;
  const rx = geo.ovRx - geo.ovHoleR, ry = geo.ovRy - geo.ovHoleR;
  const dx = (ball.x - geo.ovX) / rx, dy = (ball.y - geo.ovY) / ry, dd = dx * dx + dy * dy;
  if (dd > 1) {
    const k = 1 / Math.sqrt(dd);
    ball.x = geo.ovX + dx * k * rx; ball.y = geo.ovY + dy * k * ry;
    const nx = dx / rx, ny = dy / ry, nl = Math.hypot(nx, ny) || 1, ux = nx / nl, uy = ny / nl;
    const vn = ball.vx * ux + ball.vy * uy;
    ball.vx -= (1 + WALL_BOUNCE) * vn * ux; ball.vy -= (1 + WALL_BOUNCE) * vn * uy;
  }
}
function ballCollisions() {
  for (let i = 0; i < panBalls.length; i++) {
    const a = panBalls[i]; if (a.captured || a.homing) continue;
    for (let j = i + 1; j < panBalls.length; j++) {
      const c = panBalls[j]; if (c.captured || c.homing) continue;
      const dx = c.x - a.x, dy = c.y - a.y, dist = Math.hypot(dx, dy), min = geo.ballR * 2;
      if (dist > 0 && dist < min) {
        const nx = dx / dist, ny = dy / dist, ov = (min - dist) / 2;
        a.x -= nx * ov; a.y -= ny * ov; c.x += nx * ov; c.y += ny * ov;
        const av = a.vx * nx + a.vy * ny, cv = c.vx * nx + c.vy * ny, t = (cv - av) * BALL_BOUNCE;
        a.vx += nx * t; a.vy += ny * t; c.vx -= nx * t; c.vy -= ny * t;
      }
    }
  }
}
function settleZone(balls, holes, captureDist, force) {
  const reserved = new Set();
  balls.forEach((b) => { if (b.homing && b.target) reserved.add(b.target); });
  for (const ball of balls) {
    if (ball.captured || ball.homing) continue;
    if (force || Math.hypot(ball.vx, ball.vy) < HOME_TRIGGER * geo.panSize) {
      let best = null, bd = Infinity;
      for (const h of holes) {
        if (h.filled || reserved.has(h)) continue;
        const d = Math.hypot(h.px - ball.x, h.py - ball.y);
        if (d < bd) { bd = d; best = h; }
      }
      if (best) { ball.homing = true; ball.target = best; reserved.add(best); }
    }
  }
  for (const ball of balls) {
    if (ball.captured || !ball.homing) continue;
    if (ball.target.filled) { ball.homing = false; ball.target = null; continue; }
    const h = ball.target, dx = h.px - ball.x, dy = h.py - ball.y, d = Math.hypot(dx, dy) || 0.0001;
    if (d < captureDist) {
      ball.captured = true; ball.hole = h; h.filled = true; ball.x = h.px; ball.y = h.py; ball.vx = ball.vy = 0; ball.homing = false;
      Sound.blip(380 + (h.value || 0) * 0.2, 0.07);
    } else {
      const sp = Math.min(d, geo.panSize * HOME_SPEED);
      ball.vx = (dx / d) * sp; ball.vy = (dy / d) * sp; ball.x += ball.vx; ball.y += ball.vy;
    }
  }
}

// ---------------------------------------------------------------------------
// Main step
// ---------------------------------------------------------------------------
function step() {
  shake *= 0.88; if (bigFlash > 0) bigFlash = Math.max(0, bigFlash - 0.02);
  if (messageT > 0) messageT--;
  grid.forEach((h) => { if (h.glow > 0 && phase !== "tally" && phase !== "payout") h.glow = Math.max(0, h.glow - 0.05); });

  if (phase === "spinning" || phase === "settling") {
    const spinning = phase === "spinning";
    const b = panBounds();
    for (const ball of panBalls) {
      if (ball.captured) { ball.sink = Math.min(1, ball.sink + 0.14); continue; }
      if (ball.homing) continue;
      if (spinning) agitate(ball, geo.cx, geo.panY + geo.panSize / 2);
      stepRect(ball, b);
      if (!spinning) attract(ball, grid, geo.holeR);
    }
    ballCollisions();
    if (ovalBall.captured) ovalBall.sink = Math.min(1, ovalBall.sink + 0.14);
    else if (!ovalBall.homing) { if (spinning) agitate(ovalBall, geo.ovX, geo.ovY); stepEllipse(ovalBall); if (!spinning) attract(ovalBall, ovalHoles, geo.ovHoleR); }

    if (spinning) { if (--timer <= 0) { phase = "settling"; settleTicks = 0; } }
    else {
      const force = ++settleTicks > SETTLE_TIMEOUT;
      settleZone(panBalls, grid, geo.holeR * 0.5, force);
      settleZone([ovalBall], ovalHoles, geo.ovHoleR * 0.55, force);
      if (panBalls.every((x) => x.captured) && ovalBall.captured) { phase = "dwell"; timer = dur(T_DWELL); }
    }
  } else if (phase === "dwell") {
    if (--timer <= 0) enterTally();
  } else if (phase === "tally") {
    if (--timer <= 0) {
      revealStep();
      if (revealIndex >= result.steps.length) enterPayout();
      else timer = dur(T_TALLY);
    }
  } else if (phase === "payout") {
    payAnim = Math.min(1, payAnim + 1 / dur(T_PAYOUT));
    creditsShown = credits + Math.round(result.total * payAnim);
    if (--timer <= 0) finishPayout();
  } else if (phase === "idle") {
    if (auto) {
      if (credits < bet()) { auto = false; syncToggles(); flash("餘額不足，請投幣"); }
      else if (--autoGap <= 0) trySpin();
    }
  }

  for (let i = pops.length - 1; i >= 0; i--) { if (++pops[i].age > pops[i].life) pops.splice(i, 1); }
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.vy += 0.35; p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life--;
    if (p.life <= 0 || p.y > canvas.clientHeight + 40) particles.splice(i, 1);
  }
}

// ---------------------------------------------------------------------------
// Effects
// ---------------------------------------------------------------------------
function flash(msg) { message = msg; messageT = 110; }
function burstCoins() {
  const S = canvas.clientWidth;
  for (let i = 0; i < 60; i++) {
    const a = Math.random() * Math.PI * 2, sp = 4 + Math.random() * 9;
    particles.push({
      x: geo.cx, y: geo.cy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 6,
      rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.5, life: 70 + Math.random() * 40,
      r: S * (0.012 + Math.random() * 0.012), coin: Math.random() < 0.6,
      color: ["#ffd23f", "#2ec4b6", "#ff6b9d", "#ffffff"][(Math.random() * 4) | 0],
    });
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function render() {
  const S = canvas.clientWidth;
  ctx = mainCtx;
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.restore();
  ctx.save();
  if (shake > 0.3) ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
  ctx.drawImage(bgCanvas, 0, 0, S, S);   // cached static board
  drawHoleGlows();
  drawBalls();
  drawSpinHint(S);
  drawPops();
  ctx.restore();
  drawParticles();
  if (bigFlash > 0) { ctx.save(); ctx.globalAlpha = bigFlash * 0.45; ctx.fillStyle = "#ffd23f"; ctx.beginPath(); ctx.arc(geo.cx, geo.cy, geo.R, 0, Math.PI * 2); ctx.fill(); ctx.restore(); }
  if (messageT > 0) drawMessage(S);
}

function outlineCircle(x, y, r, lw, col) { ctx.lineWidth = lw; ctx.strokeStyle = col; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke(); }

function drawDisc(S) {
  const g = ctx.createRadialGradient(geo.cx, geo.cy * 0.6, S * 0.04, geo.cx, geo.cy, geo.R);
  g.addColorStop(0, "#ffe9a8"); g.addColorStop(0.45, "#f0c454"); g.addColorStop(0.8, "#c8922f"); g.addColorStop(1, "#7a531a");
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(geo.cx, geo.cy, geo.R - 1, 0, Math.PI * 2); ctx.fill();
  outlineCircle(geo.cx, geo.cy, geo.R - S * 0.012, S * 0.022, "#3a2606");
  outlineCircle(geo.cx, geo.cy, geo.R - S * 0.045, S * 0.01, "rgba(255,255,255,0.5)");
  drawArcText("JUDGE'S FORTUNE", geo.R - geo.R * 0.115, -Math.PI / 2, S * 0.05);
}
function drawArcText(text, radius, centerAngle, fontSize) {
  ctx.save(); ctx.translate(geo.cx, geo.cy);
  ctx.font = `900 ${fontSize}px "Arial Black", "Segoe UI", sans-serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const spacing = fontSize * 0.18, chars = [...text];
  const widths = chars.map((c) => ctx.measureText(c).width || fontSize * 0.5);
  const totalW = widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1);
  let pos = -totalW / 2;
  for (let i = 0; i < chars.length; i++) {
    const w = widths[i], a = centerAngle + (pos + w / 2) / radius;
    ctx.save(); ctx.rotate(a + Math.PI / 2); ctx.translate(0, -radius);
    ctx.lineWidth = fontSize * 0.18; ctx.strokeStyle = "#3a2606"; ctx.strokeText(chars[i], 0, 0);
    ctx.fillStyle = "#fff4cf"; ctx.fillText(chars[i], 0, 0);
    ctx.restore(); pos += w + spacing;
  }
  ctx.restore();
}
function drawOval() {
  const g = ctx.createLinearGradient(geo.ovX, geo.ovY - geo.ovRy, geo.ovX, geo.ovY + geo.ovRy);
  g.addColorStop(0, "#7a531a"); g.addColorStop(1, "#b88a36");
  ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(geo.ovX, geo.ovY, geo.ovRx, geo.ovRy, 0, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 3; ctx.strokeStyle = "#3a2606"; ctx.stroke();
  for (const h of ovalHoles) {
    drawWell(h.px, h.py, geo.ovHoleR, h.kind === "+" ? "#2ec4b6" : "#ff6b9d");
    ctx.fillStyle = h.kind === "+" ? "#8fe6ad" : "#ffb3c8";
    ctx.font = `900 ${geo.ovHoleR * 1.5}px "Arial Black", sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(h.kind, h.px, h.py + geo.ovHoleR * 0.05);
  }
}
function drawPan() {
  const r = geo.panSize * 0.09;
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r);
  const g = ctx.createLinearGradient(geo.panX, geo.panY, geo.panX, geo.panY + geo.panSize);
  g.addColorStop(0, "#5a3d12"); g.addColorStop(1, "#7a531a");
  ctx.fillStyle = g; ctx.fill();
  ctx.lineWidth = geo.panSize * 0.03; ctx.strokeStyle = "#2a1c05";
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r); ctx.stroke();
  ctx.lineWidth = 2; ctx.strokeStyle = "rgba(255,255,255,0.3)";
  roundRect(geo.panX + 3, geo.panY + 3, geo.panSize - 6, geo.panSize - 6, r); ctx.stroke();
}
function drawWell(px, py, r, ring) {
  const g = ctx.createRadialGradient(px, py - r * 0.3, 1, px, py, r);
  g.addColorStop(0, "#2a2118"); g.addColorStop(0.7, "#140f08"); g.addColorStop(1, "#050402");
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
  outlineCircle(px, py, r, Math.max(2, r * 0.16), ring);
}
function drawHolesStatic() {
  for (const h of grid) {
    drawWell(h.px, h.py, geo.holeR, CAT_COLORS[h.cat]);
    const len = String(h.value).length;
    ctx.fillStyle = CAT_COLORS[h.cat];
    ctx.font = `900 ${geo.holeR * (len > 3 ? 0.66 : len > 2 ? 0.8 : 0.98)}px "Arial Black", sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.lineWidth = geo.holeR * 0.1; ctx.strokeStyle = "rgba(0,0,0,0.6)";
    ctx.strokeText(String(h.value), h.px, h.py + geo.holeR * 0.04);
    ctx.fillText(String(h.value), h.px, h.py + geo.holeR * 0.04);
  }
}
function drawHoleGlows() {
  for (const h of grid) {
    if (h.glow <= 0) continue;
    ctx.save();
    ctx.globalAlpha = h.glow * (0.5 + 0.5 * Math.sin(tnow / 120));
    ctx.fillStyle = CAT_GLOW[h.cat];
    ctx.beginPath(); ctx.arc(h.px, h.py, geo.holeR * 1.5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
}
function drawBalls() {
  const sprCss = ballSprite.width / dpr;          // CSS size of the sprite (= ballR * 2.8)
  for (const ball of [...panBalls, ovalBall]) {
    const scale = (ball === ovalBall ? (geo.ovHoleR * 0.82) / geo.ballR : 1) * (ball.captured ? 1 - 0.25 * ball.sink : 1);
    const w = sprCss * scale;
    ctx.drawImage(ballSprite, ball.x - w / 2, ball.y - w / 2, w, w);
  }
}
function drawSpinHint(S) {
  if (phase !== "idle") return;
  const pulse = 0.5 + 0.5 * Math.sin(tnow / 350);
  ctx.save();
  ctx.globalAlpha = 0.5 + pulse * 0.4;
  ctx.font = `900 ${S * 0.04}px "Arial Black", sans-serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineWidth = S * 0.012; ctx.strokeStyle = "#3a2606";
  ctx.strokeText("▼ 按 SPIN ▼", geo.cx, geo.cy + geo.R * 0.78);
  ctx.fillStyle = "#fff4cf"; ctx.fillText("▼ 按 SPIN ▼", geo.cx, geo.cy + geo.R * 0.78);
  ctx.restore();
}
function drawPops() {
  ctx.save(); ctx.textAlign = "center"; ctx.textBaseline = "middle";
  for (const p of pops) {
    if (p.age < 0) continue;
    const t = p.age / p.life; ctx.globalAlpha = 1 - t * t;
    const base = p.mega ? geo.panSize * 0.2 : p.big ? geo.panSize * 0.12 : geo.panSize * 0.08;
    const size = base * (1 + t * 0.4);
    ctx.font = `900 ${size}px "Arial Black", sans-serif`;
    ctx.lineWidth = size * 0.14; ctx.strokeStyle = "#1a1205";
    const y = p.y - t * geo.panSize * (p.mega ? 0.06 : 0.22);
    ctx.strokeText(p.text, p.x, y); ctx.fillStyle = p.color; ctx.fillText(p.text, p.x, y);
  }
  ctx.restore();
}
function drawParticles() {
  for (const p of particles) {
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
    if (p.coin) {
      ctx.fillStyle = "#ffd23f"; ctx.strokeStyle = "#b8860b"; ctx.lineWidth = p.r * 0.25;
      ctx.beginPath(); ctx.ellipse(0, 0, p.r, p.r * (0.6 + 0.4 * Math.abs(Math.cos(p.rot))), 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else { ctx.fillStyle = p.color; ctx.fillRect(-p.r, -p.r * 0.6, p.r * 2, p.r * 1.2); }
    ctx.restore();
  }
}
function drawMessage(S) {
  ctx.save(); ctx.globalAlpha = Math.min(1, messageT / 30);
  ctx.font = `900 ${S * 0.05}px "Arial Black", sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.lineWidth = S * 0.014; ctx.strokeStyle = "#1a1205"; ctx.strokeText(message, geo.cx, geo.cy);
  ctx.fillStyle = "#ff6b9d"; ctx.fillText(message, geo.cx, geo.cy); ctx.restore();
}
function roundRect(x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// ---------------------------------------------------------------------------
// HUD / controls
// ---------------------------------------------------------------------------
function updateHUD() {
  els.credits.textContent = String(Math.round(phase === "payout" ? creditsShown : credits));
  els.bet.textContent = String(bet());
  els.win.textContent = String(lastWin);
}
function syncToggles() {
  const a = document.getElementById("autoBtn"), t = document.getElementById("turboBtn");
  a.classList.toggle("on", auto); a.textContent = auto ? "AUTO ●" : "AUTO";
  t.classList.toggle("on", turbo); t.textContent = turbo ? "⚡ 加速 ●" : "⚡ 加速";
}

document.getElementById("spinBtn").addEventListener("click", () => trySpin());
document.getElementById("autoBtn").addEventListener("click", () => { auto = !auto; if (auto && phase === "idle") autoGap = 1; syncToggles(); });
document.getElementById("turboBtn").addEventListener("click", () => { turbo = !turbo; syncToggles(); });
document.getElementById("betUp").addEventListener("click", () => { betIndex = (betIndex + 1) % BETS.length; save("ljp_betidx", betIndex); updateHUD(); });
document.getElementById("betDown").addEventListener("click", () => { betIndex = (betIndex - 1 + BETS.length) % BETS.length; save("ljp_betidx", betIndex); updateHUD(); });
document.getElementById("coinBtn").addEventListener("click", () => { credits += TOPUP; save("ljp_credits", credits); creditsShown = credits; updateHUD(); Sound.ensure(); Sound.blip(880, 0.08); flash("投幣 +" + TOPUP); });
const soundBtn = document.getElementById("soundBtn");
soundBtn.addEventListener("click", () => { Sound.muted = !Sound.muted; soundBtn.textContent = Sound.muted ? "🔇" : "🔊"; soundBtn.classList.toggle("off", Sound.muted); });
window.addEventListener("keydown", (e) => { if (e.code === "Space") { e.preventDefault(); trySpin(); } });
canvas.addEventListener("click", () => trySpin());
window.addEventListener("resize", layout);

// ---------------------------------------------------------------------------
// Loop
// ---------------------------------------------------------------------------
// Animating only when something is actually moving keeps idle CPU near zero.
function isActive() {
  return phase !== "idle" || auto || particles.length > 0 || pops.length > 0 ||
    shake > 0.3 || bigFlash > 0.01 || messageT > 0;
}

let acc = 0, last = performance.now(), idleFrame = 0;
const STEP_MS = 1000 / 60;
function loop(now) {
  requestAnimationFrame(loop);
  if (document.hidden) { last = now; return; }   // pause in background tabs
  tnow = now; acc += now - last; last = now; if (acc > 250) acc = 250;
  while (acc >= STEP_MS) { step(); acc -= STEP_MS; }
  if (isActive()) { idleFrame = 0; render(); if (phase === "payout" || phase === "spinning") updateHUD(); }
  else if ((idleFrame++ & 5) === 0) render();    // ~10fps for the idle SPIN pulse
}
newGame(); syncToggles(); requestAnimationFrame(loop);
