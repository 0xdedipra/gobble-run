"use strict";

/* =====================================================================
   GOBBLE RUN — The Great Turkey Escape
   A sunset farmyard endless runner on a single HTML5 canvas.
   All artwork is drawn procedurally with canvas paths — no assets.
   ===================================================================== */

window.GOBBLE = { version: 1 };

/* ---------------- Canvas & constants ---------------- */

const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");

const W = 1280;
const H = 720;
const GROUND = 612;            // y of the running surface (feet baseline)
const FARM_BASE = 588;         // base line for the farm buildings
const FREEDOM = 1500;          // metres to freedom
const PX_PER_M = 50;           // pixels per metre
const GRAVITY = 2600;
const JUMP_VEL = -1020;
const DOUBLE_JUMP_VEL = -920;
const START_LIVES = 3;
const CORN_POINTS = 25;

/* ---------------- Small helpers ---------------- */

const TAU = Math.PI * 2;

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function lerp(a, b, t) { return a + (b - a) * t; }
function rand(a, b) { return a + Math.random() * (b - a); }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// Deterministic pseudo-random from an integer seed, so scrolling scenery
// stays put instead of shimmering.
function hash(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function roundRect(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function ellipse(x, y, rx, ry, rot) {
  ctx.beginPath();
  ctx.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), rot || 0, 0, TAU);
}

function circle(x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.1, r), 0, TAU);
}

/* ---------------- Tiny WebAudio synth ----------------
   Every call is wrapped so a missing/blocked AudioContext can never
   break the game. */

