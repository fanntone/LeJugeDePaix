"use strict";

/* ============================================================
   Le Juge de Paix — single-player tilt-and-roll dexterity game
   Faithful remake of the antique French "jeu d'adresse":
   tilt the disc so loose steel balls settle into numbered holes.
   ============================================================ */

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

// ---- Hole layout (hexagon + center), positions normalised to the pan [0..1].
// Values & arrangement read frame-by-frame from the original device.
const HOLE_DEFS = [
  { value: 1000, x: 0.50, y: 0.16 },
  { value: 250,  x: 0.21, y: 0.37 },
  { value: 500,  x: 0.79, y: 0.37 },
  { value: 10,   x: 0.50, y: 0.50 },
  { value: 30,   x: 0.21, y: 0.63 },
  { value: 50,   x: 0.79, y: 0.63 },
  { value: 100,  x: 0.50, y: 0.84 },
];
const BALL_COUNT = HOLE_DEFS.length; // 7 balls, 7 holes -> perfect = 1840
const PERFECT_SCORE = HOLE_DEFS.reduce((s, h) => s + h.value, 0);

// ---- Tunable physics (in normalised pan units per step; one step = 1/60 s).
const GRAVITY = 0.00042;     // accel applied at full tilt
const FRICTION = 0.984;      // rolling damping per step
const WALL_BOUNCE = 0.36;    // restitution against pan walls
const BALL_BOUNCE = 0.45;    // restitution between balls
const STOP_SPEED = 0.00018;  // below this, treat as resting
const CAPTURE_SPEED = 0.010; // must be slower than this to drop into a hole
const GRACE_STEPS = 36;      // ~0.6s after start/shake: no capture (avoids insta-drop)

// ---- Geometry, recomputed on resize. All in canvas pixels.
const geo = {
  cx: 0, cy: 0, R: 0,        // disc centre + radius
  panX: 0, panY: 0, panSize: 0, // pan top-left + side length
  wall: 0,                   // inner wall inset
  ballR: 0, holeR: 0,
};

// ---- Game state
let balls = [];
let holes = [];
let tilt = { x: 0, y: 0 };       // current gravity direction, each in [-1,1]
let tiltTarget = { x: 0, y: 0 }; // smoothed toward this
let score = 0;
let seated = 0;
let graceLeft = 0;
let won = false;
let best = Number(localStorage.getItem("ljp_best") || 0);

const els = {
  score: document.getElementById("score"),
  seated: document.getElementById("seated"),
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
  geo.panSize = S * 0.66;
  geo.panX = geo.cx - geo.panSize / 2;
  geo.panY = geo.cy - geo.panSize / 2;
  geo.wall = geo.panSize * 0.06;
  geo.ballR = geo.panSize * 0.066;
  geo.holeR = geo.panSize * 0.076;

  // place holes in pixel space
  holes.forEach((h) => {
    h.px = geo.panX + h.x * geo.panSize;
    h.py = geo.panY + h.y * geo.panSize;
  });
}

// inner playable rectangle (where ball *centres* may travel)
function innerBounds() {
  const m = geo.wall + geo.ballR;
  return {
    left: geo.panX + m,
    right: geo.panX + geo.panSize - m,
    top: geo.panY + m,
    bottom: geo.panY + geo.panSize - m,
  };
}

// ---------------------------------------------------------------------------
// Setup / reset
// ---------------------------------------------------------------------------
function newGame() {
  holes = HOLE_DEFS.map((d) => ({ ...d, filled: false }));
  score = 0;
  seated = 0;
  won = false;
  graceLeft = GRACE_STEPS;
  layout();

  // start positions: corners + sides, kept clear of hole centres.
  const starts = [
    [0.12, 0.12], [0.88, 0.12], [0.12, 0.88], [0.88, 0.88],
    [0.12, 0.50], [0.88, 0.50], [0.50, 0.30],
  ];
  balls = starts.slice(0, BALL_COUNT).map(([nx, ny]) => ({
    x: geo.panX + nx * geo.panSize,
    y: geo.panY + ny * geo.panSize,
    vx: (Math.random() - 0.5) * 0.4,
    vy: (Math.random() - 0.5) * 0.4,
    captured: false,
    sink: 0,        // 0..1 sinking animation
    holeRef: null,
  }));

  hideOverlay();
  updateHUD();
}

