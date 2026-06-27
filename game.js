"use strict";

/* ============================================================
   Le Juge de Paix — single-player mechanical-roulette remake.

   How the antique device works (read frame-by-frame from video):
   - A sealed metal disc. A square pan holds 3 loose steel balls
     and has 7 numbered scoring holes (1000/500/250/100/50/30/10).
   - A separate oval above it holds 1 ball and two holes: "+" / "-".
   - A spring PLUNGER at the bottom spins a roller behind the holes;
     pressing it agitates every ball. When they settle, the balls
     drop into holes. Score = sum of scoring holes that caught a
     ball, modified by where the oval ball lands (+ doubles, - halves).
   ============================================================ */

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

// ---- Scoring-pan holes: hexagon + centre, normalised to the pan [0..1].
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
const TOP3 = 1000 + 500 + 250; // best a 3-ball spin can hit in the pan

// ---- Oval bonus zone: "+" (left) doubles, "-" (right) halves the spin.
const OVAL_HOLES = [
  { kind: "+", x: 0.34, y: 0.55, mult: 2 },
  { kind: "-", x: 0.60, y: 0.62, mult: 0.5 },
];

// ---- Physics (units are pan-relative; one step = 1/60 s). No gravity:
// motion comes only from the roller agitation, then friction settles it.
const FRICTION = 0.951;
const WALL_BOUNCE = 0.42;
const BALL_BOUNCE = 0.5;
const SPIN_JITTER = 0.011;   // random kick per ball per step while spinning
const SPIN_SWIRL = 0.018;    // tangential push (the spinning roller)
const CAPTURE_SPEED = 0.012; // must be slower than this to drop into a hole
const SETTLE_SPEED = 0.004;  // below this a ball counts as "stopped"
const SETTLE_FRAMES = 22;    // consecutive stopped frames before scoring

// ---- Geometry (pixels), recomputed on resize.
const geo = {
  cx: 0, cy: 0, R: 0,
  panX: 0, panY: 0, panSize: 0, wall: 0, ballR: 0, holeR: 0,
  ovX: 0, ovY: 0, ovRx: 0, ovRy: 0, ovHoleR: 0,
  plungerX: 0, plungerY: 0, plungerR: 0,
};

// ---- State
let panBalls = [];
let ovalBall = null;
let panHoles = [];
let ovalHoles = [];
let phase = "idle";          // idle | spinning | settling
let settleCount = 0;
let plungerPress = 0;        // 0..1 button animation
let roundScore = 0;
let roundMult = 1;
let best = Number(localStorage.getItem("ljp_best2") || 0);
let lastResult = null;       // {sum, mult, total} for display

const els = {
  round: document.getElementById("round"),
  mult: document.getElementById("mult"),
  best: document.getElementById("best"),
  overlay: document.getElementById("overlay"),
  overlayTitle: document.getElementById("overlay-title"),
  overlayText: document.getElementById("overlay-text"),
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
  geo.cx = S / 2;
  geo.cy = S / 2;
  geo.R = S / 2;

  geo.panSize = S * 0.50;
  geo.panX = geo.cx - geo.panSize / 2;
  geo.panY = geo.cy - geo.panSize / 2 + S * 0.07;
  geo.wall = geo.panSize * 0.06;
  geo.ballR = geo.panSize * 0.072;
  geo.holeR = geo.panSize * 0.082;

  geo.ovRx = geo.panSize * 0.46;
  geo.ovRy = S * 0.085;
  geo.ovX = geo.cx;
  geo.ovY = geo.panY - geo.ovRy - S * 0.045;
  geo.ovHoleR = geo.ovRy * 0.42;

  geo.plungerR = S * 0.05;
  geo.plungerX = geo.cx;
  geo.plungerY = geo.cy + geo.R * 0.80;

  panHoles.forEach((h) => {
    h.px = geo.panX + h.x * geo.panSize;
    h.py = geo.panY + h.y * geo.panSize;
  });
  ovalHoles.forEach((h) => {
    h.px = geo.ovX + (h.x - 0.5) * 2 * geo.ovRx;
    h.py = geo.ovY + (h.y - 0.5) * 2 * geo.ovRy;
  });
}