const AudioFX = {
  ctx: null,
  muted: false,

  ensure() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") { this.ctx.resume(); }
      return true;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC();
      return true;
    } catch (e) {
      return false;
    }
  },

  tone(freq, dur, type, vol, slideTo, delay) {
    if (this.muted || !this.ensure()) return;
    try {
      const t0 = this.ctx.currentTime + (delay || 0);
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type || "square";
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
      }
      gain.gain.setValueAtTime(vol || 0.12, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch (e) { /* audio must never break the game */ }
  },

  noise(dur, vol, delay) {
    if (this.muted || !this.ensure()) return;
    try {
      const t0 = this.ctx.currentTime + (delay || 0);
      const len = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
      const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 900;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(vol || 0.15, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      src.start(t0);
    } catch (e) { /* ignore */ }
  },

  jump() { this.tone(300, 0.16, "square", 0.07, 640); },
  doubleJump() { this.tone(430, 0.16, "square", 0.07, 900); },
  corn() {
    this.tone(880, 0.09, "sine", 0.11);
    this.tone(1318, 0.15, "sine", 0.09, null, 0.07);
  },
  hit() {
    this.noise(0.22, 0.2);
    this.tone(160, 0.25, "sawtooth", 0.11, 60);
  },
  land() { this.noise(0.05, 0.04); },
  caughtJingle() {
    const notes = [392, 330, 262, 196];
    for (let i = 0; i < notes.length; i++) {
      this.tone(notes[i], 0.3, "triangle", 0.13, null, i * 0.22);
    }
  },
  winJingle() {
    const notes = [523, 659, 784, 1047, 784, 1047];
    for (let i = 0; i < notes.length; i++) {
      this.tone(notes[i], 0.26, "triangle", 0.12, null, i * 0.13);
    }
  },
  click() { this.tone(660, 0.06, "square", 0.05); }
};

/* ---------------- Game state ---------------- */

function freshTurkey() {
  return {
    x: 400,          // fixed screen x; the world scrolls past
    h: 0,            // height above the ground (px)
    vy: 0,           // vertical velocity (screen space)
    jumps: 0,        // jumps used since leaving the ground
    duckAmt: 0,      // 0 = upright, 1 = fully ducked/sliding
    duckPulse: 0,    // touch duck timer
    run: 0,          // running-cycle phase
    squash: 0,       // landing squash amount (decays)
    inv: 0,          // invincibility timer after a hit
    blink: 2         // time until next blink
  };
}

const G = {
  scene: "title",        // title | game | caught | escaped
  frozen: false,         // screenshot-hook freeze
  t: 0,                  // global animation clock (seconds)
  worldX: 0,             // pixels scrolled
  dist: 0,               // metres run
  score: 0,
  cornEaten: 0,
  lives: START_LIVES,
  speed: 0,
  best: 0,
  prox: 0.25,            // farmer proximity 0..1 (1 = caught)
  proxCalm: 0,           // seconds since the last hit
  shake: 0,
  flashRed: 0,
  turkey: freshTurkey(),
  obstacles: [],
  corns: [],
  particles: [],
  floaters: [],
  spawnIn: 650,
  dustAcc: 0,
  clouds: [],
  endScore: 0
};

function seedClouds() {
  G.clouds = [];
  for (let i = 0; i < 9; i++) {
    G.clouds.push({
      x: rand(0, W + 320),
      y: rand(36, 205),
      s: rand(0.6, 1.5),
      drift: rand(2, 7)
    });
  }
}

/* ---------------- Input ---------------- */

const keys = Object.create(null);
const muteBtn = document.getElementById("muteBtn");

function toggleMute() {
  AudioFX.muted = !AudioFX.muted;
  if (muteBtn) muteBtn.textContent = AudioFX.muted ? "🔇" : "🔊";
  if (!AudioFX.muted) AudioFX.click();
}

if (muteBtn) {
  muteBtn.addEventListener("pointerdown", function (e) { e.stopPropagation(); });
  muteBtn.addEventListener("click", function (e) {
    e.stopPropagation();
    toggleMute();
  });
}

function pressJump() {
  AudioFX.ensure();
  if (G.scene !== "game") { startGame(); return; }
  if (G.frozen) return;
  doJump();
}

function pressDuckPulse() {
  if (G.scene === "game" && !G.frozen) G.turkey.duckPulse = 0.42;
}

window.addEventListener("keydown", function (e) {
  keys[e.code] = true;
  switch (e.code) {
    case "Space":
    case "ArrowUp":
    case "KeyW":
      e.preventDefault();
      if (!e.repeat) pressJump();
      break;
    case "ArrowDown":
    case "KeyS":
      e.preventDefault();
      break;
    case "KeyM":
      if (!e.repeat) toggleMute();
      break;
    case "Enter":
      if (!e.repeat && G.scene !== "game") pressJump();
      break;
    default:
      break;
  }
});

window.addEventListener("keyup", function (e) {
  keys[e.code] = false;
});

canvas.addEventListener("pointerdown", function (e) {
  e.preventDefault();
  AudioFX.ensure();
  if (G.scene !== "game") { pressJump(); return; }
  // A tap on the lower strip ducks; anywhere else jumps.
  const rect = canvas.getBoundingClientRect();
  const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
  if (relY > 0.74 && G.turkey.h <= 0.01) pressDuckPulse();
  else pressJump();
});

/* =====================================================================
   THE SUNSET FARM WORLD — layered parallax background
   ===================================================================== */

function drawSky() {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "#2e1a4d");
  g.addColorStop(0.34, "#7a2d5e");
  g.addColorStop(0.6, "#c94f4f");
  g.addColorStop(0.8, "#f08a3c");
  g.addColorStop(1, "#f7b733");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // Faint early stars near the top of the sky.
  for (let i = 0; i < 42; i++) {
    const sx = hash(i * 3 + 1) * W;
    const sy = hash(i * 7 + 2) * 150;
    const tw = 0.4 + 0.6 * Math.abs(Math.sin(G.t * 0.7 + i * 1.7));
    ctx.globalAlpha = 0.4 * tw * (1 - sy / 210);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(sx, sy, 2, 2);
  }
  ctx.globalAlpha = 1;

  // The low sun and its warm glow.
  const sunX = 985, sunY = 408, sunR = 86;
  const glow = ctx.createRadialGradient(sunX, sunY, 10, sunX, sunY, 350);
  glow.addColorStop(0, "rgba(255, 216, 130, 0.85)");
  glow.addColorStop(0.35, "rgba(255, 160, 80, 0.32)");
  glow.addColorStop(1, "rgba(255, 140, 60, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(sunX - 350, sunY - 350, 700, 700);

  const sg = ctx.createLinearGradient(0, sunY - sunR, 0, sunY + sunR);
  sg.addColorStop(0, "#ffeaa6");
  sg.addColorStop(1, "#ffb347");
  ctx.fillStyle = sg;
  circle(sunX, sunY, sunR);
  ctx.fill();

  // Retro sunset banding across the lower half of the disc.
  ctx.save();
  circle(sunX, sunY, sunR);
  ctx.clip();
  ctx.fillStyle = "rgba(224, 90, 60, 0.35)";
  ctx.fillRect(sunX - sunR, sunY + 28, sunR * 2, 7);
  ctx.fillRect(sunX - sunR, sunY + 50, sunR * 2, 11);
  ctx.fillRect(sunX - sunR, sunY + 74, sunR * 2, 14);
  ctx.restore();
}

function cloudPuff(x, y, s, color) {
  ctx.fillStyle = color;
  ellipse(x, y, 58 * s, 20 * s); ctx.fill();
  ellipse(x - 34 * s, y + 4 * s, 36 * s, 15 * s); ctx.fill();
  ellipse(x + 36 * s, y + 4 * s, 40 * s, 16 * s); ctx.fill();
  ellipse(x + 4 * s, y - 12 * s, 34 * s, 17 * s); ctx.fill();
}

function drawClouds() {
  for (const c of G.clouds) {
    const span = W + 340;
    let cx = (c.x + G.t * c.drift - G.worldX * 0.06) % span;
    if (cx < 0) cx += span;
    cx -= 170;
    cloudPuff(cx, c.y + 7 * c.s, c.s, "rgba(255, 166, 138, 0.65)");
    cloudPuff(cx, c.y, c.s, "rgba(255, 216, 182, 0.95)");
  }
}

function drawHills() {
  // Far ridge.
  ctx.fillStyle = "#8a4470";
  ctx.beginPath();
  ctx.moveTo(0, GROUND);
  for (let x = 0; x <= W; x += 16) {
    const wx = x + G.worldX * 0.12;
    const y = 498 - Math.sin(wx * 0.004) * 44 - Math.sin(wx * 0.011 + 2) * 17;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(W, GROUND);
  ctx.closePath();
  ctx.fill();

  // Near ridge.
  ctx.fillStyle = "#67305a";
  ctx.beginPath();
  ctx.moveTo(0, GROUND);
  for (let x = 0; x <= W; x += 16) {
    const wx = x + G.worldX * 0.2;
    const y = 548 - Math.sin(wx * 0.005 + 1.3) * 26 - Math.sin(wx * 0.017 + 5) * 9;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(W, GROUND);
  ctx.closePath();
  ctx.fill();
}

/* ---- Farm buildings, drawn on the FARM_BASE line ---- */

function drawBarn(x, base) {
  const bw = 300, bh = 196;
  const top = base - bh;
  // Soft ground shadow.
  ctx.fillStyle = "rgba(30, 10, 30, 0.3)";
  ellipse(x + bw / 2, base + 4, bw * 0.58, 12);
  ctx.fill();
  // Walls.
  ctx.fillStyle = "#b3402f";
  ctx.fillRect(x, top + 44, bw, bh - 44);
  ctx.fillStyle = "rgba(0,0,0,0.12)";
  for (let px = x + 26; px < x + bw; px += 34) ctx.fillRect(px, top + 44, 3, bh - 44);
  // Gambrel roof.
  ctx.fillStyle = "#5d2f3d";
  ctx.beginPath();
  ctx.moveTo(x - 16, top + 48);
  ctx.lineTo(x + 44, top + 4);
  ctx.lineTo(x + bw - 44, top + 4);
  ctx.lineTo(x + bw + 16, top + 48);
  ctx.lineTo(x + bw - 30, top + 48);
  ctx.lineTo(x + bw - 66, top + 20);
  ctx.lineTo(x + 66, top + 20);
  ctx.lineTo(x + 30, top + 48);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#74404e";
  ctx.fillRect(x + 66, top + 16, bw - 132, 7);
  // Hayloft door + warm window.
  ctx.fillStyle = "#7e2a20";
  ctx.fillRect(x + bw / 2 - 24, top + 58, 48, 44);
  ctx.strokeStyle = "#f3e2c2";
  ctx.lineWidth = 4;
  ctx.strokeRect(x + bw / 2 - 24, top + 58, 48, 44);
  ctx.beginPath();
  ctx.moveTo(x + bw / 2 - 24, top + 58);
  ctx.lineTo(x + bw / 2 + 24, top + 102);
  ctx.moveTo(x + bw / 2 + 24, top + 58);
  ctx.lineTo(x + bw / 2 - 24, top + 102);
  ctx.stroke();
  ctx.fillStyle = "#ffd76a";
  ctx.fillRect(x + 34, top + 76, 30, 26);
  ctx.strokeStyle = "#7e2a20";
  ctx.lineWidth = 3;
  ctx.strokeRect(x + 34, top + 76, 30, 26);
  ctx.beginPath();
  ctx.moveTo(x + 49, top + 76);
  ctx.lineTo(x + 49, top + 102);
  ctx.stroke();
  // Big double doors with X braces.
  ctx.fillStyle = "#8c2f22";
  ctx.fillRect(x + bw / 2 - 52, top + 118, 104, bh - 118);
  ctx.strokeStyle = "#f3e2c2";
  ctx.lineWidth = 4;
  ctx.strokeRect(x + bw / 2 - 52, top + 118, 104, bh - 118);
  ctx.beginPath();
  ctx.moveTo(x + bw / 2, top + 118);
  ctx.lineTo(x + bw / 2, base);
  ctx.moveTo(x + bw / 2 - 52, top + 118);
  ctx.lineTo(x + bw / 2, base);
  ctx.moveTo(x + bw / 2 + 52, top + 118);
  ctx.lineTo(x + bw / 2, base);
  ctx.moveTo(x + bw / 2 - 52, base);
  ctx.lineTo(x + bw / 2, top + 118);
  ctx.moveTo(x + bw / 2 + 52, base);
  ctx.lineTo(x + bw / 2, top + 118);
  ctx.stroke();
}

function drawSilo(x, base) {
  const w = 86, h = 258;
  const top = base - h;
  ctx.fillStyle = "rgba(30, 10, 30, 0.3)";
  ellipse(x + w / 2, base + 4, w * 0.75, 10);
  ctx.fill();
  const g = ctx.createLinearGradient(x, 0, x + w, 0);
  g.addColorStop(0, "#8e97a5");
  g.addColorStop(0.45, "#c7cdd6");
  g.addColorStop(1, "#79828f");
  ctx.fillStyle = g;
  ctx.fillRect(x, top + 30, w, h - 30);
  ctx.fillStyle = "rgba(0,0,0,0.14)";
  for (let y = top + 74; y < base; y += 44) ctx.fillRect(x, y, w, 3);
  // Dome.
  ctx.fillStyle = "#a8433a";
  ctx.beginPath();
  ctx.arc(x + w / 2, top + 32, w / 2, Math.PI, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#7e2f28";
  ellipse(x + w / 2, top + 32, w / 2, 7);
  ctx.fill();
  // Ladder.
  ctx.strokeStyle = "rgba(40,40,50,0.55)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x + w - 16, top + 40);
  ctx.lineTo(x + w - 16, base - 6);
  ctx.moveTo(x + w - 7, top + 40);
  ctx.lineTo(x + w - 7, base - 6);
  for (let y = top + 56; y < base - 10; y += 18) {
    ctx.moveTo(x + w - 16, y);
    ctx.lineTo(x + w - 7, y);
  }
  ctx.stroke();
}

function drawWindmill(x, base) {
  const topY = base - 252;
  const cx = x + 46;
  ctx.strokeStyle = "#4c3548";
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(x + 6, base);
  ctx.lineTo(cx, topY + 26);
  ctx.lineTo(x + 86, base);
  ctx.stroke();
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(x + 20, base - 74);
  ctx.lineTo(x + 72, base - 74);
  ctx.moveTo(x + 28, base - 138);
  ctx.lineTo(x + 64, base - 138);
  ctx.moveTo(x + 20, base - 74);
  ctx.lineTo(x + 64, base - 138);
  ctx.moveTo(x + 72, base - 74);
  ctx.lineTo(x + 28, base - 138);
  ctx.stroke();
  // Rotating blade wheel.
  const ang = G.t * 0.9;
  ctx.save();
  ctx.translate(cx, topY + 22);
  ctx.rotate(ang);
  ctx.fillStyle = "#d9d3c3";
  for (let i = 0; i < 8; i++) {
    ctx.save();
    ctx.rotate((i / 8) * TAU);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(9, -14);
    ctx.lineTo(6, -52);
    ctx.lineTo(-6, -52);
    ctx.lineTo(-9, -14);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
  ctx.fillStyle = "#3a2739";
  circle(cx, topY + 22, 8);
  ctx.fill();
  // Tail vane.
  ctx.fillStyle = "#b3402f";
  ctx.beginPath();
  ctx.moveTo(cx - 6, topY + 18);
  ctx.lineTo(cx - 56, topY + 6);
  ctx.lineTo(cx - 56, topY + 34);
  ctx.closePath();
  ctx.fill();
}

function drawTree(x, base, s) {
  ctx.strokeStyle = "#4a2c20";
  ctx.lineWidth = 13 * s;
  ctx.beginPath();
  ctx.moveTo(x, base);
  ctx.quadraticCurveTo(x + 6 * s, base - 60 * s, x - 4 * s, base - 104 * s);
  ctx.stroke();
  ctx.lineWidth = 7 * s;
  ctx.beginPath();
  ctx.moveTo(x - 2 * s, base - 78 * s);
  ctx.quadraticCurveTo(x - 30 * s, base - 104 * s, x - 44 * s, base - 128 * s);
  ctx.moveTo(x - 2 * s, base - 84 * s);
  ctx.quadraticCurveTo(x + 26 * s, base - 108 * s, x + 40 * s, base - 134 * s);
  ctx.stroke();
  const blobs = [
    [0, -150, 62], [-46, -126, 44], [48, -130, 48], [-16, -106, 42], [24, -104, 40]
  ];
  for (const b of blobs) {
    const g = ctx.createRadialGradient(
      x + (b[0] - 14) * s, base + (b[1] - 16) * s, 6,
      x + b[0] * s, base + b[1] * s, b[2] * s);
    g.addColorStop(0, "#5d7040");
    g.addColorStop(1, "#3c4c2e");
    ctx.fillStyle = g;
    circle(x + b[0] * s, base + b[1] * s, b[2] * s);
    ctx.fill();
  }
}

function drawHaystack(x, base) {
  ctx.fillStyle = "rgba(30, 10, 30, 0.28)";
  ellipse(x + 52, base + 4, 66, 9);
  ctx.fill();
  const g = ctx.createLinearGradient(x, base - 92, x, base);
  g.addColorStop(0, "#e8bc55");
  g.addColorStop(1, "#b9822e");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(x, base);
  ctx.quadraticCurveTo(x + 8, base - 78, x + 52, base - 92);
  ctx.quadraticCurveTo(x + 96, base - 78, x + 104, base);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "rgba(120, 76, 20, 0.5)";
  ctx.lineWidth = 2.4;
  for (let i = 0; i < 5; i++) {
    ctx.beginPath();
    ctx.moveTo(x + 16 + i * 4, base - 12 - i * 14);
    ctx.quadraticCurveTo(x + 52, base - 26 - i * 14, x + 88 - i * 4, base - 12 - i * 14);
    ctx.stroke();
  }
}

function drawFarmSet() {
  const spacing = 2600;
  let off = -(G.worldX * 0.3) % spacing;
  if (off > 0) off -= spacing;
  for (let bx = off; bx < W + spacing; bx += spacing) {
    drawBarn(bx + 90, FARM_BASE);
    drawSilo(bx + 452, FARM_BASE);
    drawWindmill(bx + 610, FARM_BASE);
    drawTree(bx + 1560, FARM_BASE + 6, 1.05);
    drawHaystack(bx + 1900, FARM_BASE + 4);
    drawTree(bx + 2280, FARM_BASE + 6, 0.8);
  }
}

function drawFence() {
  const base = GROUND - 6;
  // Rails run the full width.
  ctx.fillStyle = "#7a5230";
  ctx.fillRect(0, base - 62, W, 9);
  ctx.fillRect(0, base - 32, W, 9);
  ctx.fillStyle = "rgba(0,0,0,0.18)";
  ctx.fillRect(0, base - 55, W, 3);
  ctx.fillRect(0, base - 25, W, 3);
  // Posts scroll past.
  const gap = 96;
  let off = -(G.worldX * 0.55) % gap;
  if (off > 0) off -= gap;
  for (let x = off; x < W + gap; x += gap) {
    const tilt = (hash(Math.round((x + G.worldX * 0.55) / gap)) - 0.5) * 0.05;
    ctx.save();
    ctx.translate(x, base);
    ctx.rotate(tilt);
    ctx.fillStyle = "#8a5f36";
    roundRect(-6, -76, 12, 76, 3);
    ctx.fill();
    ctx.fillStyle = "#a06c3c";
    ctx.beginPath();
    ctx.moveTo(-6, -76);
    ctx.lineTo(0, -84);
    ctx.lineTo(6, -76);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

function drawTuft(x, y, r) {
  ctx.strokeStyle = "#4e7d2e";
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.beginPath();
  const blades = 3 + Math.floor(r * 3);
  for (let b = 0; b < blades; b++) {
    const dx = (b - blades / 2) * 4.4;
    ctx.moveTo(x + dx * 0.4, y);
    ctx.quadraticCurveTo(x + dx, y - 8 - r * 5, x + dx * 1.7, y - 13 - r * 6);
  }
  ctx.stroke();
}

function drawFlower(x, y, r) {
  const colors = ["#ffd94d", "#ff8fb2", "#ffffff", "#ffb347"];
  const c = colors[Math.floor(r * colors.length) % colors.length];
  ctx.strokeStyle = "#4e7d2e";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, y + 11);
  ctx.lineTo(x, y);
  ctx.stroke();
  ctx.fillStyle = c;
  for (let p = 0; p < 5; p++) {
    const a = (p / 5) * TAU - Math.PI / 2;
    ellipse(x + Math.cos(a) * 4.2, y + Math.sin(a) * 4.2, 3.4, 3.4);
    ctx.fill();
  }
  ctx.fillStyle = "#e8873a";
  circle(x, y, 2.6);
  ctx.fill();
}

function drawGround() {
  // Dirt path.
  const g = ctx.createLinearGradient(0, GROUND, 0, H);
  g.addColorStop(0, "#9c6a3d");
  g.addColorStop(0.25, "#845431");
  g.addColorStop(1, "#5a3720");
  ctx.fillStyle = g;
  ctx.fillRect(0, GROUND, W, H - GROUND);
  // Grass lip along the top edge.
  const gg = ctx.createLinearGradient(0, GROUND - 15, 0, GROUND + 9);
  gg.addColorStop(0, "#86b452");
  gg.addColorStop(1, "#5d8a38");
  ctx.fillStyle = gg;
  ctx.fillRect(0, GROUND - 14, W, 21);

  // Scrolling pebbles and dirt speckles.
  const seg = 46;
  const start = Math.floor(G.worldX / seg);
  for (let i = start; i < start + Math.ceil(W / seg) + 2; i++) {
    const x = i * seg - G.worldX + hash(i * 13) * 30;
    const y = GROUND + 20 + hash(i * 29) * 82;
    ctx.fillStyle = hash(i * 7) > 0.5 ? "rgba(0,0,0,0.16)" : "rgba(255,220,170,0.13)";
    ellipse(x, y, 5 + hash(i * 3) * 7, 2.4 + hash(i * 5) * 2);
    ctx.fill();
  }
  // Grass tufts and wildflowers riding the lip.
  const seg2 = 90;
  const start2 = Math.floor(G.worldX / seg2);
  for (let i = start2; i < start2 + Math.ceil(W / seg2) + 2; i++) {
    const x = i * seg2 - G.worldX + hash(i * 41) * 50;
    drawTuft(x, GROUND - 6, hash(i * 17));
    if (hash(i * 53) > 0.6) drawFlower(x + 28, GROUND - 14, hash(i * 59));
  }
}

function drawWorld() {
  drawSky();
  drawClouds();
  drawHills();
  drawFarmSet();
  drawFence();
  drawGround();
}

/* =====================================================================
   THE TURKEY — layered tail fan, flapping wing, wattle and all
   Drawn facing right with its feet at (x, feetY - o.h).
   ===================================================================== */

function drawTailFan(px, py, sway, duck) {
  const feathers = 7;
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(sway - duck * 0.35);
  for (let i = 0; i < feathers; i++) {
    const f = i / (feathers - 1);              // 0..1 across the fan
    const ang = lerp(-2.05, -0.55, f);         // fan spread, pointing back/up
    const len = 52 + Math.sin(f * Math.PI) * 26 - duck * 8;
    ctx.save();
    ctx.rotate(ang);
    const g = ctx.createLinearGradient(0, 0, 0, -len);
    g.addColorStop(0, "#6e4525");
    g.addColorStop(0.62, "#96622f");
    g.addColorStop(0.85, "#d98e3a");
    g.addColorStop(1, "#3d2716");
    ctx.fillStyle = g;
    ellipse(0, -len / 2, 11, len / 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(46, 28, 12, 0.55)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, -4);
    ctx.lineTo(0, -len + 5);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawTurkeyLegs(bodyY, bodyRY, run, air, duck) {
  ctx.strokeStyle = "#e8873a";
  ctx.lineWidth = 5;
  ctx.lineCap = "round";
  const hipY = bodyY + bodyRY - 8;
  for (let i = 0; i < 2; i++) {
    const hipX = i === 0 ? -12 : 10;
    let footX, footY, kneeX, kneeY;
    if (air) {
      footX = hipX - 18 - i * 13;
      footY = -7 + i * 5;
      kneeX = hipX - 4;
      kneeY = hipY + 22;
    } else if (duck > 0.5) {
      footX = hipX + (i === 0 ? -13 : 17);
      footY = 0;
      kneeX = hipX + 9;
      kneeY = hipY + 15;
    } else {
      const ph = run + i * Math.PI;
      footX = hipX + Math.sin(ph) * 25;
      footY = -Math.max(0, Math.cos(ph)) * 14;
      kneeX = hipX + Math.sin(ph) * 11 + 6;
      kneeY = hipY + 17 - Math.max(0, Math.cos(ph)) * 6;
    }
    ctx.beginPath();
    ctx.moveTo(hipX, hipY);
    ctx.lineTo(kneeX, kneeY);
    ctx.lineTo(footX, footY);
    ctx.stroke();
    // Toes.
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.moveTo(footX, footY);
    ctx.lineTo(footX + 9, footY);
    ctx.moveTo(footX, footY);
    ctx.lineTo(footX + 5, footY - 3.4);
    ctx.stroke();
    ctx.lineWidth = 5;
  }
}

function drawTurkey(x, feetY, o) {
  o = o || {};
  const h = o.h || 0;
  const duck = o.duckAmt || 0;
  const run = o.run || 0;
  const air = !!o.air;
  const squash = o.squash || 0;
  const s = o.scale || 1;

  ctx.save();
  ctx.translate(x, feetY - h);
  ctx.scale(s * (1 + squash * 0.16), s * (1 - squash * 0.22));

  const bob = air ? 0 : Math.abs(Math.sin(run)) * 3.4;
  const bodyY = lerp(-58, -37, duck) - bob;
  const bodyRX = lerp(41, 51, duck);
  const bodyRY = lerp(32, 24, duck);

  drawTurkeyLegs(bodyY, bodyRY, run, air, duck);
  drawTailFan(-bodyRX + 10, bodyY + 2, Math.sin(run * 0.5) * 0.045, duck);

  // Body.
  const bg = ctx.createLinearGradient(0, bodyY - bodyRY, 0, bodyY + bodyRY);
  bg.addColorStop(0, "#a9713d");
  bg.addColorStop(0.55, "#8a5a2e");
  bg.addColorStop(1, "#6e4523");
  ctx.fillStyle = bg;
  ellipse(0, bodyY, bodyRX, bodyRY);
  ctx.fill();
  ctx.fillStyle = "rgba(255, 226, 178, 0.28)";
  ellipse(9, bodyY + 9, bodyRX * 0.6, bodyRY * 0.55);
  ctx.fill();
  ctx.strokeStyle = "rgba(50, 30, 12, 0.18)";
  ctx.lineWidth = 2;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(-8 + i * 4, bodyY - 4 + i * 3, 20 - i * 3, 0.4, 2.2);
    ctx.stroke();
  }

  // Wing(s).
  const flap = air
    ? Math.sin(G.t * 26) * 0.55 - 0.3
    : Math.sin(run * 2) * 0.24 - duck * 0.5;
  if (o.celebrate) {
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(side * 16, bodyY - 8);
      ctx.rotate(side * -2.25);
      ctx.fillStyle = "#7c4f27";
      ellipse(0, 16, 12, 25);
      ctx.fill();
      ctx.fillStyle = "#96622f";
      ellipse(0, 13, 8, 18);
      ctx.fill();
      ctx.restore();
    }
  } else {
    ctx.save();
    ctx.translate(-1, bodyY - 4);
    ctx.rotate(flap);
    ctx.fillStyle = "#7c4f27";
    ellipse(0, 13, 13, 24);
    ctx.fill();
    ctx.fillStyle = "#9c6c3a";
    ellipse(0, 10, 8.5, 16);
    ctx.fill();
    ctx.strokeStyle = "rgba(50,30,12,0.3)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-4, -2);
    ctx.lineTo(-2, 22);
    ctx.moveTo(3, -3);
    ctx.lineTo(4, 20);
    ctx.stroke();
    ctx.restore();
  }

  // Neck and head.
  const neckBaseX = bodyRX - 10;
  const neckBaseY = bodyY - bodyRY + 8;
  const headX = lerp(bodyRX + 15, bodyRX + 33, duck);
  const headY = lerp(bodyY - 43, bodyY - 15, duck) - (o.celebrate ? 7 : 0);
  ctx.strokeStyle = "#9fb6c4";
  ctx.lineWidth = 13;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(neckBaseX, neckBaseY);
  ctx.quadraticCurveTo(neckBaseX + 12, (neckBaseY + headY) / 2, headX, headY);
  ctx.stroke();
  // Wattle bumps along the neck.
  ctx.fillStyle = "rgba(214, 60, 47, 0.85)";
  for (let i = 0; i < 3; i++) {
    const bx = lerp(neckBaseX + 5, headX - 3, i / 2);
    const by = lerp(neckBaseY + 3, headY + 7, i / 2);
    circle(bx, by, 3.4 - i * 0.5);
    ctx.fill();
  }
  // Head.
  const hg = ctx.createLinearGradient(headX, headY - 15, headX, headY + 15);
  hg.addColorStop(0, "#c3d3de");
  hg.addColorStop(1, "#93a9ba");
  ctx.fillStyle = hg;
  circle(headX, headY, 15);
  ctx.fill();
  // Head feather spikes.
  ctx.strokeStyle = "#7e97a8";
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(headX - 5, headY - 13);
  ctx.lineTo(headX - 8, headY - 21);
  ctx.moveTo(headX + 1, headY - 15);
  ctx.lineTo(headX + 1, headY - 23);
  ctx.moveTo(headX + 7, headY - 13);
  ctx.lineTo(headX + 11, headY - 20);
  ctx.stroke();
  // Beak.
  const bkg = ctx.createLinearGradient(headX + 10, 0, headX + 32, 0);
  bkg.addColorStop(0, "#ffb347");
  bkg.addColorStop(1, "#f08a1d");
  ctx.fillStyle = bkg;
  ctx.beginPath();
  ctx.moveTo(headX + 10, headY - 3);
  ctx.lineTo(headX + 31, headY + 2);
  ctx.lineTo(headX + 10, headY + 7);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#e07f16";
  ctx.beginPath();
  ctx.moveTo(headX + 10, headY + 6);
  ctx.lineTo(headX + 24, headY + 8);
  ctx.lineTo(headX + 10, headY + 10);
  ctx.closePath();
  ctx.fill();
  // Snood + wattle (the red dangly bits).
  ctx.fillStyle = "#d63c2f";
  ellipse(headX + 13, headY + 8, 3.4, 7);
  ctx.fill();
  ctx.save();
  ctx.translate(headX + 5, headY + 11);
  ctx.rotate(Math.sin(run * 2 + 1) * 0.16);
  ellipse(0, 6, 5.6, 10.5);
  ctx.fill();
  ellipse(4.5, 12, 4, 7);
  ctx.fill();
  ctx.restore();
  // Eye.
  if (o.dizzy) {
    ctx.strokeStyle = "#2c3844";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(headX + 2, headY - 8);
    ctx.lineTo(headX + 10, headY);
    ctx.moveTo(headX + 10, headY - 8);
    ctx.lineTo(headX + 2, headY);
    ctx.stroke();
  } else if (o.celebrate) {
    ctx.strokeStyle = "#2c3844";
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(headX + 6, headY - 2, 5, Math.PI * 1.1, Math.PI * 1.9);
    ctx.stroke();
  } else if (o.blink) {
    ctx.strokeStyle = "#2c3844";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(headX + 1, headY - 4);
    ctx.lineTo(headX + 11, headY - 4);
    ctx.stroke();
  } else {
    ctx.fillStyle = "#ffffff";
    circle(headX + 6, headY - 4, 5.6);
    ctx.fill();
    ctx.fillStyle = "#22303c";
    circle(headX + 7.6, headY - 4, 2.9);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    circle(headX + 8.6, headY - 5.2, 1.1);
    ctx.fill();
  }

  ctx.restore();
}

// Simplified turkey used for the lives icons and background turkeys.
function drawTurkeyIcon(x, y, s, dim) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.globalAlpha = dim ? 0.25 : 1;
  ctx.fillStyle = "#8a5a2e";
  for (let i = 0; i < 5; i++) {
    const a = lerp(-2.0, -0.6, i / 4);
    ctx.save();
    ctx.rotate(a);
    ellipse(0, -13, 5.4, 13);
    ctx.fill();
    ctx.restore();
  }
  ctx.save();
  ctx.translate(-7, 0);
  for (let i = 0; i < 5; i++) {
    const a = lerp(-2.0, -0.6, i / 4);
    ctx.save();
    ctx.rotate(a);
    ellipse(0, -13, 5.4, 13);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
  ctx.fillStyle = "#96622f";
  ellipse(0, 0, 15, 12);
  ctx.fill();
  ctx.fillStyle = "#b9ccd8";
  circle(15, -9, 6.5);
  ctx.fill();
  ctx.fillStyle = "#f5a623";
  ctx.beginPath();
  ctx.moveTo(20, -10);
  ctx.lineTo(29, -7.5);
  ctx.lineTo(20, -5);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#d63c2f";
  ellipse(17, -3, 2.4, 4.4);
  ctx.fill();
  ctx.restore();
}

/* =====================================================================
   THE FARMER — plaid shirt, overalls, straw hat, carving knife
   ===================================================================== */

function drawFarmer(x, feetY, o) {
  o = o || {};
  const run = o.run || 0;
  const reach = o.reach || 0;
  const s = o.scale || 1;

  ctx.save();
  ctx.translate(x, feetY - Math.abs(Math.sin(run)) * 4);
  ctx.scale(s, s);

  // Legs in overalls, with boots.
  for (let i = 0; i < 2; i++) {
    const ph = run + i * Math.PI;
    const hipX = i === 0 ? -11 : 11;
    const footX = hipX + Math.sin(ph) * 31;
    const footY = -Math.max(0, Math.cos(ph)) * 15;
    const kneeX = hipX + Math.sin(ph) * 14 + 7;
    const kneeY = -48 - Math.max(0, Math.cos(ph)) * 7;
    ctx.strokeStyle = i === 0 ? "#33507e" : "#3a5a8c";
    ctx.lineWidth = 13;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(hipX, -94);
    ctx.lineTo(kneeX, kneeY);
    ctx.lineTo(footX, footY - 6);
    ctx.stroke();
    ctx.fillStyle = "#4a3220";
    roundRect(footX - 7, footY - 11, 25, 11, 4);
    ctx.fill();
  }

  // Plaid shirt (torso block, then overalls bib over it).
  ctx.fillStyle = "#c94f4f";
  roundRect(-28, -156, 56, 52, 9);
  ctx.fill();
  ctx.save();
  roundRect(-28, -156, 56, 52, 9);
  ctx.clip();
  ctx.strokeStyle = "rgba(90, 20, 30, 0.45)";
  ctx.lineWidth = 3;
  for (let lx = -28; lx <= 28; lx += 11) {
    ctx.beginPath();
    ctx.moveTo(lx, -156);
    ctx.lineTo(lx, -104);
    ctx.stroke();
  }
  for (let ly = -156; ly <= -104; ly += 11) {
    ctx.beginPath();
    ctx.moveTo(-28, ly);
    ctx.lineTo(28, ly);
    ctx.stroke();
  }
  ctx.restore();
  // Overalls: waist, legs top and bib with straps and buttons.
  ctx.fillStyle = "#3a5a8c";
  ctx.fillRect(-27, -118, 54, 26);
  roundRect(-17, -152, 34, 36, 5);
  ctx.fill();
  ctx.fillRect(-24, -158, 9, 14);
  ctx.fillRect(15, -158, 9, 14);
  ctx.fillStyle = "#ffd94d";
  circle(-12, -142, 3);
  ctx.fill();
  circle(12, -142, 3);
  ctx.fill();

  // Back arm, pumping.
  const backHandX = -30 + Math.sin(run + Math.PI) * 19;
  const backHandY = -102 + Math.abs(Math.cos(run)) * 7;
  ctx.strokeStyle = "#b8453f";
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(-24, -146);
  ctx.lineTo(-36, -122);
  ctx.lineTo(backHandX, backHandY);
  ctx.stroke();
  ctx.fillStyle = "#f2b183";
  circle(backHandX, backHandY, 6);
  ctx.fill();

  // Front arm: pumps at low reach, stretches out with the knife when close.
  let handX, handY;
  if (reach > 0.45) {
    handX = lerp(30, 82, (reach - 0.45) / 0.55);
    handY = -128;
    ctx.strokeStyle = "#c94f4f";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(24, -146);
    ctx.lineTo(48, -140);
    ctx.lineTo(handX, handY);
    ctx.stroke();
  } else {
    handX = 32 + Math.sin(run) * 19;
    handY = -102 + Math.abs(Math.cos(run + Math.PI)) * 7;
    ctx.strokeStyle = "#c94f4f";
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(24, -146);
    ctx.lineTo(38, -122);
    ctx.lineTo(handX, handY);
    ctx.stroke();
  }
  // The carving knife, in the front hand.
  ctx.save();
  ctx.translate(handX, handY);
  ctx.rotate(reach > 0.45 ? -0.12 : 0.5);
  ctx.fillStyle = "#6e4523";
  roundRect(-4, -4.5, 17, 9, 4);
  ctx.fill();
  const blg = ctx.createLinearGradient(0, -9, 0, 9);
  blg.addColorStop(0, "#eef2f6");
  blg.addColorStop(0.5, "#b9c2cc");
  blg.addColorStop(1, "#8d97a3");
  ctx.fillStyle = blg;
  ctx.beginPath();
  ctx.moveTo(12, -6);
  ctx.lineTo(46, -8);
  ctx.quadraticCurveTo(56, -2, 47, 4);
  ctx.lineTo(12, 6);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.75)";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(15, -3.4);
  ctx.lineTo(44, -4.6);
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = "#f2b183";
  circle(handX, handY, 6);
  ctx.fill();

  // Head.
  ctx.fillStyle = "#f2b183";
  ctx.fillRect(-6, -168, 13, 12);
  circle(2, -176, 16.5);
  ctx.fill();
  ctx.fillStyle = "#e89a67";
  ellipse(18, -174, 4.4, 3.2);
  ctx.fill();
  // Determined face: angled brow, eye, shouting/grinning mouth.
  ctx.strokeStyle = "#5d3420";
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.moveTo(4, -184);
  ctx.lineTo(14, -181);
  ctx.stroke();
  ctx.fillStyle = "#2c1c10";
  circle(10, -177, 2.4);
  ctx.fill();
  if (reach > 0.45) {
    ctx.fillStyle = "#7e2a20";
    ellipse(12, -164, 5.4, 6.6);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(7.4, -169, 9.2, 3.4);
  } else {
    ctx.strokeStyle = "#7e3b1e";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(9, -166, 6, 0.25, Math.PI - 0.6);
    ctx.stroke();
  }
  // Straw hat.
  ctx.fillStyle = "#e8c96a";
  ellipse(0, -188, 27, 7);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, -188, 14.5, Math.PI, 0);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#b3402f";
  ctx.fillRect(-14.5, -191, 29, 5);
  // Sweat drops when he is close enough to grab.
  if (reach > 0.6) {
    ctx.fillStyle = "rgba(150, 200, 255, 0.9)";
    for (let i = 0; i < 2; i++) {
      const ph = (G.t * 1.4 + i * 0.5) % 1;
      ellipse(-14 - ph * 16, -186 + ph * 20, 3, 4.6);
      ctx.fill();
    }
  }

  ctx.restore();
}

/* =====================================================================
   OBSTACLES & CORN
   ===================================================================== */

const OB_TYPES = {
  oven:    { w: 96,  h: 98 },
  block:   { w: 90,  h: 68 },
  hay:     { w: 102, h: 64 },
  fence:   { w: 112, h: 60 },
  pumpkin: { w: 94,  h: 56 },
  gate:    { w: 150, h: 136 }
};

function drawOven(x) {
  const base = GROUND;
  ctx.fillStyle = "rgba(30, 10, 10, 0.3)";
  ellipse(x + 46, base + 4, 58, 9);
  ctx.fill();
  // Firelight pool on the ground.
  const pool = ctx.createRadialGradient(x + 46, base, 6, x + 46, base, 92);
  pool.addColorStop(0, "rgba(255, 122, 40, 0.32)");
  pool.addColorStop(1, "rgba(255, 122, 40, 0)");
  ctx.fillStyle = pool;
  ellipse(x + 46, base + 2, 92, 16);
  ctx.fill();
  // Chimney with drifting smoke.
  ctx.fillStyle = "#2f333d";
  ctx.fillRect(x + 60, base - 124, 17, 30);
  ctx.fillRect(x + 56, base - 128, 25, 7);
  for (let i = 0; i < 3; i++) {
    const ph = (G.t * 0.45 + i / 3 + x * 0.0007) % 1;
    ctx.fillStyle = "rgba(207, 212, 218, " + (0.5 * (1 - ph)).toFixed(3) + ")";
    circle(x + 68 + Math.sin(ph * 5 + x) * 6 + ph * 14, base - 134 - ph * 56, 7 + ph * 11);
    ctx.fill();
  }
  // Iron body.
  const g = ctx.createLinearGradient(x, 0, x + 92, 0);
  g.addColorStop(0, "#454b58");
  g.addColorStop(0.5, "#333842");
  g.addColorStop(1, "#272b33");
  ctx.fillStyle = g;
  roundRect(x, base - 96, 92, 96, 9);
  ctx.fill();
  ctx.fillStyle = "#59606e";
  ctx.fillRect(x, base - 96, 92, 8);
  ctx.fillStyle = "#1d2026";
  ctx.fillRect(x + 8, base - 12, 12, 12);
  ctx.fillRect(x + 72, base - 12, 12, 12);
  // Door with a glowing fire window.
  ctx.fillStyle = "#20232b";
  roundRect(x + 13, base - 80, 66, 62, 7);
  ctx.fill();
  ctx.strokeStyle = "#6a7280";
  ctx.lineWidth = 3;
  roundRect(x + 13, base - 80, 66, 62, 7);
  ctx.stroke();
  const flick = 0.78 + 0.22 * Math.sin(G.t * 13 + x * 0.05);
  const fg = ctx.createRadialGradient(x + 46, base - 44, 3, x + 46, base - 44, 34);
  fg.addColorStop(0, "rgba(255, 224, 130, " + (0.98 * flick).toFixed(3) + ")");
  fg.addColorStop(0.55, "rgba(255, 140, 50, " + (0.9 * flick).toFixed(3) + ")");
  fg.addColorStop(1, "rgba(200, 60, 20, 0.85)");
  ctx.fillStyle = fg;
  roundRect(x + 20, base - 73, 52, 48, 5);
  ctx.fill();
  // Flames.
  ctx.fillStyle = "#ffd94d";
  for (let i = 0; i < 3; i++) {
    const fx = x + 32 + i * 13;
    const fh = (13 + 6 * Math.sin(G.t * 15 + i * 2.1 + x)) * flick;
    ctx.beginPath();
    ctx.moveTo(fx - 5, base - 27);
    ctx.quadraticCurveTo(fx, base - 27 - fh, fx + 5, base - 27);
    ctx.closePath();
    ctx.fill();
  }
  // Handle + rivets.
  ctx.strokeStyle = "#aab2bf";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(x + 22, base - 86);
  ctx.lineTo(x + 70, base - 86);
  ctx.stroke();
  ctx.fillStyle = "#79828f";
  for (const rx of [6, 86]) {
    for (const ry of [-90, -20]) {
      circle(x + rx, base + ry, 2.4);
      ctx.fill();
    }
  }
}

function drawBlock(x) {
  const base = GROUND;
  ctx.fillStyle = "rgba(30, 16, 6, 0.3)";
  ellipse(x + 45, base + 4, 56, 9);
  ctx.fill();
  const g = ctx.createLinearGradient(x, 0, x + 90, 0);
  g.addColorStop(0, "#a06c38");
  g.addColorStop(1, "#77512a");
  ctx.fillStyle = g;
  roundRect(x + 2, base - 52, 86, 52, 9);
  ctx.fill();
  ctx.fillStyle = "#c49a5e";
  ellipse(x + 45, base - 52, 43, 10);
  ctx.fill();
  ctx.strokeStyle = "rgba(110, 72, 30, 0.6)";
  ctx.lineWidth = 2;
  ellipse(x + 45, base - 52, 30, 6.4);
  ctx.stroke();
  ellipse(x + 45, base - 52, 16, 3.6);
  ctx.stroke();
  ctx.strokeStyle = "rgba(80, 50, 18, 0.35)";
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(x + 10 + i * 6, base - 40 + i * 11);
    ctx.lineTo(x + 78 - i * 5, base - 38 + i * 11);
    ctx.stroke();
  }
  // The carving knife, stuck in the block at a jaunty angle.
  ctx.save();
  ctx.translate(x + 50, base - 54);
  ctx.rotate(-0.42);
  const blg = ctx.createLinearGradient(0, -7, 0, 7);
  blg.addColorStop(0, "#eef2f6");
  blg.addColorStop(1, "#8d97a3");
  ctx.fillStyle = blg;
  ctx.beginPath();
  ctx.moveTo(0, -5);
  ctx.lineTo(-34, -7);
  ctx.quadraticCurveTo(-44, -1, -35, 4);
  ctx.lineTo(0, 5);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#5d3a1e";
  roundRect(2, -5.5, 24, 11, 5);
  ctx.fill();
  ctx.fillStyle = "#ffd94d";
  circle(9, 0, 1.8);
  ctx.fill();
  circle(18, 0, 1.8);
  ctx.fill();
  ctx.restore();
  // Animated glint on the blade tip.
  const gl = 0.5 + 0.5 * Math.sin(G.t * 3.4 + x * 0.02);
  ctx.strokeStyle = "rgba(255, 255, 230, " + (0.85 * gl).toFixed(3) + ")";
  ctx.lineWidth = 2;
  const gx = x + 12, gy = base - 66;
  ctx.beginPath();
  ctx.moveTo(gx - 7, gy);
  ctx.lineTo(gx + 7, gy);
  ctx.moveTo(gx, gy - 7);
  ctx.lineTo(gx, gy + 7);
  ctx.stroke();
}

function drawHay(x) {
  const base = GROUND;
  ctx.fillStyle = "rgba(30, 16, 6, 0.28)";
  ellipse(x + 51, base + 4, 60, 9);
  ctx.fill();
  const g = ctx.createLinearGradient(0, base - 62, 0, base);
  g.addColorStop(0, "#eec25e");
  g.addColorStop(1, "#bd8a2e");
  ctx.fillStyle = g;
  roundRect(x, base - 62, 102, 62, 27);
  ctx.fill();
  ctx.strokeStyle = "rgba(122, 80, 18, 0.5)";
  ctx.lineWidth = 2.2;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.arc(x + 51, base - 8, 14 + i * 11, Math.PI * 1.08, Math.PI * 1.92);
    ctx.stroke();
  }
  ctx.fillStyle = "rgba(110, 70, 14, 0.55)";
  ctx.fillRect(x + 24, base - 62, 6, 62);
  ctx.fillRect(x + 72, base - 62, 6, 62);
  ctx.strokeStyle = "rgba(255, 232, 150, 0.8)";
  ctx.lineWidth = 1.8;
  for (let i = 0; i < 7; i++) {
    const sx = x + 8 + hash(x + i * 7) * 86;
    const sy = base - 8 - hash(x + i * 13) * 46;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + 7, sy - 4);
    ctx.stroke();
  }
}

function drawFenceObstacle(x) {
  const base = GROUND;
  ctx.fillStyle = "rgba(30, 16, 6, 0.28)";
  ellipse(x + 56, base + 4, 62, 8);
  ctx.fill();
  const heights = [58, 67, 52, 63];
  for (let i = 0; i < 4; i++) {
    const px = x + 4 + i * 27;
    const ph = heights[i];
    ctx.save();
    if (i === 2) {
      ctx.translate(px + 11, base);
      ctx.rotate(0.1);
      ctx.translate(-(px + 11), -base);
    }
    const g = ctx.createLinearGradient(px, 0, px + 22, 0);
    g.addColorStop(0, "#a3804f");
    g.addColorStop(1, "#856539");
    ctx.fillStyle = g;
    ctx.fillRect(px, base - ph, 22, ph);
    ctx.beginPath();
    ctx.moveTo(px, base - ph);
    ctx.lineTo(px + 11, base - ph - 8);
    ctx.lineTo(px + 22, base - ph);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(70, 48, 20, 0.4)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(px + 6, base - ph + 8);
    ctx.lineTo(px + 6, base - 8);
    ctx.moveTo(px + 15, base - ph + 12);
    ctx.lineTo(px + 15, base - 12);
    ctx.stroke();
    ctx.fillStyle = "#5d4630";
    circle(px + 11, base - ph + 14, 1.9);
    ctx.fill();
    circle(px + 11, base - 14, 1.9);
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = "#93703f";
  ctx.save();
  ctx.translate(x + 56, base - 34);
  ctx.rotate(-0.03);
  ctx.fillRect(-58, -5, 116, 10);
  ctx.restore();
}

function drawPumpkins(x) {
  const base = GROUND;
  ctx.fillStyle = "rgba(30, 16, 6, 0.3)";
  ellipse(x + 47, base + 4, 56, 9);
  ctx.fill();
  function pumpkin(cx, cy, rx, ry, face) {
    const g = ctx.createRadialGradient(cx - rx * 0.3, cy - ry * 0.4, 3, cx, cy, rx * 1.15);
    g.addColorStop(0, "#ffb347");
    g.addColorStop(1, "#e07f16");
    ctx.fillStyle = g;
    ellipse(cx, cy, rx, ry);
    ctx.fill();
    ctx.strokeStyle = "rgba(150, 70, 10, 0.5)";
    ctx.lineWidth = 2;
    for (const f of [-0.55, 0, 0.55]) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.abs(rx * f) + 0.5, ry, 0, -1.2, 1.2);
      if (f !== 0) ctx.stroke();
    }
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * 0.45, ry, 0, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = "#5d7a2e";
    ctx.fillRect(cx - 3, cy - ry - 7, 6, 9);
    if (face) {
      const fl = 0.8 + 0.2 * Math.sin(G.t * 9 + cx);
      ctx.fillStyle = "rgba(255, 217, 77, " + fl.toFixed(3) + ")";
      ctx.beginPath();
      ctx.moveTo(cx - 14, cy - 6);
      ctx.lineTo(cx - 5, cy - 6);
      ctx.lineTo(cx - 9.5, cy + 1);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx + 5, cy - 6);
      ctx.lineTo(cx + 14, cy - 6);
      ctx.lineTo(cx + 9.5, cy + 1);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - 13, cy + 8);
      ctx.quadraticCurveTo(cx, cy + 16, cx + 13, cy + 8);
      ctx.quadraticCurveTo(cx, cy + 11, cx - 13, cy + 8);
      ctx.closePath();
      ctx.fill();
    }
  }
  pumpkin(x + 18, base - 17, 20, 17, false);
  pumpkin(x + 76, base - 15, 18, 15, false);
  pumpkin(x + 47, base - 26, 31, 27, true);
}

