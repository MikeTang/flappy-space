"use client";

import { useEffect, useRef, useCallback } from "react";
import { loadData, saveData } from "@/lib/storage";

// ─── Physics constants ───────────────────────────────────────────────────────
const GRAVITY = 0.45;         // pixels/frame² applied each tick
const THRUST = -9.5;          // upward velocity on tap
const MAX_FALL = 14;          // terminal velocity (down)
const SHIP_SCALE = 2.5;

// ─── Obstacle geometry ───────────────────────────────────────────────────────
// Width of each obstacle column in canvas pixels
const OBSTACLE_W = 70;
// How many pixels of "jagged edge" protrude into the gap (purely visual)
const GAP_FRINGE = 18;

// ─── Starfield (created once, fractional coords) ─────────────────────────────
const STAR_COUNT = 180;
const stars = Array.from({ length: STAR_COUNT }, () => ({
  x: Math.random(),
  y: Math.random(),
  r: Math.random() * 1.8 + 0.3,
  brightness: Math.random() * 0.7 + 0.3,
  twinkle: Math.random() * Math.PI * 2,
}));

// ─── Types ───────────────────────────────────────────────────────────────────
type GameState = "idle" | "playing" | "dead";

interface Ship {
  x: number;
  y: number;
  vy: number; // vertical velocity (positive = down)
}

interface Obstacle {
  x: number;      // left edge of the column (canvas px)
  gapTop: number; // y where the gap starts
  gapBottom: number; // y where the gap ends
  scored: boolean;
  seed: number;
}

// ─── Draw helpers (pure canvas) ──────────────────────────────────────────────
function drawBackground(ctx: CanvasRenderingContext2D, W: number, H: number) {
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, "#020617");
  grad.addColorStop(1, "#0f172a");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);
}