function shake() {
  if (won) return;
  graceLeft = Math.max(graceLeft, GRACE_STEPS);
  const S = geo.panSize;
  balls.forEach((b) => {
    if (b.captured) return;
    const a = Math.random() * Math.PI * 2;
    const mag = S * (0.012 + Math.random() * 0.01);
    b.vx += Math.cos(a) * mag;
    b.vy += Math.sin(a) * mag;
  });
}

// ---------------------------------------------------------------------------
// Physics
// ---------------------------------------------------------------------------
function step() {
  // ease tilt toward target for smooth control
  tilt.x += (tiltTarget.x - tilt.x) * 0.18;
  tilt.y += (tiltTarget.y - tilt.y) * 0.18;

  if (graceLeft > 0) graceLeft--;

  const S = geo.panSize;
  const g = GRAVITY * S;
  const ax = tilt.x * g;
  const ay = tilt.y * g;
  const b = innerBounds();

  for (const ball of balls) {
    if (ball.captured) {
      if (ball.sink < 1) ball.sink = Math.min(1, ball.sink + 0.08);
      continue;
    }

    ball.vx = (ball.vx + ax) * FRICTION;
    ball.vy = (ball.vy + ay) * FRICTION;

    // hole attraction (the dimple): pull a nearby ball gently toward centre,
    // strong enough to swallow a slow ball, weak enough that a fast one escapes.
    for (const h of holes) {
      if (h.filled) continue;
      const dx = h.px - ball.x;
      const dy = h.py - ball.y;
      const d = Math.hypot(dx, dy);
      if (d < geo.holeR * 1.7 && d > 0.0001) {
        const pull = (1 - d / (geo.holeR * 1.7)) * g * 0.9;
        ball.vx += (dx / d) * pull;
        ball.vy += (dy / d) * pull;
      }
    }

    ball.x += ball.vx;
    ball.y += ball.vy;

    // walls
    if (ball.x < b.left)  { ball.x = b.left;  ball.vx = -ball.vx * WALL_BOUNCE; }
    if (ball.x > b.right) { ball.x = b.right; ball.vx = -ball.vx * WALL_BOUNCE; }
    if (ball.y < b.top)   { ball.y = b.top;   ball.vy = -ball.vy * WALL_BOUNCE; }
    if (ball.y > b.bottom){ ball.y = b.bottom;ball.vy = -ball.vy * WALL_BOUNCE; }

    if (Math.abs(ball.vx) < STOP_SPEED * S) ball.vx = 0;
    if (Math.abs(ball.vy) < STOP_SPEED * S) ball.vy = 0;
  }

  // ball-ball collisions
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    if (a.captured) continue;
    for (let j = i + 1; j < balls.length; j++) {
      const c = balls[j];
      if (c.captured) continue;
      const dx = c.x - a.x;
      const dy = c.y - a.y;
      const dist = Math.hypot(dx, dy);
      const min = geo.ballR * 2;
      if (dist > 0 && dist < min) {
        const nx = dx / dist, ny = dy / dist;
        const overlap = (min - dist) / 2;
        a.x -= nx * overlap; a.y -= ny * overlap;
        c.x += nx * overlap; c.y += ny * overlap;
        // exchange the velocity components along the collision normal (equal mass)
        const av = a.vx * nx + a.vy * ny;
        const cv = c.vx * nx + c.vy * ny;
        const transfer = (cv - av) * BALL_BOUNCE;
        a.vx += nx * transfer; a.vy += ny * transfer;
        c.vx -= nx * transfer; c.vy -= ny * transfer;
      }
    }
  }

  // capture check
  if (graceLeft === 0) {
    for (const ball of balls) {
      if (ball.captured) continue;
      const speed = Math.hypot(ball.vx, ball.vy);
      if (speed > CAPTURE_SPEED * S) continue;
      for (const h of holes) {
        if (h.filled) continue;
        const d = Math.hypot(h.px - ball.x, h.py - ball.y);
        if (d < geo.holeR * 0.55) {
          captureBall(ball, h);
          break;
        }
      }
    }
  }
}