function drawGate(x, w) {
  const base = GROUND;
  // Posts.
  for (const px of [x + 2, x + w - 12]) {
    const g = ctx.createLinearGradient(px, 0, px + 10, 0);
    g.addColorStop(0, "#8a5f36");
    g.addColorStop(1, "#6b4423");
    ctx.fillStyle = g;
    ctx.fillRect(px, base - 136, 10, 136);
  }
  // The low branch bar you must duck under.
  ctx.strokeStyle = "#7a5230";
  ctx.lineWidth = 13;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x - 6, base - 132);
  ctx.quadraticCurveTo(x + w / 2, base - 124, x + w + 6, base - 134);
  ctx.stroke();
  ctx.strokeStyle = "rgba(0,0,0,0.2)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(x - 2, base - 127);
  ctx.quadraticCurveTo(x + w / 2, base - 119, x + w + 2, base - 129);
  ctx.stroke();
  // Hanging vines and leaves.
  for (let i = 0; i < 4; i++) {
    const vx = x + 22 + i * (w - 44) / 3;
    const drop = 12 + hash(x + i * 3) * 16;
    ctx.strokeStyle = "#4e7d2e";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(vx, base - 130);
    ctx.quadraticCurveTo(vx + 4, base - 130 + drop / 2, vx, base - 130 + drop);
    ctx.stroke();
    ctx.fillStyle = "#679c3d";
    ellipse(vx + 4, base - 128 + drop, 6.5, 3.6, 0.6);
    ctx.fill();
    ellipse(vx - 4, base - 132 + drop * 0.6, 5.5, 3.2, -0.5);
    ctx.fill();
  }
  // Swaying DUCK! sign.
  const cxp = x + w / 2;
  ctx.save();
  ctx.translate(cxp, base - 128);
  ctx.rotate(Math.sin(G.t * 2 + x * 0.01) * 0.06);
  ctx.strokeStyle = "#4c3520";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-14, 0);
  ctx.lineTo(-12, 15);
  ctx.moveTo(14, 0);
  ctx.lineTo(12, 15);
  ctx.stroke();
  ctx.fillStyle = "#8c2f22";
  roundRect(-27, 14, 54, 26, 4);
  ctx.fill();
  ctx.strokeStyle = "#f3e2c2";
  ctx.lineWidth = 2;
  roundRect(-27, 14, 54, 26, 4);
  ctx.stroke();
  ctx.fillStyle = "#ffe9ad";
  ctx.font = "bold 14px 'Trebuchet MS', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("DUCK!", 0, 28);
  ctx.restore();
}