function panBounds() {
  const m = geo.wall + geo.ballR;
  return {
    left: geo.panX + m, right: geo.panX + geo.panSize - m,
    top: geo.panY + m, bottom: geo.panY + geo.panSize - m,
  };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
function newGame() {
  panHoles = PAN_HOLES.map((d) => ({ ...d, filled: false }));
  ovalHoles = OVAL_HOLES.map((d) => ({ ...d, filled: false }));
  layout();

  const b = panBounds();
  panBalls = [];
  for (let i = 0; i < PAN_BALLS; i++) {
    panBalls.push({
      x: b.left + Math.random() * (b.right - b.left),
      y: b.top + Math.random() * (b.bottom - b.top),
      vx: 0, vy: 0, captured: false, hole: null, sink: 0,
    });
  }
  ovalBall = { x: geo.ovX, y: geo.ovY, vx: 0, vy: 0, captured: false, hole: null, sink: 0 };

  phase = "idle";
  roundScore = 0;
  roundMult = 1;
  lastResult = null;
  hideOverlay();
  updateHUD();
}

// ---------------------------------------------------------------------------
// Spin control (the plunger)
// ---------------------------------------------------------------------------
function startSpin() {
  if (phase === "spinning") return;
  phase = "spinning";
  settleCount = 0;
  lastResult = null;
  // eject everything and clear the board
  panHoles.forEach((h) => (h.filled = false));
  ovalHoles.forEach((h) => (h.filled = false));
  [...panBalls, ovalBall].forEach((ball) => {
    ball.captured = false; ball.hole = null; ball.sink = 0;
    const a = Math.random() * Math.PI * 2;
    const m = geo.panSize * 0.02;
    ball.vx += Math.cos(a) * m;
    ball.vy += Math.sin(a) * m;
  });
  updateHUD();
}

function endSpin() {
  if (phase !== "spinning") return;
  phase = "settling";
  settleCount = 0;
}

// ---------------------------------------------------------------------------
// Physics
// ---------------------------------------------------------------------------
function agitate(ball, cx, cy) {
  // random jitter
  const ja = Math.random() * Math.PI * 2;
  ball.vx += Math.cos(ja) * geo.panSize * SPIN_JITTER;
  ball.vy += Math.sin(ja) * geo.panSize * SPIN_JITTER;
  // tangential swirl around the zone centre (the roller dragging the balls)
  const dx = ball.x - cx, dy = ball.y - cy;
  const r = Math.hypot(dx, dy) || 1;
  ball.vx += (-dy / r) * geo.panSize * SPIN_SWIRL;
  ball.vy += (dx / r) * geo.panSize * SPIN_SWIRL;
}

function attractAndCapture(ball, holes, holeR, allowCapture) {
  for (const h of holes) {
    if (h.filled) continue;
    const dx = h.px - ball.x, dy = h.py - ball.y;
    const d = Math.hypot(dx, dy);
    if (d < holeR * 1.7 && d > 0.0001) {
      const pull = (1 - d / (holeR * 1.7)) * geo.panSize * 0.0008;
      ball.vx += (dx / d) * pull;
      ball.vy += (dy / d) * pull;
    }
    if (allowCapture && !ball.captured) {
      const speed = Math.hypot(ball.vx, ball.vy);
      if (speed < CAPTURE_SPEED * geo.panSize && d < holeR * 0.5) {
        ball.captured = true; ball.hole = h; h.filled = true;
        ball.x = h.px; ball.y = h.py; ball.vx = ball.vy = 0;
      }
    }
  }
}

function stepBallInRect(ball, b) {
  ball.vx *= FRICTION;
  ball.vy *= FRICTION;
  ball.x += ball.vx;
  ball.y += ball.vy;
  if (ball.x < b.left)  { ball.x = b.left;  ball.vx = -ball.vx * WALL_BOUNCE; }
  if (ball.x > b.right) { ball.x = b.right; ball.vx = -ball.vx * WALL_BOUNCE; }
  if (ball.y < b.top)   { ball.y = b.top;   ball.vy = -ball.vy * WALL_BOUNCE; }
  if (ball.y > b.bottom){ ball.y = b.bottom;ball.vy = -ball.vy * WALL_BOUNCE; }
}

function stepBallInEllipse(ball) {
  ball.vx *= FRICTION;
  ball.vy *= FRICTION;
  ball.x += ball.vx;
  ball.y += ball.vy;
  // keep ball centre inside the (shrunk) ellipse; reflect on the boundary
  const rx = geo.ovRx - geo.ovHoleR, ry = geo.ovRy - geo.ovHoleR;
  const dx = (ball.x - geo.ovX) / rx, dy = (ball.y - geo.ovY) / ry;
  const dd = dx * dx + dy * dy;
  if (dd > 1) {
    const k = 1 / Math.sqrt(dd);
    ball.x = geo.ovX + dx * k * rx;
    ball.y = geo.ovY + dy * k * ry;
    // reflect velocity about the ellipse normal (approx via gradient)
    const nx = dx / rx, ny = dy / ry;
    const nl = Math.hypot(nx, ny) || 1;
    const ux = nx / nl, uy = ny / nl;
    const vn = ball.vx * ux + ball.vy * uy;
    ball.vx -= (1 + WALL_BOUNCE) * vn * ux;
    ball.vy -= (1 + WALL_BOUNCE) * vn * uy;
  }
}

function ballCollisions() {
  for (let i = 0; i < panBalls.length; i++) {
    const a = panBalls[i];
    if (a.captured) continue;
    for (let j = i + 1; j < panBalls.length; j++) {
      const c = panBalls[j];
      if (c.captured) continue;
      const dx = c.x - a.x, dy = c.y - a.y;
      const dist = Math.hypot(dx, dy);
      const min = geo.ballR * 2;
      if (dist > 0 && dist < min) {
        const nx = dx / dist, ny = dy / dist;
        const overlap = (min - dist) / 2;
        a.x -= nx * overlap; a.y -= ny * overlap;
        c.x += nx * overlap; c.y += ny * overlap;
        const av = a.vx * nx + a.vy * ny;
        const cv = c.vx * nx + c.vy * ny;
        const t = (cv - av) * BALL_BOUNCE;
        a.vx += nx * t; a.vy += ny * t;
        c.vx -= nx * t; c.vy -= ny * t;
      }
    }
  }
}

function step() {
  const spinning = phase === "spinning";
  const settling = phase === "settling";
  if (spinning) plungerPress = Math.min(1, plungerPress + 0.2);
  else plungerPress = Math.max(0, plungerPress - 0.15);

  const b = panBounds();

  for (const ball of panBalls) {
    if (ball.captured) { ball.sink = Math.min(1, ball.sink + 0.1); continue; }
    if (spinning) agitate(ball, geo.cx, geo.panY + geo.panSize / 2);
    stepBallInRect(ball, b);
    attractAndCapture(ball, panHoles, geo.holeR, settling);
  }
  ballCollisions();

  if (ovalBall.captured) {
    ovalBall.sink = Math.min(1, ovalBall.sink + 0.1);
  } else {
    if (spinning) agitate(ovalBall, geo.ovX, geo.ovY);
    stepBallInEllipse(ovalBall);
    attractAndCapture(ovalBall, ovalHoles, geo.ovHoleR, settling);
  }

  if (settling) {
    const all = [...panBalls, ovalBall];
    const moving = all.some((bl) => !bl.captured &&
      Math.hypot(bl.vx, bl.vy) > SETTLE_SPEED * geo.panSize);
    if (moving) settleCount = 0;
    else if (++settleCount >= SETTLE_FRAMES) finishSpin();
  }
}

function finishSpin() {
  phase = "idle";
  const sum = panHoles.reduce((s, h) => s + (h.filled ? h.value : 0), 0);
  const oHole = ovalHoles.find((h) => h.filled);
  const mult = oHole ? oHole.mult : 1;
  const total = Math.round(sum * mult);

  roundScore = total;
  roundMult = mult;
  lastResult = { sum, mult, total, oval: oHole ? oHole.kind : "·" };
  if (total > best) { best = total; localStorage.setItem("ljp_best2", String(best)); }
  updateHUD();

  let title = "結算";
  if (sum >= TOP3 && mult >= 2) title = "頭獎！全進高分孔 ×2";
  else if (panHoles.find((h) => h.value === 1000 && h.filled)) title = "命中 1000！";
  else if (sum === 0) title = "槓龜，再轉一次";
  els.overlayTitle.textContent = title;
  els.overlayText.innerHTML =
    `計分孔合計 <b>${sum}</b> × 加成 <b>${mult === 0.5 ? "÷2 (−)" : mult === 2 ? "×2 (+)" : "×1"}</b> = <b>${total}</b><br>最佳 ${best}`;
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
}

function drawDisc(S) {
  const g = ctx.createRadialGradient(geo.cx, geo.cy * 0.7, S * 0.05, geo.cx, geo.cy, geo.R);
  g.addColorStop(0, "#e8e6df"); g.addColorStop(0.45, "#b9b4a6");
  g.addColorStop(0.8, "#86806f"); g.addColorStop(1, "#5a5446");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(geo.cx, geo.cy, geo.R - 1, 0, Math.PI * 2); ctx.fill();

  ctx.lineWidth = Math.max(2, S * 0.018);
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath(); ctx.arc(geo.cx, geo.cy, geo.R - geo.R * 0.04, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = "rgba(0,0,0,0.35)"; ctx.lineWidth = Math.max(1, S * 0.006);
  ctx.beginPath(); ctx.arc(geo.cx, geo.cy, geo.R - geo.R * 0.07, 0, Math.PI * 2); ctx.stroke();

  drawArcText("LE JUGE DE PAIX", geo.R - geo.R * 0.115, -Math.PI / 2, S * 0.042);
  drawArcText("DÉPOSÉ", geo.R - geo.R * 0.10, Math.PI / 2, S * 0.028, true);
}

function drawArcText(text, radius, centerAngle, fontSize, flip = false) {
  ctx.save();
  ctx.translate(geo.cx, geo.cy);
  ctx.fillStyle = "rgba(40,34,22,0.55)";
  ctx.font = `700 ${fontSize}px "Times New Roman", serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const per = fontSize * 0.95 / radius;
  const total = (text.length - 1) * per;
  for (let i = 0; i < text.length; i++) {
    const a = centerAngle - total / 2 + i * per;
    ctx.save();
    ctx.rotate(a + Math.PI / 2);
    ctx.translate(0, flip ? radius : -radius);
    if (flip) ctx.rotate(Math.PI);
    ctx.fillText(text[i], 0, 0);
    ctx.restore();
  }
  ctx.restore();
}

function drawJudge() {
  const S = canvas.clientWidth;
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.translate(geo.cx - geo.panSize * 0.66, geo.cy - S * 0.02);
  ctx.fillStyle = "#4a4436"; ctx.strokeStyle = "rgba(255,255,255,0.25)"; ctx.lineWidth = 1.5;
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

function drawOval() {
  ctx.save();
  const g = ctx.createRadialGradient(geo.ovX, geo.ovY - geo.ovRy * 0.3, 2, geo.ovX, geo.ovY, geo.ovRx);
  g.addColorStop(0, "#6f695b"); g.addColorStop(1, "#9d9788");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.ellipse(geo.ovX, geo.ovY, geo.ovRx, geo.ovRy, 0, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = "rgba(0,0,0,0.35)"; ctx.stroke();

  for (const h of ovalHoles) {
    const hg = ctx.createRadialGradient(h.px, h.py - geo.ovHoleR * 0.3, 1, h.px, h.py, geo.ovHoleR);
    hg.addColorStop(0, "#2c2823"); hg.addColorStop(1, "#0c0b09");
    ctx.fillStyle = hg;
    ctx.beginPath(); ctx.arc(h.px, h.py, geo.ovHoleR, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#3a2e1a";
    ctx.font = `700 ${geo.ovHoleR * 1.5}px "Times New Roman", serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(h.kind, h.px - geo.ovHoleR * 1.5, h.py + geo.ovHoleR * 0.1);
  }
  ctx.restore();
}

function drawPan() {
  const r = geo.panSize * 0.1;
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r);
  const g = ctx.createLinearGradient(geo.panX, geo.panY, geo.panX, geo.panY + geo.panSize);
  g.addColorStop(0, "#7d7768"); g.addColorStop(0.5, "#9b9484"); g.addColorStop(1, "#aaa392");
  ctx.fillStyle = g; ctx.fill();

  ctx.save();
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r); ctx.clip();
  ctx.lineWidth = geo.wall; ctx.strokeStyle = "rgba(0,0,0,0.45)";
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r); ctx.stroke();
  ctx.restore();

  ctx.lineWidth = 2; ctx.strokeStyle = "rgba(255,255,255,0.4)";
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r); ctx.stroke();
}

