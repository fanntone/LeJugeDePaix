"use strict";

/* ============================================================
   Le Juge de Paix — single-player mechanical-roulette remake.

   The antique device (read frame-by-frame from the source video):
   - A sealed brass disc. A square pan holds 3 loose steel balls and
     has 7 numbered scoring holes (1000/500/250/100/50/30/10).
   - A separate oval above holds 1 ball + two holes "+" / "-".
   - A spring PLUNGER at the bottom spins a roller behind the holes;
     holding it agitates every ball. On release the balls settle into
     holes. Score = sum of scoring holes hit, then the oval ball's
     hole modifies it: "+" doubles, "-" halves.
   ============================================================ */

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

const PAN_HOLES = [
  { value: 1000, x: 0.50, y: 0.16 },
  { value: 250,  x: 0.21, y: 0.37 },
  { value: 500,  x: 0.79, y: 0.37 },
  { value: 10,   x: 0.50, y: 0.50 },
  { value: 30,   x: 0.21, y: 0.63 },
  { value: 50,   x: 0.79, y: 0.63 },
  { value: 100,  x: 0.50, y: 0.84 },
];
const PAN_BALLS = 3;
const TOP3 = 1000 + 500 + 250;

const OVAL_HOLES = [
  { kind: "+", x: 0.32, y: 0.5, mult: 2 },
  { kind: "−", x: 0.68, y: 0.5, mult: 0.5 },
];

// Physics (pan-relative units, one step = 1/60 s). No directional gravity:
// motion comes only from the roller agitation, then friction settles it.
const FRICTION = 0.951;
const WALL_BOUNCE = 0.42;
const BALL_BOUNCE = 0.5;
const SPIN_JITTER = 0.011;
const SPIN_SWIRL = 0.018;
const HOME_TRIGGER = 0.013; // below this speed a ball rolls into a hole
const HOME_SPEED = 0.026;   // homing travel toward chosen hole
const SETTLE_TIMEOUT = 600; // safety: force homing after this many steps

const geo = {
  cx: 0, cy: 0, R: 0,
  panX: 0, panY: 0, panSize: 0, wall: 0, ballR: 0, holeR: 0,
  ovX: 0, ovY: 0, ovRx: 0, ovRy: 0, ovHoleR: 0,
  plungerX: 0, plungerY: 0, plungerR: 0,
};

let panBalls = [];
let ovalBall = null;
let panHoles = [];
let ovalHoles = [];
let phase = "idle";       // idle | spinning | settling
let settleTicks = 0;
let plungerPress = 0;
let roundScore = 0;
let roundMult = 1;
let best = Number(localStorage.getItem("ljp_best2") || 0);
let pops = [];            // floating score text
let jackpotFlash = 0;     // 0..1 gold flash timer
let tnow = 0;

const els = {
  round: document.getElementById("round"),
  mult: document.getElementById("mult"),
  best: document.getElementById("best"),
  overlay: document.getElementById("overlay"),
  overlayTitle: document.getElementById("overlay-title"),
  overlayText: document.getElementById("overlay-text"),
};

// ---------------------------------------------------------------------------
// Audio (optional, WebAudio beeps — no assets)
// ---------------------------------------------------------------------------
const Sound = {
  ctx: null, muted: false,
  ensure() { if (!this.ctx) this.ctx = new (window.AudioContext || window.webkitAudioContext)(); },
  blip(freq, dur = 0.08, type = "triangle", gain = 0.18) {
    if (this.muted || !this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.ctx.destination);
    o.start(t); o.stop(t + dur);
  },
  capture(value) {
    const map = { 10: 392, 30: 440, 50: 494, 100: 523, 250: 587, 500: 659, 1000: 784 };
    this.blip(map[value] || 440, 0.09);
  },
  chime(arr, step = 0.09) { arr.forEach((f, i) => setTimeout(() => this.blip(f, 0.16, "sine", 0.16), i * step * 1000)); },
};

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------
function layout() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssSize = canvas.clientWidth || 560;
  canvas.width = Math.round(cssSize * dpr);
  canvas.height = Math.round(cssSize * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const S = cssSize;
  geo.cx = S / 2; geo.cy = S / 2; geo.R = S / 2;
  geo.panSize = S * 0.50;
  geo.panX = geo.cx - geo.panSize / 2;
  geo.panY = geo.cy - geo.panSize / 2 + S * 0.07;
  geo.wall = geo.panSize * 0.06;
  geo.ballR = geo.panSize * 0.072;
  geo.holeR = geo.panSize * 0.085;

  geo.ovRx = geo.panSize * 0.46;
  geo.ovRy = S * 0.085;
  geo.ovX = geo.cx;
  geo.ovY = geo.panY - geo.ovRy - S * 0.05;
  geo.ovHoleR = geo.ovRy * 0.5;

  geo.plungerR = S * 0.052;
  geo.plungerX = geo.cx;
  geo.plungerY = geo.cy + geo.R * 0.80;

  panHoles.forEach((h) => { h.px = geo.panX + h.x * geo.panSize; h.py = geo.panY + h.y * geo.panSize; });
  ovalHoles.forEach((h) => { h.px = geo.ovX + (h.x - 0.5) * 2 * geo.ovRx; h.py = geo.ovY + (h.y - 0.5) * 2 * geo.ovRy; });
}