function captureBall(ball, hole) {
  ball.captured = true;
  ball.holeRef = hole;
  ball.vx = ball.vy = 0;
  ball.x = hole.px;
  ball.y = hole.py;
  hole.filled = true;
  score += hole.value;
  seated++;
  updateHUD();
  if (seated >= BALL_COUNT) finish();
}

function finish() {
  won = true;
  if (score > best) {
    best = score;
    localStorage.setItem("ljp_best", String(best));
  }
  updateHUD();
  const perfect = score === PERFECT_SCORE;
  els.overlayTitle.textContent = perfect ? `完美！${PERFECT_SCORE} 滿分` : "全部入孔！";
  els.overlayText.textContent = `本局得分 ${score}　最佳 ${best}`;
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
  drawOvalTray();
  drawPan();
  drawHoles();
  drawBalls();
  drawTiltIndicator();
}

function drawDisc(S) {
  // metallic silver disc
  const g = ctx.createRadialGradient(geo.cx, geo.cy * 0.7, S * 0.05, geo.cx, geo.cy, geo.R);
  g.addColorStop(0, "#e8e6df");
  g.addColorStop(0.45, "#b9b4a6");
  g.addColorStop(0.8, "#86806f");
  g.addColorStop(1, "#5a5446");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(geo.cx, geo.cy, geo.R - 1, 0, Math.PI * 2);
  ctx.fill();

  // rim highlight
  ctx.lineWidth = Math.max(2, S * 0.018);
  ctx.strokeStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.arc(geo.cx, geo.cy, geo.R - geo.R * 0.04, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = "rgba(0,0,0,0.35)";
  ctx.lineWidth = Math.max(1, S * 0.006);
  ctx.beginPath();
  ctx.arc(geo.cx, geo.cy, geo.R - geo.R * 0.07, 0, Math.PI * 2);
  ctx.stroke();

  // curved title along the top rim
  drawArcText("LE JUGE DE PAIX", geo.R - geo.R * 0.115, -Math.PI / 2, S * 0.045);
  drawArcText("DÉPOSÉ", geo.R - geo.R * 0.11, Math.PI / 2, S * 0.03, true);
}

function drawArcText(text, radius, centerAngle, fontSize, flip = false) {
  ctx.save();
  ctx.translate(geo.cx, geo.cy);
  ctx.fillStyle = "rgba(40,34,22,0.55)";
  ctx.font = `700 ${fontSize}px "Times New Roman", serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const per = fontSize * 0.95 / radius; // angular spacing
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
  // faint embossed figure to the left of the pan (decorative homage)
  const S = canvas.clientWidth;
  ctx.save();
  ctx.globalAlpha = 0.22;
  ctx.translate(geo.cx - geo.panSize * 0.62, geo.cy);
  ctx.fillStyle = "#4a4436";
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 1.5;
  const u = S * 0.012;
  // body
  ctx.beginPath();
  ctx.moveTo(-3 * u, -2 * u);
  ctx.quadraticCurveTo(-5 * u, 6 * u, -3 * u, 9 * u);
  ctx.lineTo(3 * u, 9 * u);
  ctx.quadraticCurveTo(5 * u, 6 * u, 3 * u, -2 * u);
  ctx.closePath();
  ctx.fill(); ctx.stroke();
  // head
  ctx.beginPath();
  ctx.arc(0, -4 * u, 2.4 * u, 0, Math.PI * 2);
  ctx.fill(); ctx.stroke();
  // hat
  ctx.fillRect(-2.6 * u, -8 * u, 5.2 * u, 2.4 * u);
  ctx.restore();
}

function drawOvalTray() {
  // decorative oval reservoir at the top with two pits and a "+"
  const w = geo.panSize * 0.5;
  const h = geo.panSize * 0.26;
  const ox = geo.cx + geo.panSize * 0.06;
  const oy = geo.panY - h * 0.78;
  ctx.save();
  ctx.translate(ox, oy);
  const g = ctx.createRadialGradient(0, -h * 0.2, 2, 0, 0, w / 2);
  g.addColorStop(0, "#6f695b");
  g.addColorStop(1, "#9d9788");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(0,0,0,0.3)";
  ctx.stroke();
  // two pits
  ctx.fillStyle = "rgba(20,18,14,0.75)";
  for (const px of [-w * 0.14, w * 0.12]) {
    ctx.beginPath();
    ctx.arc(px, h * 0.05, h * 0.14, 0, Math.PI * 2);
    ctx.fill();
  }
  // plus
  ctx.strokeStyle = "rgba(30,26,18,0.7)";
  ctx.lineWidth = 2;
  const px = -w * 0.3, py = h * 0.12, s = h * 0.1;
  ctx.beginPath();
  ctx.moveTo(px - s, py); ctx.lineTo(px + s, py);
  ctx.moveTo(px, py - s); ctx.lineTo(px, py + s);
  ctx.stroke();
  ctx.restore();
}

function drawPan() {
  const r = geo.panSize * 0.1;
  // recessed pan: dark inner with bright rim
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r);
  const g = ctx.createLinearGradient(geo.panX, geo.panY, geo.panX, geo.panY + geo.panSize);
  g.addColorStop(0, "#7d7768");
  g.addColorStop(0.5, "#9b9484");
  g.addColorStop(1, "#aaa392");
  ctx.fillStyle = g;
  ctx.fill();

  // inner shadow to look recessed
  ctx.save();
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r);
  ctx.clip();
  ctx.lineWidth = geo.wall;
  ctx.strokeStyle = "rgba(0,0,0,0.45)";
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r);
  ctx.stroke();
  ctx.restore();

  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(255,255,255,0.4)";
  roundRect(geo.panX, geo.panY, geo.panSize, geo.panSize, r);
  ctx.stroke();
}

function drawHoles() {
  for (const h of holes) {
    // hole well
    const g = ctx.createRadialGradient(h.px, h.py - geo.holeR * 0.3, 1, h.px, h.py, geo.holeR);
    g.addColorStop(0, "#2c2823");
    g.addColorStop(1, "#0c0b09");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(h.px, h.py, geo.holeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.stroke();

    // value label (reddish numerals, like the original)
    ctx.fillStyle = h.filled ? "rgba(140,29,29,0.5)" : "#8c1d1d";
    ctx.font = `700 ${geo.panSize * 0.052}px "Times New Roman", serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const lx = h.px + (h.x < 0.4 ? -geo.holeR * 1.3 : h.x > 0.6 ? geo.holeR * 1.3 : 0);
    const ly = h.py + (h.x > 0.4 && h.x < 0.6 ? geo.holeR * 1.5 : 0);
    ctx.fillText(String(h.value), lx, ly);
  }
}

