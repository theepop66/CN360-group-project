import { createVrInspectionPanel } from "./inspection-result-vr.js";
import { describeXrStartError } from "./xr-modes.js";
// VR cinema mode: an immersive-vr session showing the annotated camera
// feed on a floating screen, built with A-Frame (loaded lazily from a CDN
// on first use) instead of hand-rolled WebGL. A-Frame owns the WebXR
// session lifecycle here (scene.enterVR()/exitVR()); this module just
// wires the scene to whatever canvas the caller keeps updated with the
// composited video + detection-box frame (see app.js's compositeVrFrame).
//
// Look: light-blue "glass card" HUD (same palette as the AR overlay) —
// gradient sky, a white card holding the title, status pills, the camera
// screen, the detection summary bar and a controller-shortcut legend.
export const AFRAME_SRC = "https://cdn.jsdelivr.net/npm/aframe@1.5.0/dist/aframe-master.min.js";

const THEME = Object.freeze({
  ink: "#14284b",
  inkSoft: "#3d5a85",
  blue: "#2f5597",
  navy: "#1c3a6b",
  white: "#ffffff",
  line: "rgba(86, 128, 190, 0.38)",
  states: { ok: "#1fa65a", error: "#d1344a", busy: "#f0a81c", idle: "#8aa0c0" }
});

const PX_PER_METER = 400;
const CARD_Z = -2.4;
const CARD_CENTER_Y = 1.5;

// Depth layers of the card, in metres in front of the card backing. Planes
// that overlap on screen must never share a layer or they z-fight (flicker).
const Z_FRAME = 0.01;   // white frame behind the camera screen
const Z_SCREEN = 0.02;  // live camera canvas
const Z_SMALL = 0.03;   // pills, summary bar, shortcut chips
const Z_TEXT = 0.04;    // every text label and status dot

// The whole HUD card is authored at 2.8 m x 2.7 m, 2.4 m in front of the
// viewer (~60 deg wide x ~54 deg tall). That fills the lens edge to edge on a
// Pico 4, so it is shrunk about its own centre to roughly the footprint of
// the flat 2D HUD page. Override per session for tuning on the headset with
// `?vrscale=0.6` on the page URL (accepted range 0.3 - 1.2).
export const DEFAULT_CARD_SCALE = 0.7;
const MIN_CARD_SCALE = 0.3;
const MAX_CARD_SCALE = 1.2;

export function resolveCardScale(search = globalThis.location?.search ?? "") {
  try {
    const raw = new URLSearchParams(search).get("vrscale");
    if (raw !== null && raw.trim() !== "") {
      const value = Number(raw);
      if (Number.isFinite(value) && value >= MIN_CARD_SCALE && value <= MAX_CARD_SCALE) return value;
    }
  } catch {
    // Malformed query string: fall through to the default.
  }
  return DEFAULT_CARD_SCALE;
}

let aframeLoadPromise = null;

function loadAframe() {
  if (globalThis.AFRAME) return Promise.resolve();
  if (aframeLoadPromise) return aframeLoadPromise;

  aframeLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = AFRAME_SRC;
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener(
      "error",
      () => {
        // Forget the failed attempt so the next call can try the CDN again.
        aframeLoadPromise = null;
        script.remove();
        reject(new Error("Could not load A-Frame from the CDN. Is this device online?"));
      },
      { once: true }
    );
    document.head.appendChild(script);
  });
  return aframeLoadPromise;
}

// Download A-Frame ahead of the first VR cinema tap, so less time passes
// between that tap and requestSession() (see enterVrWithRetry).
export function preloadVrCinema() {
  return loadAframe();
}