function panBounds() {
  const m = geo.wall + geo.ballR;
  return { left: geo.panX + m, right: geo.panX + geo.panSize - m, top: geo.panY + m, bottom: geo.panY + geo.panSize - m };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
function freshBall(x, y) {
  return { x, y, vx: 0, vy: 0, captured: false, hole: null, sink: 0, homing: false, target: null };
}

function newGame() {
  panHoles = PAN_HOLES.map((d) => ({ ...d, filled: false }));
  ovalHoles = OVAL_HOLES.map((d) => ({ ...d, filled: false }));
  layout();
  const b = panBounds();
  panBalls = [];
  for (let i = 0; i < PAN_BALLS; i++) {
    panBalls.push(freshBall(b.left + Math.random() * (b.right - b.left), b.top + Math.random() * (b.bottom - b.top)));
  }
  ovalBall = freshBall(geo.ovX, geo.ovY);
  phase = "idle"; roundScore = 0; roundMult = 1; pops = []; jackpotFlash = 0;
  hideOverlay(); updateHUD();
}

// ---------------------------------------------------------------------------
// Spin control
// ---------------------------------------------------------------------------
function startSpin() {
  if (phase === "spinning") return;
  Sound.ensure();
  phase = "spinning"; settleTicks = 0; pops = [];
  panHoles.forEach((h) => (h.filled = false));
  ovalHoles.forEach((h) => (h.filled = false));
  [...panBalls, ovalBall].forEach((ball) => {
    ball.captured = false; ball.hole = null; ball.sink = 0; ball.homing = false; ball.target = null;
    const a = Math.random() * Math.PI * 2, m = geo.panSize * 0.02;
    ball.vx += Math.cos(a) * m; ball.vy += Math.sin(a) * m;
  });
  Sound.blip(180, 0.05, "square", 0.12);
  updateHUD();
}
function endSpin() { if (phase === "spinning") { phase = "settling"; settleTicks = 0; } }

// ---------------------------------------------------------------------------
// Physics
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
  ball.vx *= FRICTION; ball.vy *= FRICTION;
  ball.x += ball.vx; ball.y += ball.vy;
  if (ball.x < b.left)  { ball.x = b.left;  ball.vx = -ball.vx * WALL_BOUNCE; }
  if (ball.x > b.right) { ball.x = b.right; ball.vx = -ball.vx * WALL_BOUNCE; }
  if (ball.y < b.top)   { ball.y = b.top;   ball.vy = -ball.vy * WALL_BOUNCE; }
  if (ball.y > b.bottom){ ball.y = b.bottom;ball.vy = -ball.vy * WALL_BOUNCE; }
}

function stepEllipse(ball) {
  ball.vx *= FRICTION; ball.vy *= FRICTION;
  ball.x += ball.vx; ball.y += ball.vy;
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
    const a = panBalls[i];
    if (a.captured || a.homing) continue;
    for (let j = i + 1; j < panBalls.length; j++) {
      const c = panBalls[j];
      if (c.captured || c.homing) continue;
      const dx = c.x - a.x, dy = c.y - a.y, dist = Math.hypot(dx, dy), min = geo.ballR * 2;
      if (dist > 0 && dist < min) {
        const nx = dx / dist, ny = dy / dist, overlap = (min - dist) / 2;
        a.x -= nx * overlap; a.y -= ny * overlap; c.x += nx * overlap; c.y += ny * overlap;
        const av = a.vx * nx + a.vy * ny, cv = c.vx * nx + c.vy * ny, t = (cv - av) * BALL_BOUNCE;
        a.vx += nx * t; a.vy += ny * t; c.vx -= nx * t; c.vy -= ny * t;
        if (Math.abs(av - cv) > geo.panSize * 0.02) Sound.blip(220 + Math.random() * 60, 0.03, "square", 0.05);
      }
    }
  }
}