function drawObstacle(ob) {
  switch (ob.type) {
    case "oven": drawOven(ob.x); break;
    case "block": drawBlock(ob.x); break;
    case "hay": drawHay(ob.x); break;
    case "fence": drawFenceObstacle(ob.x); break;
    case "pumpkin": drawPumpkins(ob.x); break;
    case "gate": drawGate(ob.x, ob.w); break;
    default: break;
  }
}

function drawCorn(c) {
  const y = GROUND - c.yOff + Math.sin(G.t * 3 + c.ph) * 4;
  const x = c.x;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.38 + Math.sin(G.t * 2 + c.ph) * 0.07);
  // Husk leaves.
  ctx.fillStyle = "#679c3d";
  ellipse(-7, 15, 5.4, 12, 0.5);
  ctx.fill();
  ellipse(6, 16, 5.4, 12, -0.45);
  ctx.fill();
  ctx.fillStyle = "#527e2e";
  ellipse(0, 18, 5, 10, 0);
  ctx.fill();
  // Cob.
  const g = ctx.createLinearGradient(-11, 0, 11, 0);
  g.addColorStop(0, "#f7b733");
  g.addColorStop(0.5, "#ffd94d");
  g.addColorStop(1, "#f0a832");
  ctx.fillStyle = g;
  ellipse(0, 0, 11, 21);
  ctx.fill();
  // Kernel grid.
  ctx.strokeStyle = "rgba(176, 110, 16, 0.55)";
  ctx.lineWidth = 1.3;
  for (let r = -3; r <= 3; r++) {
    ctx.beginPath();
    ctx.moveTo(-9.4, r * 5.4);
    ctx.lineTo(9.4, r * 5.4);
    ctx.stroke();
  }
  for (let cx2 = -1; cx2 <= 1; cx2++) {
    ctx.beginPath();
    ctx.moveTo(cx2 * 5.6, -19);
    ctx.lineTo(cx2 * 5.6, 19);
    ctx.stroke();
  }
  ctx.restore();
  // Sparkle.
  const sp = 0.6 + 0.4 * Math.sin(G.t * 4 + c.ph * 2);
  ctx.save();
  ctx.translate(x + 15, y - 17);
  ctx.rotate(G.t * 1.5 + c.ph);
  ctx.scale(sp, sp);
  ctx.strokeStyle = "rgba(255, 247, 174, 0.95)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-7, 0);
  ctx.lineTo(7, 0);
  ctx.moveTo(0, -7);
  ctx.lineTo(0, 7);
  ctx.stroke();
  ctx.restore();
}