// requestSession() is only allowed while the tap that triggered it still
// counts as a user gesture, and Chromium keeps that for just a few seconds.
// Loading A-Frame and building the scene can outlast it, and the browser can
// also refuse for other reasons (another session still open, permission).
// A-Frame reports all of them as "Failed to enter VR mode (`requestSession`)".
// So keep the scene, show the browser's real error, and offer one more tap:
// entering from inside that tap's own handler has a fresh gesture.
function enterVrWithRetry(scene) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let prompt = null;

    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      prompt?.remove();
      prompt = null;
      scene.removeEventListener("enter-vr", onEntered);
      callback(value);
    };
    // A-Frame's own "enter VR" button (vr-mode-ui) can also succeed.
    const onEntered = () => finish(resolve);
    scene.addEventListener("enter-vr", onEntered);

    const attempt = () => {
      let pending;
      try {
        pending = scene.enterVR();
      } catch (error) {
        pending = Promise.reject(error);
      }
      Promise.resolve(pending).then(() => finish(resolve), showPrompt);
    };

    function showPrompt(error) {
      if (settled) return;
      const { text: reason, hint } = describeXrStartError(error);
      console.warn("VR cinema requestSession failed:", reason, error);

      prompt?.remove();
      prompt = document.createElement("div");
      prompt.setAttribute("role", "dialog");
      prompt.style.cssText = [
        "position:fixed", "inset:0", "z-index:20", "display:flex",
        "align-items:center", "justify-content:center",
        "background:rgba(20,40,75,0.45)", "font-family:system-ui,sans-serif"
      ].join(";");

      const card = document.createElement("div");
      card.style.cssText = [
        "background:#fff", `color:${THEME.ink}`, "border-radius:16px",
        "padding:24px 28px", "max-width:420px", "text-align:center",
        "box-shadow:0 10px 30px rgba(28,58,107,0.3)"
      ].join(";");

      const title = document.createElement("p");
      title.textContent = "VR cinema could not start";
      title.style.cssText = "margin:0 0 8px;font-size:18px;font-weight:600";
      // The exact browser error stays on screen so it can be read out or
      // photographed: it is what tells the possible causes apart.
      const detail = document.createElement("p");
      detail.textContent = reason;
      detail.style.cssText = `margin:0 0 8px;font-size:14px;font-family:monospace;color:${THEME.ink}`;
      const advice = document.createElement("p");
      advice.textContent = hint;
      advice.hidden = !hint;
      advice.style.cssText = `margin:0 0 18px;font-size:14px;color:${THEME.inkSoft}`;

      const makeButton = (text, primary) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = text;
        button.style.cssText = [
          "margin:0 6px", "padding:10px 22px", "border-radius:999px",
          "font-size:16px", "cursor:pointer",
          primary ? `background:${THEME.navy};color:#fff;border:none` : `background:#fff;color:${THEME.ink};border:1px solid ${THEME.line}`
        ].join(";");
        return button;
      };
      const enterButton = makeButton("Try again", true);
      const cancelButton = makeButton("Cancel", false);
      // Call enterVR() synchronously in the click handler: that is what
      // makes this tap count as the user gesture requestSession() needs.
      enterButton.addEventListener("click", attempt);
      cancelButton.addEventListener("click", () => finish(reject, error));

      card.append(title, detail, advice, enterButton, cancelButton);
      prompt.appendChild(card);
      document.body.appendChild(prompt);
    }

    attempt();
  });
}

let currentOnFrame = null;

function registerScreenTextureComponent() {
  if (globalThis.AFRAME.components["screen-texture-updater"]) return;

  // A three.js CanvasTexture only re-uploads pixels when flagged, so the
  // live composite canvas needs an explicit needsUpdate tick each frame.
  // In WebXR immersive mode, DOM window.requestAnimationFrame is paused by
  // the browser, so the canvas must be redrawn here inside the XR loop.
  globalThis.AFRAME.registerComponent("screen-texture-updater", {
    tick() {
      if (typeof currentOnFrame === "function") {
        try {
          currentOnFrame();
        } catch (error) {
          console.warn("Error compositing VR frame:", error);
        }
      }
      const map = this.el.getObject3D("mesh")?.material?.map;
      if (map) map.needsUpdate = true;
    }
  });
}

// ---------------------------------------------------------------------------
// Texture helpers (drawn once on a 2D canvas, used as flat-shaded textures)
// ---------------------------------------------------------------------------

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