// Once slow, each ball homes to its nearest empty hole so it never strands on
// the flat. Holes are reserved so two balls never fight for the same one.
function settleZone(balls, holes, captureDist, force) {
  const reserved = new Set();
  balls.forEach((b) => { if (b.homing && b.target) reserved.add(b.target); });
  for (const ball of balls) {
    if (ball.captured || ball.homing) continue;
    const speed = Math.hypot(ball.vx, ball.vy);
    if (force || speed < HOME_TRIGGER * geo.panSize) {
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
      ball.captured = true; ball.hole = h; h.filled = true;
      ball.x = h.px; ball.y = h.py; ball.vx = ball.vy = 0; ball.homing = false;
      onCapture(h);
    } else {
      const sp = Math.min(d, geo.panSize * HOME_SPEED);
      ball.vx = (dx / d) * sp; ball.vy = (dy / d) * sp; ball.x += ball.vx; ball.y += ball.vy;
    }
  }
}

function onCapture(h) {
  if (h.value !== undefined) {
    pops.push({ x: h.px, y: h.py, text: "+" + h.value, age: 0, color: h.value >= 500 ? "#ffd76b" : "#f3ecd8" });
    Sound.capture(h.value);
    if (h.value === 1000) jackpotFlash = 1;
  } else {
    pops.push({ x: h.px, y: h.py, text: h.kind, age: 0, color: h.kind === "+" ? "#7ee0a0" : "#e07e7e" });
    Sound.blip(h.kind === "+" ? 880 : 300, 0.12, "sine", 0.16);
  }
}

function step() {
  const spinning = phase === "spinning", settling = phase === "settling";
  plungerPress = spinning ? Math.min(1, plungerPress + 0.2) : Math.max(0, plungerPress - 0.15);
  if (jackpotFlash > 0) jackpotFlash = Math.max(0, jackpotFlash - 0.02);

  const b = panBounds();
  for (const ball of panBalls) {
    if (ball.captured) { ball.sink = Math.min(1, ball.sink + 0.12); continue; }
    if (ball.homing) continue;
    if (spinning) agitate(ball, geo.cx, geo.panY + geo.panSize / 2);
    stepRect(ball, b);
    if (settling) attract(ball, panHoles, geo.holeR);
  }
  ballCollisions();

  if (ovalBall.captured) ovalBall.sink = Math.min(1, ovalBall.sink + 0.12);
  else if (!ovalBall.homing) {
    if (spinning) agitate(ovalBall, geo.ovX, geo.ovY);
    stepEllipse(ovalBall);
    if (settling) attract(ovalBall, ovalHoles, geo.ovHoleR);
  }

  if (settling) {
    const force = ++settleTicks > SETTLE_TIMEOUT;
    settleZone(panBalls, panHoles, geo.holeR * 0.5, force);
    settleZone([ovalBall], ovalHoles, geo.ovHoleR * 0.55, force);
    if (panBalls.every((x) => x.captured) && ovalBall.captured) finishSpin();
  }

  for (let i = pops.length - 1; i >= 0; i--) { if (++pops[i].age > 70) pops.splice(i, 1); }
}