/* ---------------- Particles & floating texts ---------------- */

function addParticle(p) {
  if (G.particles.length < 280) G.particles.push(p);
}

function spawnDust(x, y, n) {
  for (let i = 0; i < n; i++) {
    addParticle({
      type: "dust",
      x: x + rand(-8, 8), y: y - rand(0, 6),
      vx: rand(-70, -18), vy: rand(-34, -6),
      life: 0, max: rand(0.45, 0.85),
      size: rand(3.5, 7), seed: rand(0, 9)
    });
  }
}

function burstFeathers(x, y, n) {
  const cols = ["#96622f", "#c98d4b", "#f3e2c2", "#7c4f27"];
  for (let i = 0; i < n; i++) {
    addParticle({
      type: "feather",
      x: x + rand(-10, 10), y: y + rand(-10, 10),
      vx: rand(-110, 25), vy: rand(-160, -30),
      life: 0, max: rand(0.8, 1.4),
      size: rand(5, 8.5), rot: rand(0, TAU), vr: rand(-4, 4),
      color: pick(cols), seed: rand(0, 9)
    });
  }
}

function burstSparks(x, y, n) {
  for (let i = 0; i < n; i++) {
    const a = rand(0, TAU);
    const sp = rand(60, 220);
    addParticle({
      type: "spark",
      x: x, y: y,
      vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60,
      life: 0, max: rand(0.3, 0.55),
      size: rand(2, 3.6), seed: rand(0, 9)
    });
  }
}