// Rounded rectangle sized in metres. Returns the data URL plus the plane
// size (slightly larger than the shape when a soft shadow margin is drawn).
function makePanel({ width, height, radius = 0.06, fill, stroke = null, shadow = false }) {
  const margin = shadow ? 36 : 2;
  const shapeW = Math.round(width * PX_PER_METER);
  const shapeH = Math.round(height * PX_PER_METER);
  const canvas = document.createElement("canvas");
  canvas.width = shapeW + margin * 2;
  canvas.height = shapeH + margin * 2;
  const ctx = canvas.getContext("2d");

  if (shadow) {
    ctx.shadowColor = "rgba(28, 58, 107, 0.30)";
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 10;
  }
  roundRectPath(ctx, margin, margin, shapeW, shapeH, radius * PX_PER_METER);
  if (typeof fill === "function") {
    ctx.fillStyle = fill(ctx, margin, margin, shapeW, shapeH);
  } else {
    ctx.fillStyle = fill;
  }
  ctx.fill();
  ctx.shadowColor = "transparent";

  if (stroke) {
    ctx.lineWidth = 2;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }

  return {
    url: canvas.toDataURL("image/png"),
    planeW: canvas.width / PX_PER_METER,
    planeH: canvas.height / PX_PER_METER
  };
}

function makeSkyTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");

  const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
  gradient.addColorStop(0, "#f4f8ff");
  gradient.addColorStop(0.5, "#dbe8f9");
  gradient.addColorStop(1, "#b4cdee");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Soft layered "hills" below the horizon, same motif as the 2D mock-up.
  const layers = [
    { base: 0.66, amp: 14, freq: 5, alpha: 0.22 },
    { base: 0.74, amp: 18, freq: 3, alpha: 0.28 },
    { base: 0.84, amp: 22, freq: 2, alpha: 0.34 }
  ];
  for (const layer of layers) {
    ctx.beginPath();
    ctx.moveTo(0, canvas.height);
    for (let x = 0; x <= canvas.width; x += 8) {
      const y = canvas.height * layer.base
        + Math.sin((x / canvas.width) * Math.PI * 2 * layer.freq) * layer.amp;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(canvas.width, canvas.height);
    ctx.closePath();
    ctx.fillStyle = `rgba(80, 130, 200, ${layer.alpha})`;
    ctx.fill();
  }
  return canvas.toDataURL("image/png");
}

// ---------------------------------------------------------------------------
// Scene-building helpers
// ---------------------------------------------------------------------------

function entity(parent, tag, attributes = {}) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  parent.appendChild(node);
  return node;
}

function panel(parent, spec, position) {
  const built = makePanel(spec);
  const node = entity(parent, "a-entity", { position: `${position.x} ${position.y} ${position.z}` });
  node.setAttribute("geometry", { primitive: "plane", width: built.planeW, height: built.planeH });
  node.setAttribute("material", { shader: "flat", src: built.url, transparent: true, side: "front" });
  return node;
}

function label(parent, value, { x, y, z, width, wrapCount, color = THEME.ink, align = "left", anchor = "left" }) {
  const node = entity(parent, "a-entity", { position: `${x} ${y} ${z}` });
  node.setAttribute("text", { value, color, align, anchor, baseline: "center", width, wrapCount, font: "roboto" });
  return node;
}