function drawPanHoles() {
  for (const h of panHoles) {
    const g = ctx.createRadialGradient(h.px, h.py - geo.holeR * 0.3, 1, h.px, h.py, geo.holeR);
    g.addColorStop(0, "#2c2823"); g.addColorStop(1, "#0c0b09");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(h.px, h.py, geo.holeR, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(255,255,255,0.18)"; ctx.stroke();

    ctx.fillStyle = h.filled ? "rgba(140,29,29,0.5)" : "#8c1d1d";
    ctx.font = `700 ${geo.panSize * 0.055}px "Times New Roman", serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const lx = h.px + (h.x < 0.4 ? -geo.holeR * 1.35 : h.x > 0.6 ? geo.holeR * 1.35 : 0);
    const ly = h.py + (h.x > 0.4 && h.x < 0.6 ? geo.holeR * 1.55 : 0);
    ctx.fillText(String(h.value), lx, ly);
  }
}

function drawBalls() {
  for (const ball of [...panBalls, ovalBall]) {
    const baseR = ball === ovalBall ? geo.ovHoleR * 0.92 : geo.ballR;
    let r = baseR;
    if (ball.captured) r = baseR * (1 - 0.3 * ball.sink);
    ctx.beginPath(); ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.ellipse(ball.x + r * 0.18, ball.y + r * 0.28, r * 0.95, r * 0.7, 0, 0, Math.PI * 2); ctx.fill();
    const g = ctx.createRadialGradient(ball.x - r * 0.35, ball.y - r * 0.4, r * 0.1, ball.x, ball.y, r);
    g.addColorStop(0, "#ffffff"); g.addColorStop(0.25, "#d7dade");
    g.addColorStop(0.7, "#7e848b"); g.addColorStop(1, "#3a3e44");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(ball.x, ball.y, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.beginPath(); ctx.arc(ball.x - r * 0.32, ball.y - r * 0.38, r * 0.18, 0, Math.PI * 2); ctx.fill();
  }
}

function drawPlunger() {
  const press = plungerPress * geo.plungerR * 0.5;
  const x = geo.plungerX, y = geo.plungerY + press;
  // base seat
  ctx.fillStyle = "rgba(0,0,0,0.3)";
  ctx.beginPath(); ctx.ellipse(x, geo.plungerY, geo.plungerR * 1.2, geo.plungerR * 0.7, 0, 0, Math.PI * 2); ctx.fill();
  // button
  const g = ctx.createRadialGradient(x - geo.plungerR * 0.3, y - geo.plungerR * 0.3, 2, x, y, geo.plungerR);
  g.addColorStop(0, "#f3f1ea"); g.addColorStop(0.6, "#b8b2a3"); g.addColorStop(1, "#736d5e");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(x, y, geo.plungerR, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(0,0,0,0.3)"; ctx.stroke();
  ctx.fillStyle = "rgba(60,50,30,0.7)";
  ctx.font = `700 ${geo.plungerR * 0.55}px "Segoe UI", sans-serif`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText("SPIN", x, y);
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
  els.best.textContent = String(best);
}
function hideOverlay() { els.overlay.classList.add("hidden"); }

// ---------------------------------------------------------------------------
// Input: hold the plunger (mouse / touch / Space) to spin, release to settle.
// ---------------------------------------------------------------------------
function pressDown(e) {
  if (e) e.preventDefault();
  hideOverlay();
  startSpin();
}
function pressUp(e) {
  if (e) e.preventDefault();
  endSpin();
}

const spinBtn = document.getElementById("spinBtn");
spinBtn.addEventListener("pointerdown", (e) => { spinBtn.setPointerCapture(e.pointerId); pressDown(e); });
spinBtn.addEventListener("pointerup", pressUp);
spinBtn.addEventListener("pointercancel", pressUp);
spinBtn.addEventListener("pointerleave", (e) => { if (phase === "spinning") pressUp(e); });

// clicking the plunger on the board works too
canvas.addEventListener("pointerdown", (e) => {
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  if (Math.hypot(x - geo.plungerX, y - geo.plungerY) < geo.plungerR * 1.6) {
    canvas.setPointerCapture(e.pointerId);
    canvas._spinning = true;
    pressDown(e);
  }
});
canvas.addEventListener("pointerup", (e) => { if (canvas._spinning) { canvas._spinning = false; pressUp(e); } });
canvas.addEventListener("pointercancel", (e) => { if (canvas._spinning) { canvas._spinning = false; pressUp(e); } });

window.addEventListener("keydown", (e) => {
  if (e.code === "Space" && !e.repeat) { e.preventDefault(); pressDown(); }
});
window.addEventListener("keyup", (e) => {
  if (e.code === "Space") { e.preventDefault(); pressUp(); }
});

document.getElementById("newGame").addEventListener("click", newGame);
document.getElementById("overlay-btn").addEventListener("click", hideOverlay);
window.addEventListener("resize", layout);

// ---------------------------------------------------------------------------
// Main loop (fixed timestep)
// ---------------------------------------------------------------------------
let acc = 0, last = performance.now();
const STEP_MS = 1000 / 60;
function loop(now) {
  acc += now - last; last = now;
  if (acc > 250) acc = 250;
  while (acc >= STEP_MS) { step(); acc -= STEP_MS; }
  if (phase === "spinning") updateHUD();
  render();
  requestAnimationFrame(loop);
}

newGame();
requestAnimationFrame(loop);