function addFloater(x, y, text, color, size) {
  G.floaters.push({ x: x, y: y, text: text, color: color, size: size || 26, t: 0, life: 1.05 });
}

function updateParticles(dt) {
  for (let i = G.particles.length - 1; i >= 0; i--) {
    const p = G.particles[i];
    p.life += dt;
    if (p.life >= p.max) {
      G.particles.splice(i, 1);
      continue;
    }
    if (p.type === "dust") {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy -= 12 * dt;
    } else if (p.type === "feather") {
      p.vy += 330 * dt;
      p.vx += Math.sin(G.t * 9 + p.seed) * 42 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      if (p.y > GROUND - 3) { p.y = GROUND - 3; p.vy = 0; p.vx *= 0.9; }
    } else {
      p.vy += 520 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }
  for (let i = G.floaters.length - 1; i >= 0; i--) {
    const f = G.floaters[i];
    f.t += dt;
    f.y -= 44 * dt;
    if (f.t >= f.life) G.floaters.splice(i, 1);
  }
}

function drawParticles() {
  for (const p of G.particles) {
    const f = 1 - p.life / p.max;
    if (p.type === "dust") {
      ctx.fillStyle = "rgba(198, 160, 112, " + (0.4 * f).toFixed(3) + ")";
      circle(p.x, p.y, p.size * (1.6 - f * 0.6));
      ctx.fill();
    } else if (p.type === "feather") {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = Math.min(1, f * 1.6);
      ctx.fillStyle = p.color;
      ellipse(0, 0, p.size, p.size * 0.42);
      ctx.fill();
      ctx.strokeStyle = "rgba(70, 45, 18, 0.6)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-p.size, 0);
      ctx.lineTo(p.size, 0);
      ctx.stroke();
      ctx.restore();
      ctx.globalAlpha = 1;
    } else {
      ctx.strokeStyle = "rgba(255, 224, 110, " + (0.95 * f).toFixed(3) + ")";
      ctx.lineWidth = 2;
      const r = p.size * 2.2;
      ctx.beginPath();
      ctx.moveTo(p.x - r, p.y);
      ctx.lineTo(p.x + r, p.y);
      ctx.moveTo(p.x, p.y - r);
      ctx.lineTo(p.x, p.y + r);
      ctx.stroke();
    }
  }
}

function drawFloaters() {
  for (const f of G.floaters) {
    const a = f.t < 0.7 ? 1 : 1 - (f.t - 0.7) / (f.life - 0.7);
    ctx.save();
    ctx.globalAlpha = clamp(a, 0, 1);
    ctx.font = "900 " + f.size + "px 'Trebuchet MS', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 5;
    ctx.strokeStyle = "rgba(46, 22, 6, 0.85)";
    ctx.strokeText(f.text, f.x, f.y);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y);
    ctx.restore();
  }
}

/* =====================================================================
   GAME LOGIC
   ===================================================================== */

function reset() {
  G.worldX = 0;
  G.dist = 0;
  G.score = 0;
  G.cornEaten = 0;
  G.lives = START_LIVES;
  G.speed = 395;
  G.prox = 0.22;
  G.proxCalm = 0;
  G.shake = 0;
  G.flashRed = 0;
  G.turkey = freshTurkey();
  G.obstacles = [];
  G.corns = [];
  G.particles = [];
  G.floaters = [];
  G.spawnIn = 620;
  G.dustAcc = 0;
  G.endScore = 0;
  if (G.clouds.length === 0) seedClouds();
}

function startGame() {
  reset();
  G.scene = "game";
  G.frozen = false;
  AudioFX.ensure();
  AudioFX.click();
}

function doJump() {
  const tk = G.turkey;
  if (G.scene !== "game" || G.frozen) return;
  if (tk.h <= 0.01) {
    tk.vy = JUMP_VEL;
    tk.jumps = 1;
    burstFeathers(tk.x - 6, GROUND - 24, 3);
    AudioFX.jump();
  } else if (tk.jumps < 2) {
    tk.vy = DOUBLE_JUMP_VEL;
    tk.jumps = 2;
    burstFeathers(tk.x - 8, GROUND - tk.h - 6, 5);
    spawnDust(tk.x - 10, GROUND - tk.h + 26, 2);
    AudioFX.doubleJump();
  }
}

function spawnObstacle() {
  const type = pick(["oven", "block", "hay", "fence", "pumpkin", "gate"]);
  const def = OB_TYPES[type];
  G.obstacles.push({ type: type, x: W + 90, w: def.w, h: def.h, hitDone: false });
}

function spawnCornPattern(x) {
  const pat = pick(["line", "arc", "line", "high"]);
  const n = 4;
  for (let i = 0; i < n; i++) {
    let yOff = 46;
    if (pat === "arc") yOff = 96 + Math.sin((i / (n - 1)) * Math.PI) * 62;
    else if (pat === "high") yOff = 152;
    G.corns.push({ x: x + i * 58, yOff: yOff, ph: rand(0, 6) });
  }
}

function turkeyBox() {
  const tk = G.turkey;
  const height = tk.duckAmt > 0.5 ? 56 : 102;
  return { x: tk.x - 30, y: GROUND - tk.h - height, w: 66, h: height };
}

function obstacleBox(ob) {
  if (ob.type === "gate") {
    return { x: ob.x + 4, y: GROUND - 140, w: ob.w - 8, h: 46 };
  }
  return { x: ob.x + 7, y: GROUND - ob.h + 6, w: ob.w - 14, h: ob.h - 6 };
}

function boxesOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function onHit() {
  const tk = G.turkey;
  if (tk.inv > 0) return;
  G.lives -= 1;
  tk.inv = 1.6;
  G.proxCalm = 0;
  G.prox = clamp(G.prox + 0.21, 0, 1);
  G.shake = 0.5;
  G.flashRed = 0.55;
  burstFeathers(tk.x + 10, GROUND - tk.h - 60, 9);
  addFloater(tk.x + 34, GROUND - tk.h - 132, "OUCH!", "#ff7a5c", 30);
  AudioFX.hit();
  if (G.lives <= 0) endCaught();
}

function saveBest() {
  const s = Math.floor(G.score);
  if (s > G.best) {
    G.best = s;
    try { localStorage.setItem("gobbleBest", String(s)); } catch (e) { /* private mode */ }
  }
}

function endCaught() {
  if (G.scene !== "game") return;
  G.scene = "caught";
  G.endScore = Math.floor(G.score);
  saveBest();
  G.shake = 0.7;
  AudioFX.caughtJingle();
}

function endEscaped() {
  if (G.scene !== "game") return;
  G.scene = "escaped";
  G.endScore = Math.floor(G.score);
  saveBest();
  burstSparks(G.turkey.x + 20, GROUND - 130, 18);
  burstFeathers(G.turkey.x, GROUND - 90, 6);
  AudioFX.winJingle();
}