function drawStars(ctx: CanvasRenderingContext2D, W: number, H: number, t: number) {
  stars.forEach((s) => {
    const alpha = s.brightness * (0.7 + 0.3 * Math.sin(s.twinkle + t * 0.001));
    ctx.beginPath();
    ctx.arc(s.x * W, s.y * H, s.r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,255,255,${alpha})`;
    ctx.fill();
  });
}

function drawShip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(SHIP_SCALE, SHIP_SCALE);

  // Body
  ctx.fillStyle = "#60a5fa";
  ctx.fillRect(-6, -3, 12, 6);

  // Cockpit
  ctx.fillStyle = "#bfdbfe";
  ctx.fillRect(-2, -4, 5, 3);

  // Engine glow
  ctx.fillStyle = "#f97316";
  ctx.fillRect(-8, -2, 3, 4);

  // Wings
  ctx.fillStyle = "#3b82f6";
  ctx.fillRect(-2, -6, 4, 3);
  ctx.fillRect(-2, 3, 4, 3);

  // Exhaust flame
  ctx.fillStyle = "#fde047";
  ctx.fillRect(-11, -1, 4, 2);

  ctx.restore();
}

function drawAsteroid(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  seed: number
) {
  ctx.save();
  ctx.translate(x, y);
  const pts = 8;
  ctx.beginPath();
  for (let i = 0; i < pts; i++) {
    const angle = (i / pts) * Math.PI * 2;
    const jitter = r * (0.75 + 0.25 * Math.sin(i * 3.7 + seed));
    const px = Math.cos(angle) * jitter;
    const py = Math.sin(angle) * jitter;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = "#57534e";
  ctx.fill();
  ctx.strokeStyle = "#a8a29e";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // crater
  ctx.beginPath();
  ctx.arc(r * 0.2, -r * 0.1, r * 0.2, 0, Math.PI * 2);
  ctx.fillStyle = "#44403c";
  ctx.fill();

  ctx.restore();
}

/**
 * Draw a solid asteroid-field wall pair.
 *
 * Top wall:    from y=0 down to gapTop   (fills the entire upper section)
 * Bottom wall: from gapBottom up to y=H  (fills the entire lower section)
 *
 * The walls are filled with a dark stone gradient + a scattering of asteroid
 * shapes on top for a rocky look.  A jagged fringe drawn at the gap edge
 * gives the classic Flappy Bird "pipe tip" feel in asteroid style.
 *
 * Collision rect is exactly [x, 0, OBSTACLE_W, gapTop] and
 * [x, gapBottom, OBSTACLE_W, H-gapBottom] — no approximation needed.
 */
function drawObstaclePair(
  ctx: CanvasRenderingContext2D,
  x: number,
  gapTop: number,
  gapBottom: number,
  H: number,
  seed: number
) {
  const w = OBSTACLE_W;

  // ── Solid wall fill (top) ──────────────────────────────────────────────
  ctx.save();
  // Clip to top wall rectangle so asteroids don't bleed into the gap
  ctx.beginPath();
  ctx.rect(x, 0, w, gapTop);
  ctx.clip();

  // Base rocky gradient
  const topGrad = ctx.createLinearGradient(x, 0, x + w, 0);
  topGrad.addColorStop(0, "#44403c");
  topGrad.addColorStop(0.5, "#57534e");
  topGrad.addColorStop(1, "#3c3836");
  ctx.fillStyle = topGrad;
  ctx.fillRect(x, 0, w, gapTop);

  // Scatter asteroid rocks within the wall
  const rng = seededRng(seed);
  const topRockCount = Math.ceil(gapTop / 36) + 2;
  for (let i = 0; i < topRockCount; i++) {
    const rx = x + rng() * w;
    const ry = rng() * gapTop;
    const rr = 12 + rng() * 22;
    drawAsteroid(ctx, rx, ry, rr, seed + i * 7);
  }

  ctx.restore();

  // ── Solid wall fill (bottom) ───────────────────────────────────────────
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, gapBottom, w, H - gapBottom);
  ctx.clip();

  const botGrad = ctx.createLinearGradient(x, 0, x + w, 0);
  botGrad.addColorStop(0, "#44403c");
  botGrad.addColorStop(0.5, "#57534e");
  botGrad.addColorStop(1, "#3c3836");
  ctx.fillStyle = botGrad;
  ctx.fillRect(x, gapBottom, w, H - gapBottom);

  const botRockCount = Math.ceil((H - gapBottom) / 36) + 2;
  for (let i = 0; i < botRockCount; i++) {
    const rx = x + rng() * w;
    const ry = gapBottom + rng() * (H - gapBottom);
    const rr = 12 + rng() * 22;
    drawAsteroid(ctx, rx, ry, rr, seed + 99 + i * 7);
  }

  ctx.restore();

  // ── Edge highlights (top/bottom wall borders) ─────────────────────────
  ctx.strokeStyle = "#a8a29e";
  ctx.lineWidth = 2;
  // Top wall: right edge + bottom edge (gap-side)
  ctx.beginPath();
  ctx.moveTo(x + w, 0);
  ctx.lineTo(x + w, gapTop);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x, gapTop);
  ctx.lineTo(x + w, gapTop);
  ctx.stroke();
  // Bottom wall: right edge + top edge (gap-side)
  ctx.beginPath();
  ctx.moveTo(x + w, gapBottom);
  ctx.lineTo(x + w, H);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x, gapBottom);
  ctx.lineTo(x + w, gapBottom);
  ctx.stroke();

  // ── Jagged fringe rocks at gap edges (aesthetic detail) ──────────────
  const cx = x + w / 2;
  const fringeRng = seededRng(seed * 1.3 + 1);
  // Top fringe: 3-4 rocks overhanging into the gap
  const topFringeRocks = [
    { ox: 0,   oy: gapTop - 10, r: 20 },
    { ox: -16, oy: gapTop - 6,  r: 14 },
    { ox: 18,  oy: gapTop - 5,  r: 16 },
    { ox: 6,   oy: gapTop + 4,  r: 12 },
  ];
  topFringeRocks.forEach((a, i) => {
    drawAsteroid(ctx, cx + a.ox, a.oy, a.r, seed + i * 13 + fringeRng() * 5);
  });

  // Bottom fringe
  const botFringeRocks = [
    { ox: 0,   oy: gapBottom + 10, r: 20 },
    { ox: -16, oy: gapBottom + 6,  r: 14 },
    { ox: 18,  oy: gapBottom + 5,  r: 16 },
    { ox: 6,   oy: gapBottom - 4,  r: 12 },
  ];
  botFringeRocks.forEach((a, i) => {
    drawAsteroid(ctx, cx + a.ox, a.oy, a.r, seed + 99 + i * 13 + fringeRng() * 5);
  });
}

/** Tiny deterministic pseudo-random number generator (Mulberry32). */
function seededRng(seed: number): () => number {
  let s = seed * 2654435761;
  return () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawScore(
  ctx: CanvasRenderingContext2D,
  W: number,
  score: number,
  hi: number
) {
  ctx.font = 'bold 36px "Courier New"';
  ctx.fillStyle = "white";
  ctx.textAlign = "center";
  ctx.shadowColor = "#facc15";
  ctx.shadowBlur = 12;
  ctx.fillText(String(score), W / 2, 60);
  ctx.shadowBlur = 0;

  ctx.font = '14px "Courier New"';
  ctx.fillStyle = "#facc15";
  ctx.fillText(`HI ${hi}`, W / 2, 82);
}

// ─── Ship hitbox (half-extents in canvas px) ─────────────────────────────────
// Slightly smaller than the sprite to be forgiving at the edges.
const SHIP_HIT_W = 12 * SHIP_SCALE * 0.65; // half-width
const SHIP_HIT_H = 6  * SHIP_SCALE * 0.65; // half-height

/**
 * Returns true when the ship AABB overlaps with an obstacle column.
 *
 * The obstacle is a solid wall:
 *   - top wall:    x .. x+OBSTACLE_W,  0 .. gapTop
 *   - bottom wall: x .. x+OBSTACLE_W,  gapBottom .. H
 *
 * We add GAP_FRINGE pixels of extra collision depth at the gap edges so the
 * visual fringe rocks are lethal (they extend slightly into the gap).
 */
function collidesWithObstacle(ship: Ship, obs: Obstacle): boolean {
  const shipLeft  = ship.x - SHIP_HIT_W;
  const shipRight = ship.x + SHIP_HIT_W;
  const shipTop   = ship.y - SHIP_HIT_H;
  const shipBottom = ship.y + SHIP_HIT_H;

  const obsLeft  = obs.x;
  const obsRight = obs.x + OBSTACLE_W;

  // Broad-phase: x overlap required
  if (shipRight < obsLeft || shipLeft > obsRight) return false;

  // Top wall collision (wall occupies y: 0 → gapTop + fringe)
  if (shipTop < obs.gapTop + GAP_FRINGE) return true;

  // Bottom wall collision (wall occupies y: gapBottom - fringe → H)
  if (shipBottom > obs.gapBottom - GAP_FRINGE) return true;

  return false;
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function FlappyGame() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Use refs for mutable game state so we don't re-render on every tick
  const stateRef = useRef<GameState>("idle");
  const shipRef = useRef<Ship>({ x: 0, y: 0, vy: 0 });
  const tickRef = useRef(0);
  const scoreRef = useRef(0);
  const hiScoreRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  const obstaclesRef = useRef<Obstacle[]>([]);

  // ── Load high score on mount ─────────────────────────────────────────────
  useEffect(() => {
    loadData<number>("flappy-hi-score").then((v) => {
      if (v != null && typeof v === "number") hiScoreRef.current = v;
    });
  }, []);

  // ── Thrust handler (shared for key, click, touch) ────────────────────────
  const thrust = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    if (stateRef.current === "idle") {
      shipRef.current = {
        x: canvas.width * 0.22,
        y: canvas.height * 0.5,
        vy: THRUST,
      };
      obstaclesRef.current = [];
      scoreRef.current = 0;
      tickRef.current = 0;
      stateRef.current = "playing";
    } else if (stateRef.current === "playing") {
      shipRef.current.vy = THRUST;
    }
    // Dead state: ignore thrust — player must see the score first.
  }, []);

  // ── Restart (called from UI overlay after death) ─────────────────────────
  const restart = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    shipRef.current = {
      x: canvas.width * 0.22,
      y: canvas.height * 0.5,
      vy: THRUST,
    };
    obstaclesRef.current = [];
    scoreRef.current = 0;
    tickRef.current = 0;
    stateRef.current = "playing";
  }, []);

  // ── Main game loop ───────────────────────────────────────────────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    function resize() {
      if (!canvas) return;
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    }
    resize();
    window.addEventListener("resize", resize);

    // ── Difficulty scaling ─────────────────────────────────────────────────
    // Four tiers so the player feels a clear ramp-up:
    //   Tier 0 (score 0-1):  slow, wide gap
    //   Tier 1 (score 2-5):  a little faster, slightly narrower
    //   Tier 2 (score 6-11): faster, noticeably tighter
    //   Tier 3 (score 12-19): quite fast, tight
    //   Tier 4 (score 20+):  maximum speed, minimum gap
    const BASE_SPEED   = 3.5;  // px/frame
    const BASE_SPACING = 340;  // px between obstacle left edges
    const MIN_GAP      = 130;  // absolute floor on gap height (px)

    function obstacleSpeed(): number {
      const s = scoreRef.current;
      if (s >= 20) return BASE_SPEED + 3.5;
      if (s >= 12) return BASE_SPEED + 2.5;
      if (s >= 6)  return BASE_SPEED + 1.5;
      if (s >= 2)  return BASE_SPEED + 0.7;
      return BASE_SPEED;
    }

    function obstacleSpacing(): number {
      const s = scoreRef.current;
      if (s >= 20) return BASE_SPACING - 80;
      if (s >= 12) return BASE_SPACING - 50;
      if (s >= 6)  return BASE_SPACING - 25;
      return BASE_SPACING;
    }

    function spawnObstacle() {
      if (!canvas) return;
      const H = canvas.height;
      // Gap shrinks as score climbs (clamped to MIN_GAP)
      const gapH = Math.max(MIN_GAP, H * 0.28 - scoreRef.current * 1.2);
      const margin = H * 0.12;
      const gapTop = margin + Math.random() * (H - gapH - margin * 2);
      const gapBottom = gapTop + gapH;
      obstaclesRef.current.push({
        x: canvas.width + 40,
        gapTop,
        gapBottom,
        scored: false,
        seed: Math.random() * 1000,
      });
    }

    let lastObstacleX = Infinity;

    function tick() {
      const W = canvas!.width;
      const H = canvas!.height;
      const t = tickRef.current;
      const state = stateRef.current;

      // ── Background & stars ─────────────────────────────────────────────
      drawBackground(ctx!, W, H);
      drawStars(ctx!, W, H, t);

      if (state === "idle") {
        // Idle demo: bobbing ship + static obstacle preview
        const sx = W * 0.22;
        const sy = H * 0.5 + Math.sin(t * 0.002) * 18;
        const angle = Math.sin(t * 0.002) * 0.18;
        drawShip(ctx!, sx, sy, angle);

        const demoObs: Obstacle[] = [
          { x: W * 0.65 - OBSTACLE_W / 2, gapTop: H * 0.35, gapBottom: H * 0.35 + H * 0.22, scored: false, seed: 42 },
          { x: W * 0.90 - OBSTACLE_W / 2, gapTop: H * 0.55, gapBottom: H * 0.55 + H * 0.22, scored: false, seed: 137 },
        ];
        demoObs.forEach((o) => drawObstaclePair(ctx!, o.x, o.gapTop, o.gapBottom, H, o.seed));

        drawScore(ctx!, W, 0, hiScoreRef.current);
        tickRef.current++;
        rafRef.current = requestAnimationFrame(tick);
        return;
      }

      const ship = shipRef.current;

      if (state === "playing") {
        // ── Physics ──────────────────────────────────────────────────────
        ship.vy = Math.min(ship.vy + GRAVITY, MAX_FALL);
        ship.y += ship.vy;

        // ── Obstacles: spawn, move, score ─────────────────────────────
        const speed   = obstacleSpeed();
        const spacing = obstacleSpacing();
        const obs     = obstaclesRef.current;

        lastObstacleX = obs.length > 0 ? Math.max(...obs.map((o) => o.x)) : -Infinity;
        if (lastObstacleX < W - spacing) {
          spawnObstacle();
        }

        for (const o of obs) {
          o.x -= speed;
          // Score a point once the ship's nose clears the right edge of the column
          if (!o.scored && o.x + OBSTACLE_W < ship.x) {
            o.scored = true;
            scoreRef.current++;
            if (scoreRef.current > hiScoreRef.current) {
              hiScoreRef.current = scoreRef.current;
              saveData("flappy-hi-score", hiScoreRef.current).catch(() => {});
            }
          }
        }

        // Cull off-screen obstacles
        obstaclesRef.current = obs.filter((o) => o.x > -OBSTACLE_W - 20);

        // ── Collision detection ───────────────────────────────────────
        let hit = false;

        // 1. Floor & ceiling (ship centre exits the viewport)
        if (ship.y + SHIP_HIT_H > H || ship.y - SHIP_HIT_H < 0) {
          hit = true;
        }

        // 2. Obstacle walls — simple AABB against the solid columns
        if (!hit) {
          for (const o of obstaclesRef.current) {
            if (collidesWithObstacle(ship, o)) {
              hit = true;
              break;
            }
          }
        }

        if (hit) {
          stateRef.current = "dead";
        }
      }

      // ── Draw obstacles (always, so they show during dead frame too) ───
      for (const o of obstaclesRef.current) {
        drawObstaclePair(ctx!, o.x, o.gapTop, o.gapBottom, H, o.seed);
      }

      // ── Draw ship ────────────────────────────────────────────────────
      const shipAngle =
        state === "dead"
          ? Math.PI / 3 // nose-down crash pose
          : Math.min(Math.max(ship.vy * 0.065, -0.4), 0.55);
      drawShip(ctx!, ship.x, ship.y, shipAngle);

      // ── Score HUD ────────────────────────────────────────────────────
      drawScore(ctx!, W, scoreRef.current, hiScoreRef.current);

      tickRef.current++;
      rafRef.current = requestAnimationFrame(tick);
    }

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      window.removeEventListener("resize", resize);
    };
  }, []);

  // ── Wire up input events ─────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        if (stateRef.current === "dead") restart();
        else thrust();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [thrust, restart]);

  // ─── Canvas click / touch ─────────────────────────────────────────────────
  const handleCanvasInteract = useCallback(
    (e: React.MouseEvent | React.TouchEvent) => {
      e.preventDefault();
      if (stateRef.current === "dead") return; // let overlay handle it
      thrust();
    },
    [thrust]
  );

  return (
    <div style={{ position: "relative", width: "100vw", height: "100vh", overflow: "hidden", background: "#000" }}>
      <canvas
        ref={canvasRef}
        style={{ display: "block", width: "100%", height: "100%" }}
        onClick={handleCanvasInteract}
        onTouchStart={handleCanvasInteract}
      />

      {/* UI overlay — rendered on top of canvas */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          pointerEvents: "none",
        }}
      >
        <StartScreen
          stateRef={stateRef}
          hiScore={hiScoreRef}
          onStart={thrust}
        />
        <DeadScreen
          stateRef={stateRef}
          scoreRef={scoreRef}
          hiScoreRef={hiScoreRef}
          onRestart={restart}
        />
      </div>
    </div>
  );
}

// ─── Start Screen overlay ─────────────────────────────────────────────────────
import { useState } from "react";

function StartScreen({
  stateRef,
  hiScore,
  onStart,
}: {
  stateRef: React.MutableRefObject<GameState>;
  hiScore: React.MutableRefObject<number>;
  onStart: () => void;
}) {
  const [, forceRender] = useState(0);

  useEffect(() => {
    const id = setInterval(() => forceRender((n) => n + 1), 100);
    return () => clearInterval(id);
  }, []);

  if (stateRef.current !== "idle") return null;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 16,
        pointerEvents: "auto",
      }}
    >
      <div
        className="pixel-font"
        style={{
          fontFamily: "'Courier New', monospace",
          letterSpacing: "0.1em",
          textTransform: "uppercase",
          color: "#fde047",
          fontSize: "clamp(2rem, 6vw, 3rem)",
          fontWeight: "bold",
          textShadow: "0 0 20px #facc15, 0 2px 0 #92400e",
        }}
      >
        🚀 FLAPPY SPACE
      </div>

      <div
        style={{
          fontFamily: "'Courier New', monospace",
          letterSpacing: "0.1em",
          textTransform: "uppercase",
          color: "#93c5fd",
          fontSize: "1.125rem",
          marginTop: 8,
          textShadow: "0 0 10px #93c5fd",
        }}
      >
        Navigate the asteroid field
      </div>

      <button
        onClick={(e) => { e.stopPropagation(); onStart(); }}
        style={{
          marginTop: 24,
          padding: "12px 32px",
          borderRadius: 9999,
          fontFamily: "'Courier New', monospace",
          letterSpacing: "0.1em",
          textTransform: "uppercase",
          color: "#000",
          fontWeight: "bold",
          fontSize: "1.25rem",
          cursor: "pointer",
          background: "linear-gradient(135deg, #facc15, #f97316)",
          boxShadow: "0 0 24px #facc1580",
          border: "none",
        }}
      >
        TAP / CLICK / SPACE TO START
      </button>

      <div
        style={{
          fontFamily: "'Courier New', monospace",
          letterSpacing: "0.1em",
          textTransform: "uppercase",
          color: "#9ca3af",
          fontSize: "0.875rem",
          marginTop: 16,
        }}
      >
        🏆 HIGH SCORE:{" "}
        <span style={{ color: "#facc15" }}>{hiScore.current}</span>
      </div>
    </div>
  );
}

// ─── Dead Screen overlay ──────────────────────────────────────────────────────
function DeadScreen({
  stateRef,
  scoreRef,
  hiScoreRef,
  onRestart,
}: {
  stateRef: React.MutableRefObject<GameState>;
  scoreRef: React.MutableRefObject<number>;
  hiScoreRef: React.MutableRefObject<number>;
  onRestart: () => void;
}) {
  const [, forceRender] = useState(0);

  useEffect(() => {
    const id = setInterval(() => forceRender((n) => n + 1), 100);
    return () => clearInterval(id);
  }, []);

  if (stateRef.current !== "dead") return null;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 16,
        pointerEvents: "auto",
      }}
    >
      <div
        style={{
          fontFamily: "'Courier New', monospace",
          letterSpacing: "0.1em",
          textTransform: "uppercase",
          color: "#f87171",
          fontSize: "clamp(1.75rem, 5vw, 2.5rem)",
          fontWeight: "bold",
          textShadow: "0 0 20px #ef4444",
        }}
      >
        💥 GAME OVER
      </div>

      <div
        style={{
          fontFamily: "'Courier New', monospace",
          letterSpacing: "0.1em",
          color: "white",
          fontSize: "1.25rem",
          textAlign: "center",
        }}
      >
        SCORE:{" "}
        <span style={{ color: "#facc15", fontWeight: "bold" }}>
          {scoreRef.current}
        </span>
      </div>

      {scoreRef.current >= hiScoreRef.current && scoreRef.current > 0 && (
        <div
          style={{
            fontFamily: "'Courier New', monospace",
            letterSpacing: "0.1em",
            textTransform: "uppercase",
            color: "#34d399",
            fontSize: "0.95rem",
            textShadow: "0 0 10px #34d399",
          }}
        >
          ✨ NEW HIGH SCORE!
        </div>
      )}

      <button
        onClick={(e) => { e.stopPropagation(); onRestart(); }}
        style={{
          marginTop: 8,
          padding: "12px 32px",
          borderRadius: 9999,
          fontFamily: "'Courier New', monospace",
          letterSpacing: "0.1em",
          textTransform: "uppercase",
          color: "#000",
          fontWeight: "bold",
          fontSize: "1.125rem",
          cursor: "pointer",
          background: "linear-gradient(135deg, #facc15, #f97316)",
          boxShadow: "0 0 24px #facc1580",
          border: "none",
        }}
      >
        TAP / CLICK / SPACE TO RETRY
      </button>

      <div
        style={{
          fontFamily: "'Courier New', monospace",
          letterSpacing: "0.1em",
          textTransform: "uppercase",
          color: "#9ca3af",
          fontSize: "0.875rem",
        }}
      >
        🏆 BEST: <span style={{ color: "#facc15" }}>{hiScoreRef.current}</span>
      </div>
    </div>
  );
}
