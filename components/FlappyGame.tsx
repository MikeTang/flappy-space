"use client";

import { useEffect, useRef, useCallback } from "react";
import { loadData, saveData } from "@/lib/storage";

// ─── Physics constants ───────────────────────────────────────────────────────
const GRAVITY = 0.45;         // pixels/frame² applied each tick
const THRUST = -9.5;          // upward velocity on tap
const MAX_FALL = 14;          // terminal velocity (down)
const SHIP_SCALE = 2.5;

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

function drawObstaclePair(
  ctx: CanvasRenderingContext2D,
  x: number,
  gapTop: number,
  gapBottom: number,
  seed: number
) {
  const w = 70;
  const cx = x + w / 2;

  const topRocks = [
    { ox: 0, oy: gapTop - 30, r: 34 },
    { ox: 10, oy: gapTop - 60, r: 26 },
    { ox: -10, oy: gapTop - 50, r: 22 },
  ];
  topRocks.forEach((a) => drawAsteroid(ctx, cx + a.ox, a.oy, a.r, seed));

  const botRocks = [
    { ox: 0, oy: gapBottom + 30, r: 34 },
    { ox: 10, oy: gapBottom + 60, r: 26 },
    { ox: -10, oy: gapBottom + 50, r: 22 },
  ];
  botRocks.forEach((a) => drawAsteroid(ctx, cx + a.ox, a.oy, a.r, seed + 99));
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

// ─── Ship collision radius (approximate, in canvas px) ───────────────────────
const SHIP_HIT_W = 12 * SHIP_SCALE * 0.75;
const SHIP_HIT_H = 6 * SHIP_SCALE * 0.75;

// Simplified AABB vs asteroid circle (with generous margin)
function collidesWithAsteroid(
  ship: Ship,
  ax: number,
  ay: number,
  ar: number
): boolean {
  const dx = Math.abs(ship.x - ax);
  const dy = Math.abs(ship.y - ay);
  return dx < SHIP_HIT_W + ar * 0.7 && dy < SHIP_HIT_H + ar * 0.7;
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

  // Obstacles: { x, gapTop, gapBottom, scored, seed }
  interface Obstacle {
    x: number;
    gapTop: number;
    gapBottom: number;
    scored: boolean;
    seed: number;
  }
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
      // Initialise ship position to centre-left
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
    // Clicks on the "tap to restart" text will reset via the restart handler.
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

    // Resize canvas to viewport
    function resize() {
      if (!canvas) return;
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    }
    resize();
    window.addEventListener("resize", resize);

    // Obstacle generation params (updated each tick for speed)
    const BASE_SPEED = 3.5;
    const BASE_SPACING = 340; // pixels between obstacle x positions
    const MIN_GAP = 130;      // minimum gap height in pixels

    function spawnObstacle() {
      if (!canvas) return;
      const H = canvas.height;
      const gapH = Math.max(
        MIN_GAP,
        H * 0.28 - scoreRef.current * 1.2
      );
      const margin = H * 0.12;
      const gapTop = margin + Math.random() * (H - gapH - margin * 2);
      const gapBottom = gapTop + gapH;
      obstaclesRef.current.push({
        x: canvas.width + 40,
        gapTop,
        gapBottom,
        scored: false,
        seed: Math.random() * 100,
      });
    }

    function obstacleSpeed(): number {
      const s = scoreRef.current;
      if (s >= 20) return BASE_SPEED + 3.5;
      if (s >= 12) return BASE_SPEED + 2.5;
      if (s >= 6) return BASE_SPEED + 1.5;
      if (s >= 2) return BASE_SPEED + 0.7;
      return BASE_SPEED;
    }

    function obstacleSpacing(): number {
      const s = scoreRef.current;
      if (s >= 20) return BASE_SPACING - 80;
      if (s >= 12) return BASE_SPACING - 50;
      if (s >= 6) return BASE_SPACING - 25;
      return BASE_SPACING;
    }

    let lastObstacleX = Infinity; // track rightmost obstacle for spacing

    function tick() {
      const W = canvas!.width;
      const H = canvas!.height;
      const t = tickRef.current;
      const state = stateRef.current;

      // ── Background & stars ─────────────────────────────────────────────
      drawBackground(ctx!, W, H);
      drawStars(ctx!, W, H, t);

      if (state === "idle") {
        // Demo: gently bobbing ship + static obstacles preview
        const sx = W * 0.22;
        const sy = H * 0.5 + Math.sin(t * 0.002) * 18;
        const angle = Math.sin(t * 0.002) * 0.18;
        drawShip(ctx!, sx, sy, angle);

        const demoObs = [
          { x: 0.65, gapFrac: 0.35, gapSize: 0.22 },
          { x: 0.9, gapFrac: 0.55, gapSize: 0.22 },
        ];
        demoObs.forEach((o, i) => {
          const gapTop = H * o.gapFrac;
          const gapBottom = gapTop + H * o.gapSize;
          drawObstaclePair(ctx!, W * o.x - 35, gapTop, gapBottom, i * 50);
        });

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

        // ── Obstacles ────────────────────────────────────────────────────
        const speed = obstacleSpeed();
        const spacing = obstacleSpacing();

        // Find rightmost obstacle x for spacing check
        const obs = obstaclesRef.current;
        lastObstacleX =
          obs.length > 0 ? Math.max(...obs.map((o) => o.x)) : -Infinity;

        if (lastObstacleX < W - spacing) {
          spawnObstacle();
        }

        // Move + score + collect
        for (const o of obs) {
          o.x -= speed;
          if (!o.scored && o.x + 35 < ship.x) {
            o.scored = true;
            scoreRef.current++;
            if (scoreRef.current > hiScoreRef.current) {
              hiScoreRef.current = scoreRef.current;
              saveData("flappy-hi-score", hiScoreRef.current).catch(() => {});
            }
          }
        }
        // Remove off-screen
        obstaclesRef.current = obs.filter((o) => o.x > -200);

        // ── Collision detection ──────────────────────────────────────────
        const cx = ship.x + 35; // obstacle centre x
        let hit = false;

        // Floor / ceiling
        if (ship.y + SHIP_HIT_H > H || ship.y - SHIP_HIT_H < 0) hit = true;

        if (!hit) {
          for (const o of obstaclesRef.current) {
            const ocx = o.x + 35;
            if (Math.abs(ship.x - ocx) > SHIP_HIT_W + 40) continue; // broad phase

            const topRocks = [
              { ox: 0, oy: o.gapTop - 30, r: 34 },
              { ox: 10, oy: o.gapTop - 60, r: 26 },
              { ox: -10, oy: o.gapTop - 50, r: 22 },
            ];
            const botRocks = [
              { ox: 0, oy: o.gapBottom + 30, r: 34 },
              { ox: 10, oy: o.gapBottom + 60, r: 26 },
              { ox: -10, oy: o.gapBottom + 50, r: 22 },
            ];
            for (const a of [...topRocks, ...botRocks]) {
              if (collidesWithAsteroid(ship, ocx + a.ox, a.oy, a.r)) {
                hit = true;
                break;
              }
            }
            if (hit) break;
          }
        }

        if (hit) {
          stateRef.current = "dead";
        }
      }

      // ── Draw obstacles ───────────────────────────────────────────────────
      for (const o of obstaclesRef.current) {
        drawObstaclePair(ctx!, o.x, o.gapTop, o.gapBottom, o.seed);
      }

      // ── Draw ship ────────────────────────────────────────────────────────
      const shipAngle = state === "dead"
        ? Math.PI / 3  // nose-down crash pose
        : Math.min(Math.max(ship.vy * 0.065, -0.4), 0.55);
      drawShip(ctx!, ship.x, ship.y, shipAngle);

      // ── Score HUD ────────────────────────────────────────────────────────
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
      if (stateRef.current === "dead") restart();
      else thrust();
    },
    [thrust, restart]
  );

  return (
    <div style={{ position: "relative", width: "100vw", height: "100vh", overflow: "hidden", background: "#000" }}>
      <canvas
        ref={canvasRef}
        style={{ display: "block", width: "100vw", height: "100vh" }}
        onClick={handleCanvasInteract}
        onTouchStart={handleCanvasInteract}
      />

      {/* UI overlay — start screen */}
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
        {/* Start screen */}
        <StartScreen hiScore={hiScoreRef} stateRef={stateRef} onStart={thrust} />
        {/* Dead screen */}
        <DeadScreen stateRef={stateRef} scoreRef={scoreRef} hiScoreRef={hiScoreRef} onRestart={restart} />
      </div>
    </div>
  );
}

// ─── Start Screen overlay ─────────────────────────────────────────────────────
// Uses refs so it re-renders via a polling trick keyed to stateRef
import { useState } from "react";

function StartScreen({
  hiScore,
  stateRef,
  onStart,
}: {
  hiScore: React.MutableRefObject<number>;
  stateRef: React.MutableRefObject<GameState>;
  onStart: () => void;
}) {
  const [, forceRender] = useState(0);

  // Poll state every 100 ms to reflect transitions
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