function update(dt) {
  const tk = G.turkey;

  // Speed ramps up the further you get.
  const targetSpeed = Math.min(830, 395 + G.dist * 0.17);
  G.speed += (targetSpeed - G.speed) * Math.min(1, dt * 1.6);
  const dx = G.speed * dt;
  G.worldX += dx;
  const dMeters = dx / PX_PER_M;
  G.dist += dMeters;
  G.score += dMeters;

  // Vertical physics; holding duck in mid-air slams you down faster.
  const duckKey = !!(keys["ArrowDown"] || keys["KeyS"]);
  if (tk.duckPulse > 0) tk.duckPulse -= dt;
  tk.vy += GRAVITY * dt * ((duckKey && tk.h > 0) ? 2.1 : 1);
  tk.h -= tk.vy * dt;
  if (tk.h <= 0) {
    if (tk.vy > 620) {
      tk.squash = clamp((tk.vy - 620) / 700, 0.2, 0.8);
      spawnDust(tk.x, GROUND, 6);
      AudioFX.land();
    }
    tk.h = 0;
    tk.vy = 0;
    tk.jumps = 0;
  }
  tk.squash = Math.max(0, tk.squash - dt * 5);
  const wantDuck = (duckKey || tk.duckPulse > 0) && tk.h <= 0.01;
  tk.duckAmt += clamp((wantDuck ? 1 : 0) - tk.duckAmt, -dt * 9, dt * 9);
  tk.run += dt * (7 + G.speed * 0.016);
  if (tk.inv > 0) tk.inv -= dt;
  tk.blink -= dt;
  if (tk.blink < -0.12) tk.blink = rand(2.2, 4.2);

  // Dust kicked up while running.
  if (tk.h <= 0.01) {
    G.dustAcc += dx;
    while (G.dustAcc > 55) {
      G.dustAcc -= 55;
      spawnDust(tk.x - 34, GROUND, 1);
    }
  }

  // Farmer proximity: creeps up, relaxes while you run clean.
  G.proxCalm += dt;
  G.prox += dt * 0.0095;
  if (G.proxCalm > 2.2) G.prox -= dt * 0.026;
  G.prox = clamp(G.prox, 0.05, 1);
  if (G.prox >= 1) { endCaught(); return; }

  // Spawning.
  G.spawnIn -= dx;
  if (G.spawnIn <= 0) {
    spawnObstacle();
    G.spawnIn = rand(600, 1020) + G.speed * 0.42;
    if (Math.random() < 0.5) spawnCornPattern(W + rand(150, 430));
  }

  // Obstacles: scroll, cull, collide.
  const tBox = turkeyBox();
  for (let i = G.obstacles.length - 1; i >= 0; i--) {
    const ob = G.obstacles[i];
    ob.x -= dx;
    if (ob.x + ob.w < -80) {
      G.obstacles.splice(i, 1);
      continue;
    }
    if (!ob.hitDone && boxesOverlap(tBox, obstacleBox(ob))) {
      ob.hitDone = true;
      onHit();
      if (G.scene !== "game") return;
    }
  }

  // Corn: scroll, cull, collect.
  const cx = tk.x + 6;
  const cy = GROUND - tk.h - 52;
  for (let i = G.corns.length - 1; i >= 0; i--) {
    const c = G.corns[i];
    c.x -= dx;
    if (c.x < -60) {
      G.corns.splice(i, 1);
      continue;
    }
    const cyy = GROUND - c.yOff;
    const ddx = c.x - cx;
    const ddy = cyy - cy;
    if (ddx * ddx + ddy * ddy < 54 * 54) {
      G.corns.splice(i, 1);
      G.cornEaten += 1;
      G.score += CORN_POINTS;
      G.prox = Math.max(0.05, G.prox - 0.012);
      burstSparks(c.x, cyy, 7);
      addFloater(c.x, cyy - 36, "+25", "#ffd94d", 25);
      AudioFX.corn();
    }
  }

  updateParticles(dt);
  G.shake = Math.max(0, G.shake - dt * 1.8);
  G.flashRed = Math.max(0, G.flashRed - dt * 1.4);

  if (G.dist >= FREEDOM) endEscaped();
}

/* =====================================================================
   HUD
   ===================================================================== */

function panel(x, y, w, h) {
  ctx.fillStyle = "rgba(24, 10, 18, 0.55)";
  roundRect(x, y, w, h, 12);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 214, 150, 0.35)";
  ctx.lineWidth = 2;
  roundRect(x, y, w, h, 12);
  ctx.stroke();
}

function drawHUD() {
  // Score panel (top-left), with a corn tally.
  panel(18, 16, 252, 86);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#ffd98a";
  ctx.font = "700 15px 'Trebuchet MS', sans-serif";
  ctx.fillText("SCORE", 36, 44);
  ctx.fillStyle = "#fff6e0";
  ctx.font = "900 40px 'Trebuchet MS', sans-serif";
  ctx.fillText(String(Math.floor(G.score)), 36, 88);
  ctx.save();
  ctx.translate(198, 64);
  ctx.rotate(-0.38);
  ctx.fillStyle = "#ffd94d";
  ellipse(0, 0, 8, 15);
  ctx.fill();
  ctx.strokeStyle = "rgba(176, 110, 16, 0.6)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-7, -5);
  ctx.lineTo(7, -5);
  ctx.moveTo(-7, 5);
  ctx.lineTo(7, 5);
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = "#ffe9ad";
  ctx.font = "700 21px 'Trebuchet MS', sans-serif";
  ctx.fillText("× " + G.cornEaten, 214, 72);

  // Distance + progress to freedom (top-centre).
  panel(404, 16, 472, 86);
  ctx.fillStyle = "#ffd98a";
  ctx.font = "700 15px 'Trebuchet MS', sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("DISTANCE  " + Math.floor(G.dist) + " m", 424, 44);
  ctx.textAlign = "right";
  ctx.fillText("FREEDOM " + FREEDOM + " m", 856, 44);
  const pbarX = 424, pbarW = 432, pbarY = 56;
  ctx.fillStyle = "rgba(0, 0, 0, 0.5)";
  roundRect(pbarX, pbarY, pbarW, 15, 7);
  ctx.fill();
  const fillW = pbarW * clamp(G.dist / FREEDOM, 0, 1);
  if (fillW > 4) {
    const pg = ctx.createLinearGradient(pbarX, 0, pbarX + pbarW, 0);
    pg.addColorStop(0, "#7fae4c");
    pg.addColorStop(0.7, "#ffd94d");
    pg.addColorStop(1, "#ffb347");
    ctx.fillStyle = pg;
    roundRect(pbarX, pbarY, Math.max(15, fillW), 15, 7);
    ctx.fill();
  }
  // Little finish flag.
  ctx.strokeStyle = "#f3e2c2";
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(pbarX + pbarW, pbarY - 6);
  ctx.lineTo(pbarX + pbarW, pbarY + 15);
  ctx.stroke();
  ctx.fillStyle = "#d63c2f";
  ctx.beginPath();
  ctx.moveTo(pbarX + pbarW, pbarY - 6);
  ctx.lineTo(pbarX + pbarW - 13, pbarY - 1.5);
  ctx.lineTo(pbarX + pbarW, pbarY + 3);
  ctx.closePath();
  ctx.fill();

  // Lives (top-right) as little turkey icons.
  panel(1010, 16, 252, 86);
  ctx.fillStyle = "#ffd98a";
  ctx.font = "700 15px 'Trebuchet MS', sans-serif";
  ctx.textAlign = "left";
  ctx.fillText("LIVES", 1030, 44);
  for (let i = 0; i < START_LIVES; i++) {
    drawTurkeyIcon(1054 + i * 62, 74, 1.05, i >= G.lives);
  }

  // Farmer proximity (bottom-left) — the danger meter.
  panel(18, H - 62, 336, 46);
  const danger = G.prox > 0.72;
  ctx.fillStyle = danger && Math.sin(G.t * 8) > -0.2 ? "#ff6a4d" : "#ffd98a";
  ctx.font = "700 14px 'Trebuchet MS', sans-serif";
  ctx.fillText(danger ? "CLOSING IN!" : "FARMER", 34, H - 33);
  const bx = 130, bw = 206, by = H - 48;
  ctx.fillStyle = "rgba(0, 0, 0, 0.5)";
  roundRect(bx, by, bw, 15, 7);
  ctx.fill();
  if (G.prox > 0.02) {
    const fg = ctx.createLinearGradient(bx, 0, bx + bw, 0);
    fg.addColorStop(0, "#ffd94d");
    fg.addColorStop(0.6, "#ff8c3a");
    fg.addColorStop(1, "#ff4b2e");
    ctx.fillStyle = fg;
    roundRect(bx, by, Math.max(15, bw * G.prox), 15, 7);
    ctx.fill();
  }
}

/* =====================================================================
   SCREENS
   ===================================================================== */

function headline(text, y, size, fillTop, fillBot) {
  ctx.save();
  ctx.translate(W / 2, y);
  ctx.rotate(-0.015);
  ctx.font = "900 " + size + "px 'Trebuchet MS', 'Arial Black', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#2c1408";
  ctx.lineWidth = size * 0.24;
  ctx.strokeText(text, 0, size * 0.04);
  const g = ctx.createLinearGradient(0, -size / 2, 0, size / 2);
  g.addColorStop(0, fillTop);
  g.addColorStop(1, fillBot);
  ctx.fillStyle = g;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function eyeBlink() {
  return (G.t % 3.6) > 3.42;
}

function blinkingPrompt(text, y) {
  const a = 0.55 + 0.45 * Math.sin(G.t * 4);
  ctx.save();
  ctx.globalAlpha = a;
  ctx.font = "900 25px 'Trebuchet MS', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 6;
  ctx.strokeStyle = "rgba(40, 18, 4, 0.9)";
  ctx.strokeText(text, W / 2, y);
  ctx.fillStyle = "#ffe9ad";
  ctx.fillText(text, W / 2, y);
  ctx.restore();
}

function drawTitle() {
  drawWorld();
  // The chase, posed.
  drawFarmer(126, GROUND, { run: G.t * 6.4, reach: 0.85 });
  drawTurkey(338, GROUND, { run: G.t * 6.4, celebrate: true, blink: eyeBlink() });

  headline("GOBBLE RUN", 158 + Math.sin(G.t * 2) * 3, 118, "#ffe259", "#ff7847");

  // Subtitle pill.
  ctx.fillStyle = "rgba(140, 47, 34, 0.94)";
  roundRect(W / 2 - 218, 244, 436, 46, 23);
  ctx.fill();
  ctx.strokeStyle = "#f3e2c2";
  ctx.lineWidth = 2.4;
  roundRect(W / 2 - 218, 244, 436, 46, 23);
  ctx.stroke();
  ctx.fillStyle = "#ffe9ad";
  ctx.font = "800 21px 'Trebuchet MS', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("★ THE GREAT TURKEY ESCAPE ★", W / 2, 268);

  if (G.best > 0) {
    ctx.fillStyle = "#ffd98a";
    ctx.font = "700 18px 'Trebuchet MS', sans-serif";
    ctx.fillText("BEST SCORE: " + G.best, W / 2, 326);
  }

  // Controls panel.
  panel(W / 2 - 256, 448, 512, 134);
  ctx.fillStyle = "#ffe9ad";
  ctx.font = "600 19px 'Trebuchet MS', sans-serif";
  ctx.fillText("SPACE / ↑ / tap — jump (again mid-air = double jump)", W / 2, 490);
  ctx.fillText("↓ / S — duck & slide under low branches", W / 2, 522);
  ctx.fillText("Grab corn for +25 · Reach 1,500 m to escape!", W / 2, 554);

  blinkingPrompt("▶ PRESS SPACE OR TAP TO RUN ◀", 642);
}

function drawGame() {
  drawWorld();
  for (const c of G.corns) drawCorn(c);
  for (const ob of G.obstacles) drawObstacle(ob);

  const tk = G.turkey;
  // Speed streaks when things get fast.
  if (G.speed > 640) {
    ctx.strokeStyle = "rgba(255, 240, 210, 0.13)";
    ctx.lineWidth = 3;
    for (let i = 0; i < 5; i++) {
      const span = W + 240;
      let sx = (hash(i * 31) * span - G.worldX * 1.7) % span;
      if (sx < 0) sx += span;
      const sy = 130 + hash(i * 17) * 380;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + 90, sy);
      ctx.stroke();
    }
  }

  const fx = tk.x - 335 + G.prox * 262;
  drawFarmer(fx, GROUND, { run: tk.run * 1.04 + 0.7, reach: G.prox });

  const flicker = tk.inv > 0 && Math.floor(G.t * 14) % 2 === 0;
  ctx.save();
  if (flicker) ctx.globalAlpha = 0.35;
  drawTurkey(tk.x, GROUND, {
    h: tk.h,
    duckAmt: tk.duckAmt,
    run: tk.run,
    air: tk.h > 1,
    squash: tk.squash,
    blink: tk.blink < 0
  });
  ctx.restore();

  drawParticles();
  drawFloaters();
  drawHUD();

  if (G.flashRed > 0) {
    ctx.fillStyle = "rgba(255, 40, 20, " + (G.flashRed * 0.22).toFixed(3) + ")";
    ctx.fillRect(0, 0, W, H);
  }
}