function drawBalls() {
  for (const ball of balls) {
    let r = geo.ballR;
    if (ball.captured) r = geo.ballR * (1 - 0.35 * ball.sink);
    // shadow
    ctx.beginPath();
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.ellipse(ball.x + r * 0.18, ball.y + r * 0.28, r * 0.95, r * 0.7, 0, 0, Math.PI * 2);
    ctx.fill();
    // steel sphere
    const g = ctx.createRadialGradient(
      ball.x - r * 0.35, ball.y - r * 0.4, r * 0.1,
      ball.x, ball.y, r
    );
    g.addColorStop(0, "#ffffff");
    g.addColorStop(0.25, "#d7dade");
    g.addColorStop(0.7, "#7e848b");
    g.addColorStop(1, "#3a3e44");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, r, 0, Math.PI * 2);
    ctx.fill();
    // glint
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.beginPath();
    ctx.arc(ball.x - r * 0.32, ball.y - r * 0.38, r * 0.18, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawTiltIndicator() {
  if (Math.abs(tilt.x) < 0.02 && Math.abs(tilt.y) < 0.02) return;
  const S = canvas.clientWidth;
  const len = geo.R * 0.12;
  const x = geo.cx, y = geo.cy;
  ctx.save();
  ctx.globalAlpha = 0.5;
  ctx.strokeStyle = "#c9a24b";
  ctx.lineWidth = Math.max(2, S * 0.01);
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + tilt.x * len, y + tilt.y * len);
  ctx.stroke();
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
// HUD / overlay
// ---------------------------------------------------------------------------
function updateHUD() {
  els.score.textContent = String(score);
  els.seated.textContent = `${seated} / ${BALL_COUNT}`;
  els.best.textContent = String(best);
}
function hideOverlay() { els.overlay.classList.add("hidden"); }

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
const keys = new Set();
const KEY_MAP = {
  ArrowLeft: "L", a: "L", A: "L",
  ArrowRight: "R", d: "R", D: "R",
  ArrowUp: "U", w: "U", W: "U",
  ArrowDown: "D", s: "D", S: "D",
};
function applyKeys() {
  let tx = 0, ty = 0;
  if (keys.has("L")) tx -= 1;
  if (keys.has("R")) tx += 1;
  if (keys.has("U")) ty -= 1;
  if (keys.has("D")) ty += 1;
  if (!pointerActive && !tiltActive) { tiltTarget.x = tx; tiltTarget.y = ty; }
}
window.addEventListener("keydown", (e) => {
  const k = KEY_MAP[e.key];
  if (!k) return;
  e.preventDefault();
  keys.add(k);
  applyKeys();
});
window.addEventListener("keyup", (e) => {
  const k = KEY_MAP[e.key];
  if (!k) return;
  keys.delete(k);
  applyKeys();
});

// pointer drag on the board -> tilt toward drag direction from centre
let pointerActive = false;
function pointerTilt(e) {
  const rect = canvas.getBoundingClientRect();
  const px = (e.clientX - rect.left) - geo.cx;
  const py = (e.clientY - rect.top) - geo.cy;
  const max = geo.R * 0.55;
  tiltTarget.x = Math.max(-1, Math.min(1, px / max));
  tiltTarget.y = Math.max(-1, Math.min(1, py / max));
}
canvas.addEventListener("pointerdown", (e) => {
  if (tiltActive) return;
  pointerActive = true;
  canvas.setPointerCapture(e.pointerId);
  pointerTilt(e);
});
canvas.addEventListener("pointermove", (e) => { if (pointerActive) pointerTilt(e); });
function endPointer() {
  if (!pointerActive) return;
  pointerActive = false;
  if (keys.size === 0) { tiltTarget.x = 0; tiltTarget.y = 0; }
}
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);

// device orientation (mobile) -> real tilt
let tiltActive = false;
let tiltZero = null;
function onOrient(e) {
  if (e.beta === null || e.gamma === null) return;
  if (!tiltZero) tiltZero = { beta: e.beta, gamma: e.gamma };
  const span = 22; // degrees for full tilt
  tiltTarget.x = Math.max(-1, Math.min(1, (e.gamma - tiltZero.gamma) / span));
  tiltTarget.y = Math.max(-1, Math.min(1, (e.beta - tiltZero.beta) / span));
}
const enableBtn = document.getElementById("enableTilt");
const supportsOrient = typeof DeviceOrientationEvent !== "undefined" &&
  ("ontouchstart" in window || navigator.maxTouchPoints > 0);
if (supportsOrient) enableBtn.classList.remove("hidden");
enableBtn.addEventListener("click", async () => {
  try {
    if (typeof DeviceOrientationEvent.requestPermission === "function") {
      const res = await DeviceOrientationEvent.requestPermission();
      if (res !== "granted") return;
    }
    tiltZero = null;
    tiltActive = true;
    window.addEventListener("deviceorientation", onOrient);
    enableBtn.textContent = "傾斜已啟用 ✓";
    enableBtn.disabled = true;
  } catch (_) { /* ignore */ }
});

// buttons
document.getElementById("newGame").addEventListener("click", newGame);
document.getElementById("shake").addEventListener("click", shake);
document.getElementById("overlay-btn").addEventListener("click", newGame);

window.addEventListener("resize", () => layout());

// ---------------------------------------------------------------------------
// Main loop (fixed timestep)
// ---------------------------------------------------------------------------
let acc = 0;
let last = performance.now();
const STEP_MS = 1000 / 60;
function loop(now) {
  acc += now - last;
  last = now;
  if (acc > 250) acc = 250; // avoid spiral after tab switch
  while (acc >= STEP_MS) {
    if (!won) step();
    acc -= STEP_MS;
  }
  render();
  requestAnimationFrame(loop);
}

newGame();
requestAnimationFrame(loop);