function finishSpin() {
  phase = "idle";
  const sum = panHoles.reduce((s, h) => s + (h.filled ? h.value : 0), 0);
  const oHole = ovalHoles.find((h) => h.filled);
  const mult = oHole ? oHole.mult : 1;
  const total = Math.round(sum * mult);
  const record = total > best;
  roundScore = total; roundMult = mult;
  if (record) { best = total; localStorage.setItem("ljp_best2", String(best)); }
  updateHUD();

  const jackpot = panHoles.find((h) => h.value === 1000 && h.filled);
  let title = "結算";
  if (sum >= TOP3 && mult >= 2) { title = "🎉 頭獎 ×2！"; Sound.chime([523, 659, 784, 1046]); }
  else if (jackpot) { title = "💰 命中 1000！"; Sound.chime([659, 880]); }
  else if (record) { title = "✨ 新紀錄！"; Sound.chime([587, 784]); }
  else { Sound.chime([494, 392]); }
  if (record && title === "結算") title = "✨ 新紀錄！";

  els.overlayTitle.textContent = title;
  els.overlayText.innerHTML =
    `計分孔 <b>${sum}</b> &nbsp;×&nbsp; 加成 <b>${mult === 0.5 ? "÷2" : "×2"}</b> &nbsp;=&nbsp; <b style="color:#ffd76b;font-size:1.3em">${total}</b>` +
    (record ? `<br><span style="color:#7ee0a0">打破最佳紀錄！</span>` : `<br><span class="muted">最佳 ${best}</span>`);
  pops.push({ x: geo.cx, y: geo.panY + geo.panSize / 2, text: String(total), age: -10, big: true, color: "#ffd76b" });
  els.overlay.classList.remove("hidden");
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function render() {
  const S = canvas.clientWidth;
  ctx.clearRect(0, 0, S, S);
  drawDisc(S);
  drawJudge();
  drawOval();
  drawPan();
  drawPanHoles();
  drawBalls();
  drawPlunger();
  drawPops();
  if (jackpotFlash > 0) {
    ctx.save();
    ctx.globalAlpha = jackpotFlash * 0.5;
    ctx.fillStyle = "#ffd76b";
    ctx.beginPath(); ctx.arc(geo.cx, geo.cy, geo.R, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
}

function drawDisc(S) {
  const g = ctx.createRadialGradient(geo.cx, geo.cy * 0.62, S * 0.04, geo.cx, geo.cy, geo.R);
  g.addColorStop(0, "#f6e9c4"); g.addColorStop(0.4, "#dcc07d");
  g.addColorStop(0.75, "#b08f49"); g.addColorStop(1, "#6f561f");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(geo.cx, geo.cy, geo.R - 1, 0, Math.PI * 2); ctx.fill();

  ctx.lineWidth = Math.max(2, S * 0.02); ctx.strokeStyle = "rgba(255,248,220,0.45)";
  ctx.beginPath(); ctx.arc(geo.cx, geo.cy, geo.R - geo.R * 0.035, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = Math.max(1, S * 0.012); ctx.strokeStyle = "rgba(70,50,15,0.5)";
  ctx.beginPath(); ctx.arc(geo.cx, geo.cy, geo.R - geo.R * 0.075, 0, Math.PI * 2); ctx.stroke();

  drawArcText("LE JUGE DE PAIX", geo.R - geo.R * 0.12, -Math.PI / 2, S * 0.046);
  // DÉPOSÉ — small, horizontal, no overlap
  ctx.save();
  ctx.fillStyle = "rgba(70,52,20,0.6)";
  ctx.font = `700 ${S * 0.026}px "Times New Roman", serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText("D É P O S É", geo.cx, geo.cy + geo.R * 0.88);
  ctx.restore();
}

function drawArcText(text, radius, centerAngle, fontSize) {
  ctx.save();
  ctx.translate(geo.cx, geo.cy);
  ctx.font = `700 ${fontSize}px "Times New Roman", serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const spacing = fontSize * 0.22;
  const chars = [...text];
  const widths = chars.map((c) => ctx.measureText(c).width || fontSize * 0.5);
  const totalW = widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1);
  let pos = -totalW / 2;
  for (let i = 0; i < chars.length; i++) {
    const w = widths[i];
    const a = centerAngle + (pos + w / 2) / radius;
    ctx.save();
    ctx.rotate(a + Math.PI / 2);
    ctx.translate(0, -radius);
    ctx.fillStyle = "rgba(255,250,235,0.4)"; ctx.fillText(chars[i], 0, fontSize * 0.06);
    ctx.fillStyle = "rgba(64,46,18,0.85)"; ctx.fillText(chars[i], 0, 0);
    ctx.restore();
    pos += w + spacing;
  }
  ctx.restore();
}

function drawJudge() {
  const S = canvas.clientWidth;
  ctx.save();
  ctx.globalAlpha = 0.14;
  ctx.translate(geo.cx - geo.panSize * 0.66, geo.cy - S * 0.02);
  ctx.fillStyle = "#5a4420"; ctx.strokeStyle = "rgba(255,245,215,0.3)"; ctx.lineWidth = 1.5;
  const u = S * 0.012;
  ctx.beginPath();
  ctx.moveTo(-3 * u, -2 * u);
  ctx.quadraticCurveTo(-5 * u, 6 * u, -3 * u, 9 * u);
  ctx.lineTo(3 * u, 9 * u);
  ctx.quadraticCurveTo(5 * u, 6 * u, 3 * u, -2 * u);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, -4 * u, 2.4 * u, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillRect(-2.6 * u, -8 * u, 5.2 * u, 2.4 * u);
  ctx.restore();
}

function drawWell(px, py, r) {
  const g = ctx.createRadialGradient(px, py - r * 0.3, 1, px, py, r);
  g.addColorStop(0, "#3a3225"); g.addColorStop(0.6, "#1c160e"); g.addColorStop(1, "#070503");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = Math.max(1, r * 0.08); ctx.strokeStyle = "rgba(255,240,200,0.22)";
  ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.stroke();
}

function drawOval() {
  const g = ctx.createRadialGradient(geo.ovX, geo.ovY - geo.ovRy * 0.4, 2, geo.ovX, geo.ovY, geo.ovRx);
  g.addColorStop(0, "#9b8047"); g.addColorStop(1, "#c2a868");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.ellipse(geo.ovX, geo.ovY, geo.ovRx, geo.ovRy, 0, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 2.5; ctx.strokeStyle = "rgba(60,42,16,0.5)"; ctx.stroke();
  ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(255,248,220,0.4)";
  ctx.beginPath(); ctx.ellipse(geo.ovX, geo.ovY, geo.ovRx - 3, geo.ovRy - 3, 0, 0, Math.PI * 2); ctx.stroke();

  for (const h of ovalHoles) {
    drawWell(h.px, h.py, geo.ovHoleR);
    ctx.fillStyle = h.kind === "+" ? "#8fe6ad" : "#e89494";
    ctx.font = `700 ${geo.ovHoleR * 1.4}px "Segoe UI", sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(h.kind, h.px, h.py + geo.ovHoleR * 0.05);
  }
}

function drawPan() {
  const r = geo.panSize * 0.1;
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r);
  const g = ctx.createLinearGradient(geo.panX, geo.panY, geo.panX, geo.panY + geo.panSize);
  g.addColorStop(0, "#c7ab6c"); g.addColorStop(0.5, "#d8bf83"); g.addColorStop(1, "#c3a564");
  ctx.fillStyle = g; ctx.fill();

  ctx.save();
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r); ctx.clip();
  ctx.lineWidth = geo.wall; ctx.strokeStyle = "rgba(60,42,16,0.5)";
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r); ctx.stroke();
  ctx.restore();

  ctx.lineWidth = 2.5; ctx.strokeStyle = "rgba(255,248,220,0.5)";
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r); ctx.stroke();
}

function drawPanHoles() {
  for (const h of panHoles) {
    drawWell(h.px, h.py, geo.holeR);
    if (!h.filled) {
      ctx.fillStyle = h.value >= 500 ? "#e7c067" : "#b69a5e";
      const len = String(h.value).length;
      ctx.font = `700 ${geo.holeR * (len > 3 ? 0.62 : len > 2 ? 0.74 : 0.9)}px "Times New Roman", serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(String(h.value), h.px, h.py + geo.holeR * 0.04);
    }
  }
}

function drawBalls() {
  for (const ball of [...panBalls, ovalBall]) {
    const baseR = ball === ovalBall ? geo.ovHoleR * 0.86 : geo.ballR;
    const r = ball.captured ? baseR * (1 - 0.28 * ball.sink) : baseR;
    ctx.beginPath(); ctx.fillStyle = "rgba(0,0,0,0.4)";
    ctx.ellipse(ball.x + r * 0.18, ball.y + r * 0.28, r * 0.95, r * 0.7, 0, 0, Math.PI * 2); ctx.fill();
    const g = ctx.createRadialGradient(ball.x - r * 0.35, ball.y - r * 0.4, r * 0.1, ball.x, ball.y, r);
    g.addColorStop(0, "#ffffff"); g.addColorStop(0.25, "#dce0e4");
    g.addColorStop(0.65, "#828890"); g.addColorStop(1, "#383c42");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(ball.x, ball.y, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.beginPath(); ctx.arc(ball.x - r * 0.32, ball.y - r * 0.38, r * 0.17, 0, Math.PI * 2); ctx.fill();
  }
}

function drawPlunger() {
  const x = geo.plungerX, y = geo.plungerY + plungerPress * geo.plungerR * 0.45;
  // idle pulse ring inviting a press
  if (phase === "idle") {
    const pulse = 0.5 + 0.5 * Math.sin(tnow / 350);
    ctx.save();
    ctx.globalAlpha = 0.25 + pulse * 0.3;
    ctx.strokeStyle = "#ffe08a"; ctx.lineWidth = 2 + pulse * 3;
    ctx.beginPath(); ctx.arc(x, geo.plungerY, geo.plungerR * (1.25 + pulse * 0.25), 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }
  ctx.fillStyle = "rgba(40,28,8,0.45)";
  ctx.beginPath(); ctx.ellipse(x, geo.plungerY, geo.plungerR * 1.25, geo.plungerR * 0.75, 0, 0, Math.PI * 2); ctx.fill();
  const g = ctx.createRadialGradient(x - geo.plungerR * 0.3, y - geo.plungerR * 0.3, 2, x, y, geo.plungerR);
  g.addColorStop(0, "#fff3d4"); g.addColorStop(0.55, "#dcc07d"); g.addColorStop(1, "#8a6d2f");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, geo.plungerR, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = "rgba(60,42,16,0.6)"; ctx.stroke();
  ctx.fillStyle = "#5a3f12";
  ctx.font = `800 ${geo.plungerR * 0.52}px "Segoe UI", sans-serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText("SPIN", x, y);
}

function drawPops() {
  ctx.save();
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  for (const p of pops) {
    if (p.age < 0) continue;
    const t = p.age / 70;
    ctx.globalAlpha = 1 - t;
    const size = (p.big ? geo.panSize * 0.22 : geo.panSize * 0.09) * (1 + t * 0.5);
    ctx.font = `800 ${size}px "Segoe UI", sans-serif`;
    ctx.fillStyle = p.color;
    ctx.strokeStyle = "rgba(0,0,0,0.5)"; ctx.lineWidth = size * 0.06;
    const y = p.y - t * geo.panSize * (p.big ? 0.05 : 0.3);
    ctx.strokeText(p.text, p.x, y); ctx.fillText(p.text, p.x, y);
  }
  ctx.restore();
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------------------------------------------------------------------------
// HUD
// ---------------------------------------------------------------------------
function updateHUD() {
  els.round.textContent = phase === "spinning" ? "…" : String(roundScore);
  els.mult.textContent = roundMult === 0.5 ? "÷2" : roundMult === 2 ? "×2" : "×1";
  els.mult.style.color = roundMult === 0.5 ? "#e89494" : roundMult === 2 ? "#8fe6ad" : "";
  els.best.textContent = String(best);
}
function hideOverlay() { els.overlay.classList.add("hidden"); }

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
function pressDown(e) { if (e) e.preventDefault(); hideOverlay(); startSpin(); }
function pressUp(e) { if (e) e.preventDefault(); endSpin(); }

const spinBtn = document.getElementById("spinBtn");
spinBtn.addEventListener("pointerdown", (e) => { spinBtn.setPointerCapture(e.pointerId); pressDown(e); });
spinBtn.addEventListener("pointerup", pressUp);
spinBtn.addEventListener("pointercancel", pressUp);
spinBtn.addEventListener("pointerleave", (e) => { if (phase === "spinning") pressUp(e); });

canvas.addEventListener("pointerdown", (e) => {
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  if (Math.hypot(x - geo.plungerX, y - geo.plungerY) < geo.plungerR * 1.6) {
    canvas.setPointerCapture(e.pointerId); canvas._spin = true; pressDown(e);
  }
});
canvas.addEventListener("pointerup", (e) => { if (canvas._spin) { canvas._spin = false; pressUp(e); } });
canvas.addEventListener("pointercancel", (e) => { if (canvas._spin) { canvas._spin = false; pressUp(e); } });

window.addEventListener("keydown", (e) => { if (e.code === "Space" && !e.repeat) { e.preventDefault(); pressDown(); } });
window.addEventListener("keyup", (e) => { if (e.code === "Space") { e.preventDefault(); pressUp(); } });

document.getElementById("newGame").addEventListener("click", newGame);
document.getElementById("overlay-btn").addEventListener("click", hideOverlay);
const soundBtn = document.getElementById("soundBtn");
soundBtn.addEventListener("click", () => {
  Sound.muted = !Sound.muted;
  soundBtn.textContent = Sound.muted ? "🔇 音效" : "🔊 音效";
  soundBtn.classList.toggle("off", Sound.muted);
});
window.addEventListener("resize", layout);

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
let acc = 0, last = performance.now();
const STEP_MS = 1000 / 60;
function loop(now) {
  tnow = now;
  acc += now - last; last = now;
  if (acc > 250) acc = 250;
  while (acc >= STEP_MS) { step(); acc -= STEP_MS; }
  if (phase === "spinning") updateHUD();
  render();
  requestAnimationFrame(loop);
}

newGame();
requestAnimationFrame(loop);