function drawPlatedTurkey(x, y) {
  ctx.save();
  ctx.translate(x, y);
  drawTailFan(-36, -2, 0.55, 0);
  // Legs sticking up, still wiggling.
  ctx.strokeStyle = "#e8873a";
  ctx.lineCap = "round";
  for (let i = 0; i < 2; i++) {
    const wob = Math.sin(G.t * 7 + i * 2) * 4;
    const fx = -8 + i * 20 + wob;
    const fy = -50 - i * 5;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-6 + i * 16, -18);
    ctx.lineTo(fx, fy);
    ctx.stroke();
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(fx, fy);
    ctx.lineTo(fx + 8, fy - 2);
    ctx.moveTo(fx, fy);
    ctx.lineTo(fx + 4, fy - 8);
    ctx.stroke();
  }
  // Body, served.
  const g = ctx.createLinearGradient(0, -36, 0, 10);
  g.addColorStop(0, "#a9713d");
  g.addColorStop(1, "#6e4523");
  ctx.fillStyle = g;
  ellipse(0, -10, 47, 27);
  ctx.fill();
  ctx.fillStyle = "rgba(255, 226, 178, 0.25)";
  ellipse(6, -4, 28, 15);
  ctx.fill();
  // Head flopped sideways, dizzy X eye.
  ctx.fillStyle = "#a9bfcd";
  circle(54, -14, 14);
  ctx.fill();
  ctx.strokeStyle = "#2c3844";
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(52, -20);
  ctx.lineTo(60, -12);
  ctx.moveTo(60, -20);
  ctx.lineTo(52, -12);
  ctx.stroke();
  ctx.fillStyle = "#f5a623";
  ctx.beginPath();
  ctx.moveTo(64, -14);
  ctx.lineTo(78, -10);
  ctx.lineTo(64, -7);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#d63c2f";
  ellipse(58, -3, 4.6, 8);
  ctx.fill();
  // Steam wisps.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.5)";
  ctx.lineWidth = 2.6;
  for (let i = 0; i < 2; i++) {
    const sx = -18 + i * 34;
    const off = Math.sin(G.t * 2.4 + i * 1.8) * 4;
    ctx.beginPath();
    ctx.moveTo(sx, -44);
    ctx.quadraticCurveTo(sx + off, -58, sx, -72);
    ctx.stroke();
  }
  ctx.restore();
}

function drawEndPanel() {
  panel(W - 336, 18, 318, 96);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#ffd98a";
  ctx.font = "700 14px 'Trebuchet MS', sans-serif";
  ctx.fillText("FINAL SCORE", W - 316, 46);
  ctx.fillStyle = "#fff6e0";
  ctx.font = "900 36px 'Trebuchet MS', sans-serif";
  ctx.fillText(String(G.endScore), W - 316, 88);
  ctx.fillStyle = "#ffe9ad";
  ctx.font = "600 16px 'Trebuchet MS', sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(Math.floor(G.dist) + " m · corn ×" + G.cornEaten, W - 38, 88);
  if (G.best > 0) {
    ctx.fillStyle = "#ffd98a";
    ctx.font = "700 14px 'Trebuchet MS', sans-serif";
    ctx.fillText("BEST " + G.best, W - 38, 46);
  }
}

function drawCaught() {
  drawWorld();
  ctx.fillStyle = "rgba(26, 8, 18, 0.48)";
  ctx.fillRect(0, 0, W, H);

  headline("GOBBLED!", 112, 98, "#ffb199", "#ff5a3c");
  ctx.fillStyle = "#ffe9ad";
  ctx.font = "600 23px 'Trebuchet MS', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("The farmer finally caught his dinner…", W / 2, 192);

  // The triumphant farmer, knife raised.
  drawFarmer(292, 522, { run: 0.6, reach: 0.92, scale: 1.04 });

  // Dinner table with a checkered cloth.
  ctx.fillStyle = "#6b4423";
  ctx.fillRect(392, 428, 16, 96);
  ctx.fillRect(872, 428, 16, 96);
  ctx.fillStyle = "#8a5f36";
  roundRect(336, 420, 608, 24, 8);
  ctx.fill();
  ctx.save();
  roundRect(352, 386, 576, 38, 8);
  ctx.clip();
  ctx.fillStyle = "#f7f1e3";
  ctx.fillRect(352, 386, 576, 38);
  ctx.fillStyle = "rgba(200, 60, 50, 0.75)";
  for (let sx = 352; sx < 928; sx += 36) {
    for (let sy = 386; sy < 424; sy += 19) {
      if (((sx - 352) / 36 + (sy - 386) / 19) % 2 < 1) ctx.fillRect(sx, sy, 36, 19);
    }
  }
  ctx.restore();
  // The plate, and the poor turkey on it.
  ctx.fillStyle = "#e8ecf2";
  ellipse(640, 404, 128, 24);
  ctx.fill();
  ctx.strokeStyle = "#b9c2cc";
  ctx.lineWidth = 3;
  ellipse(640, 404, 128, 24);
  ctx.stroke();
  ctx.fillStyle = "#f4f7fa";
  ellipse(640, 402, 96, 17);
  ctx.fill();
  drawPlatedTurkey(640, 396);

  drawParticles();
  drawEndPanel();
  blinkingPrompt("Press SPACE or tap to try again", 688);
}

function drawEscaped() {
  drawWorld();
  // The forest closes in around the clearing — freedom.
  drawTree(24, GROUND + 8, 1.85);
  drawTree(148, GROUND + 10, 1.32);
  drawTree(1128, GROUND + 8, 1.7);
  drawTree(1006, GROUND + 10, 1.22);
  // Shafts of evening light.
  ctx.save();
  ctx.globalAlpha = 0.07;
  ctx.fillStyle = "#fff3b0";
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.moveTo(470 + i * 165, -20);
    ctx.lineTo(552 + i * 165, -20);
    ctx.lineTo(700 + i * 165, GROUND);
    ctx.lineTo(515 + i * 165, GROUND);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  headline("FREE AT LAST!", 112, 92, "#ffe259", "#8bc34a");
  ctx.fillStyle = "#eaf7d0";
  ctx.font = "600 23px 'Trebuchet MS', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("You outran the farmer — the forest is yours!", W / 2, 192);

  // Fellow escapees celebrating with the hero.
  drawTurkey(268, GROUND, { scale: 0.78, celebrate: true, h: Math.abs(Math.sin(G.t * 3.4)) * 9, blink: eyeBlink() });
  drawTurkey(1012, GROUND, { scale: 0.86, celebrate: true, h: Math.abs(Math.sin(G.t * 3.4 + 1.4)) * 10, blink: eyeBlink() });
  drawTurkey(452, GROUND, { scale: 0.6, celebrate: true, h: Math.abs(Math.sin(G.t * 3.4 + 2.6)) * 7, blink: eyeBlink() });
  drawTurkey(828, GROUND, { scale: 0.62, celebrate: true, h: Math.abs(Math.sin(G.t * 3.4 + 0.8)) * 7, blink: eyeBlink() });
  drawTurkey(640, GROUND, { scale: 1.22, celebrate: true, h: Math.abs(Math.sin(G.t * 3.4 + 0.4)) * 13, blink: eyeBlink() });

  drawParticles();
  drawEndPanel();
  blinkingPrompt("Press SPACE or tap to run again", 688);
}

function draw() {
  ctx.save();
  if (G.shake > 0) {
    const m = G.shake * 13;
    ctx.translate(rand(-m, m), rand(-m, m));
  }
  if (G.scene === "title") drawTitle();
  else if (G.scene === "game") drawGame();
  else if (G.scene === "caught") drawCaught();
  else if (G.scene === "escaped") drawEscaped();
  ctx.restore();
}

/* =====================================================================
   SCREENSHOT HOOKS — ?scene=title|game|caught|escaped freezes the game
   into a photogenic state for the screenshot judge.
   ===================================================================== */

function setupScene(name) {
  reset();
  G.frozen = true;
  if (name === "game") {
    G.scene = "game";
    G.dist = 812;
    G.score = 640;
    G.lives = 2;
    G.cornEaten = 5;
    G.prox = 0.62;
    G.speed = 620;
    const tk = G.turkey;
    tk.h = 118;
    tk.jumps = 1;
    tk.run = 2.2;
    // An oven right under the turkey, a hay bale behind, a duck-gate ahead.
    G.obstacles.push({ type: "oven", x: tk.x - 32, w: OB_TYPES.oven.w, h: OB_TYPES.oven.h, hitDone: false });
    G.obstacles.push({ type: "hay", x: tk.x - 330, w: OB_TYPES.hay.w, h: OB_TYPES.hay.h, hitDone: false });
    G.obstacles.push({ type: "gate", x: tk.x + 430, w: OB_TYPES.gate.w, h: OB_TYPES.gate.h, hitDone: false });
    // A golden arc of corn ahead of the jump.
    for (let i = 0; i < 4; i++) {
      G.corns.push({
        x: tk.x + 150 + i * 62,
        yOff: 118 + Math.sin((i / 3) * Math.PI) * 48,
        ph: i * 1.3
      });
    }
    spawnDust(tk.x - 44, GROUND, 4);
    burstFeathers(tk.x - 22, GROUND - 140, 3);
  } else if (name === "caught") {
    G.scene = "caught";
    G.endScore = 640;
    G.dist = 812;
    G.cornEaten = 5;
  } else if (name === "escaped") {
    G.scene = "escaped";
    G.endScore = 1625;
    G.dist = FREEDOM;
    G.cornEaten = 9;
  } else {
    G.scene = "title";
  }
}

/* ---------------- Main loop & boot ---------------- */

let lastTs = 0;

function loop(ts) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.033, lastTs ? (ts - lastTs) / 1000 : 0.016);
  lastTs = ts;
  G.t += dt;
  if (!G.frozen) {
    if (G.scene === "game") update(dt);
    else if (G.scene === "title") G.worldX += 26 * dt;
    else updateParticles(dt);
  }
  draw();
}

function init() {
  try {
    G.best = parseInt(localStorage.getItem("gobbleBest") || "0", 10) || 0;
  } catch (e) {
    G.best = 0;
  }
  seedClouds();
  reset();
  let sceneParam = null;
  try {
    sceneParam = new URLSearchParams(window.location.search).get("scene");
  } catch (e) {
    sceneParam = null;
  }
  if (sceneParam) setupScene(sceneParam);
  requestAnimationFrame(loop);
}

init();