function truncate(text, max) {
  const value = String(text ?? "");
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export async function startVrCinema({ compositeCanvasId, onEnd, onFrame } = {}) {
  if (!compositeCanvasId) {
    throw new Error("startVrCinema requires the id of the composite canvas element.");
  }

  currentOnFrame = onFrame ?? null;
  await loadAframe();
  registerScreenTextureComponent();

  const scene = document.createElement("a-scene");
  scene.setAttribute("embedded", "");
  scene.setAttribute("vr-mode-ui", "enabled: true");
  scene.style.position = "fixed";
  scene.style.inset = "0";
  scene.style.zIndex = "5";

  entity(scene, "a-sky", { src: makeSkyTexture() });

  // Everything below is positioned in absolute scene coordinates around the
  // card centre. The pivot sits on that centre and carries the scale, and the
  // root counter-offsets it, so shrinking the card keeps its centre exactly
  // where it was and nothing else needs re-measuring.
  const cardScale = resolveCardScale();
  const pivot = entity(scene, "a-entity", {
    id: "vr-hud-pivot",
    position: `0 ${CARD_CENTER_Y} ${CARD_Z}`,
    // Z stays 1: every layer of the card (backing panel, screen frame, text,
    // pills) is a flat plane only 1-2 cm apart in depth. Scaling Z too would
    // squeeze those gaps below the depth-buffer precision and make the layers
    // flicker through each other (z-fighting).
    scale: `${cardScale} ${cardScale} 1`
  });
  const root = entity(pivot, "a-entity", {
    id: "vr-hud-root",
    position: `0 ${-CARD_CENTER_Y} ${-CARD_Z}`
  });

  // --- Card ---------------------------------------------------------------
  const CARD_W = 2.8;
  const CARD_H = 2.7;
  const CARD_Y = CARD_CENTER_Y;
  const L = -1.2; // left text edge

  panel(root, {
    width: CARD_W,
    height: CARD_H,
    radius: 0.14,
    shadow: true,
    stroke: THEME.line,
    fill: (ctx, x, y, w, h) => {
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, "rgba(255,255,255,0.97)");
      g.addColorStop(1, "rgba(231,241,253,0.97)");
      return g;
    }
  }, { x: 0, y: CARD_Y, z: CARD_Z });

  // --- Title block --------------------------------------------------------
  label(root, "Adaptive AI Quality Control HUD · LIVE INSPECTION", {
    x: L, y: 2.65, z: CARD_Z + Z_TEXT, width: 1.75, wrapCount: 52, color: THEME.blue
  });
  label(root, "Quality Control HUD", {
    x: L, y: 2.54, z: CARD_Z + Z_TEXT, width: 1.5, wrapCount: 20, color: THEME.ink
  });

  // --- Status pills (camera / AI data) ------------------------------------
  const pillSpec = { width: 0.85, height: 0.105, radius: 0.052, fill: "rgba(255,255,255,0.96)", stroke: THEME.line };
  const pillX = 0.95;
  const makePill = (y, initialText) => {
    panel(root, pillSpec, { x: pillX, y, z: CARD_Z + Z_SMALL });
    const dot = entity(root, "a-circle", {
      radius: 0.015,
      position: `${pillX - pillSpec.width / 2 + 0.06} ${y} ${CARD_Z + Z_TEXT}`
    });
    dot.setAttribute("material", { shader: "flat", color: THEME.states.idle });
    const text = label(root, initialText, {
      x: pillX - pillSpec.width / 2 + 0.1, y, z: CARD_Z + Z_TEXT, width: 0.72, wrapCount: 31, color: THEME.ink
    });
    return { dot, text };
  };
  const cameraPill = makePill(2.62, "Camera: waiting");
  const socketPill = makePill(2.5, "AI data: waiting");

  // --- Camera screen (live composite canvas) ------------------------------
  const SCREEN_Y = 1.72;
  panel(root, {
    width: 2.46,
    height: 1.41,
    radius: 0.05,
    fill: "#ffffff",
    stroke: "rgba(60, 100, 165, 0.55)"
  }, { x: 0, y: SCREEN_Y, z: CARD_Z + Z_FRAME });

  const screen = entity(root, "a-plane", {
    "screen-texture-updater": "",
    geometry: "primitive: plane; width: 2.4; height: 1.35",
    material: `shader: flat; src: #${compositeCanvasId}`,
    position: `0 ${SCREEN_Y} ${CARD_Z + Z_SCREEN}`
  });
  screen.setAttribute("id", "vr-camera-screen");

  const inspectionPanel = createVrInspectionPanel(root, {
    panel, label, backgroundZ: CARD_Z + Z_SMALL, textZ: CARD_Z + Z_TEXT
  });
  const hudSummary = inspectionPanel.summary;

  const zoomStatus = label(root, "Phone camera zoom: waiting", {
    x: 0, y: 0.54, z: CARD_Z + Z_TEXT, width: 2.3, wrapCount: 84, color: THEME.inkSoft, align: "center", anchor: "center"
  });
  const servoStatus = label(root, "", {
    x: 0, y: 0.44, z: CARD_Z + Z_TEXT, width: 2.3, wrapCount: 84, color: THEME.blue, align: "center", anchor: "center"
  });
  const controllerInput = label(root, "", {
    x: 0, y: 0.34, z: CARD_Z + Z_TEXT, width: 2.3, wrapCount: 100, color: THEME.inkSoft, align: "center", anchor: "center"
  });

  // --- Controller legend (mirrors the HUD buttons) -------------------------
  const chips = [
    { text: "Reject · A", primary: true },
    { text: "Pass · B" },
    { text: "Sweep · Grip" },
    { text: "Manual · X   Auto · Y" }
  ];
  const chipW = 0.58;
  const chipGap = 0.05;
  const lastChipW = 0.8;
  const totalW = chipW * (chips.length - 1) + lastChipW + chipGap * (chips.length - 1);
  let cursor = -totalW / 2;
  for (const [index, chip] of chips.entries()) {
    const w = index === chips.length - 1 ? lastChipW : chipW;
    const cx = cursor + w / 2;
    cursor += w + chipGap;
    panel(root, {
      width: w,
      height: 0.13,
      radius: 0.065,
      fill: chip.primary ? THEME.navy : "rgba(255,255,255,0.96)",
      stroke: chip.primary ? THEME.navy : THEME.line
    }, { x: cx, y: 0.24, z: CARD_Z + Z_SMALL });
    label(root, chip.text, {
      x: cx, y: 0.24, z: CARD_Z + Z_TEXT, width: w - 0.1, wrapCount: Math.max(14, chip.text.length + 2),
      color: chip.primary ? THEME.white : THEME.ink, align: "center", anchor: "center"
    });
  }

  // Head-locked hint stays out of the way: nothing is attached to the camera
  // except look/wasd controls, so the card is the only HUD in the scene.
  // The default near plane (0.005 m) leaves too little depth precision on a
  // mobile GPU for layers 1 cm apart 2.4 m away, so push it out to 0.1 m.
  entity(scene, "a-entity", { camera: "near: 0.1; far: 10000", "look-controls": "", "wasd-controls": "", position: "0 1.6 0" });

  document.body.appendChild(scene);

  let ended = false;
  const cleanUp = () => {
    if (ended) return;
    ended = true;
    currentOnFrame = null;
    scene.removeEventListener("exit-vr", cleanUp);
    scene.remove();
    onEnd?.();
  };
  scene.addEventListener("exit-vr", cleanUp);

  await new Promise((resolve) => {
    if (scene.hasLoaded) resolve();
    else scene.addEventListener("loaded", () => resolve(), { once: true });
  });

  try {
    await enterVrWithRetry(scene);
  } catch (error) {
    cleanUp();
    throw error;
  }

  // A-Frame owns the session, but three.js exposes it, which is what the
  // controller shortcut poller in app.js needs.
  const session = scene.renderer?.xr?.getSession?.() ?? null;

  const setText = (node, text) => node?.setAttribute("text", "value", text);

  return {
    session,
    setInspectionResult(view) { inspectionPanel.render(view); },
    setSummaryText(text) {
      setText(hudSummary, truncate(text, 60));
    },
    setServoStatusText(text) {
      setText(servoStatus, truncate(text, 110));
    },
    setControllerInputText(text) {
      setText(controllerInput, truncate(text, 110));
    },
    setZoomText(text) {
      setText(zoomStatus, truncate(text, 110));
    },
    // kind: "camera" | "socket"; state: ok | error | busy | idle
    setStatusText(kind, text, state = "idle") {
      const pill = kind === "camera" ? cameraPill : kind === "socket" ? socketPill : null;
      if (!pill) return;
      setText(pill.text, truncate(text, 38));
      pill.dot.setAttribute("material", "color", THEME.states[state] ?? THEME.states.idle);
    },
    stop() {
      if (!ended) scene.exitVR();
    }
  };
}
