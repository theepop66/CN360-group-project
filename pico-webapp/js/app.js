import { getContainedImageRect, getCoveredImageRect, mapBoxToDisplay, parseDetectionPayload } from "./overlay.js";
import { cameraConfig } from "./camera-config.js";
import { createPhoneCameraControls } from "./phone-camera-controls.js";
import { createInspectionResultState } from "./inspection-result.js";
import { sendPrompt } from "./prompt.js";
import { parseCameraMessage } from "./camera-message.js";
import { VIEW_MODES, xrContextError, isImmersiveArSupported, isImmersiveVrSupported, describeXrStartError } from "./xr-modes.js";
import { startArPassthrough } from "./ar-passthrough.js";
import { preloadVrCinema, startVrCinema } from "./vr-cinema.js?v=vr-retry-1";
import { installXrEmulatorIfRequested } from "./dev-xr-emulator.js";
import { setMode, setServoAngle, runSweep, sendVerdict } from "./servo.js";
import { createConveyorSender } from "./conveyor.js";
import { controlFeedback } from "./control-feedback.js";
import {
  attachXrControllerShortcuts,
  clampAngle,
  DEFAULT_CONTROLLER_SHORTCUTS
} from "./xr-controller.js?v=7";
import { createWebRtcReceiver } from "./webrtc-camera.js";

const STORAGE_KEY = "cn360-hud-connections";
const defaults = window.HUD_CONFIG ?? {};

const elements = {
  appShell: document.querySelector(".app-shell"),
  stage: document.querySelector("#video-stage"),
  stream: document.querySelector("#live-stream"),
  snapshot: document.querySelector("#n8n-frame"),
  webcam: document.querySelector("#local-webcam"),
  canvas: document.querySelector("#detection-overlay"),
  vrCompositeCanvas: document.querySelector("#vr-composite-canvas"),
  modeButtons: document.querySelectorAll(".toolbar-actions .mode-button"),
  placeholder: document.querySelector("#stream-placeholder"),
  placeholderMessage: document.querySelector("#stream-placeholder-message"),
  streamStatus: document.querySelector("#stream-status"),
  socketStatus: document.querySelector("#socket-status"),
  summary: document.querySelector("#detection-summary"),
  resultPanel: document.querySelector("#inspection-result"),
  resultBadge: document.querySelector("#inspection-badge"),
  resultHistory: document.querySelector("#inspection-history"),
  resultTime: document.querySelector("#inspection-time"),
  resultAge: document.querySelector("#inspection-age"),
  resultReason: document.querySelector("#inspection-reason"),
  resultScope: document.querySelector("#inspection-scope"),
  resultDetails: document.querySelector("#inspection-details"),
  promptForm: document.querySelector("#prompt-form"),
  promptInput: document.querySelector("#prompt-input"),
  promptSubmit: document.querySelector("#prompt-submit"),
  promptFeedback: document.querySelector("#prompt-feedback"),
  settingsForm: document.querySelector("#settings-form"),
  cameraSource: document.querySelector("#camera-source"),
  streamUrl: document.querySelector("#stream-url"),
  healthUrl: document.querySelector("#health-url"),
  websocketUrl: document.querySelector("#websocket-url"),
  promptUrl: document.querySelector("#prompt-url"),
  servoUrl: document.querySelector("#servo-url"),
  modeUrl: document.querySelector("#mode-url"),
  resetSettings: document.querySelector("#reset-settings"),
  fullscreenButton: document.querySelector("#fullscreen-button"),
  zoomOut: document.querySelector("#camera-zoom-out"),
  zoomIn: document.querySelector("#camera-zoom-in"),
  zoomReset: document.querySelector("#camera-zoom-reset"),
  phoneControlCode: document.querySelector("#phone-control-code"),
  zoomFeedback: document.querySelector("#camera-zoom-feedback"),
  viewerToolbar: document.querySelector(".viewer-toolbar"),
  servoModeAuto: document.querySelector("#servo-mode-auto"),
  servoModeManual: document.querySelector("#servo-mode-manual"),
  servoAngle: document.querySelector("#servo-angle"),
  servoAngleValue: document.querySelector("#servo-angle-value"),
  servoSweep: document.querySelector("#servo-sweep"),
  servoPass: document.querySelector("#servo-pass"),
  servoReject: document.querySelector("#servo-reject"),
  servoFeedback: document.querySelector("#servo-feedback"),
  controllerInput: document.querySelector("#controller-input")
};

// Where the prompt form lives outside fullscreen, so it can be moved back
// there when the user exits fullscreen (see the fullscreenchange handler).
const promptFormHome = {
  parent: elements.promptForm.parentElement,
  nextSibling: elements.promptForm.nextElementSibling
};

let config = loadConfig();
let socket = null;
let reconnectTimer = null;
let streamRetryTimer = null;
let healthPollTimer = null;
let healthRequestController = null;
let healthPollGeneration = 0;
let staleTimer = null;
let latestResult = null;
const inspectionResult = createInspectionResultState({ ttlMs: config.detectionTtlMs });
let lastResultRenderAt = 0;
let cameraHealthState = null;
let awaitingFreshFrame = true;
let connectionGeneration = 0;
let streamConnectionGeneration = 0;
let activeStreamUrl = "";
let activeStreamRequiresHealth = false;
let streamResetObserved = false;
let detachStreamListeners = () => {};
let localWebcamStream = null;
let localWebcamGeneration = 0;
let webrtcReceiver = null;
let n8nFrameGeneration = 0;
let n8nFrameTimer = null;
let pendingN8nFrame = null;
let currentViewMode = VIEW_MODES.FLAT;
let activeXrController = null;
let vrRenderLoopHandle = null;
let activeControllerShortcuts = null;
let phoneZoomChanging = false;
// The firmware never reports the servo position, so the HUD mirrors the last
// angle it successfully asked for; this is also the thumbstick's starting point.
let controllerAngle = 0;
let pendingControllerAngle = null;
let controllerAngleSending = false;
const controllerTrigger = { disabled: false };
let controllerActionBusy = false;
const viewParams = new URLSearchParams(window.location.search);
const xrDebugEnabled = viewParams.has("xrdebug");
const cameraFit = viewParams.get("fit") === "contain" ? "contain" : "cover";
elements.stage.dataset.cameraFit = cameraFit;

function loadConfig() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch {
    localStorage.removeItem(STORAGE_KEY);
  }

  const controllerShortcuts = loadControllerShortcuts(
    saved.controllerShortcuts ?? defaults.controllerShortcuts ?? {}
  );
  return {
    ...cameraConfig(saved, defaults, window.location),
    websocketUrl: saved.websocketUrl ?? defaults.n8nDetectionWebSocketUrl ?? "",
    promptUrl: saved.promptUrl ?? defaults.n8nPromptWebhookUrl ?? "",
    servoUrl: saved.servoUrl ?? defaults.controlUnitServoUrl ?? "",
    modeUrl: saved.modeUrl ?? defaults.controlUnitModeUrl ?? "",
    reconnectDelayMs: Number(defaults.reconnectDelayMs) || 2000,
    healthPollIntervalMs: Number(defaults.healthPollIntervalMs) || 2000,
    healthRequestTimeoutMs: Number(defaults.healthRequestTimeoutMs) || 1500,
    detectionTtlMs: Number(defaults.detectionTtlMs) || 3000,
    promptTimeoutMs: Number(defaults.promptTimeoutMs) || 8000,
    servoRequestTimeoutMs: Number(defaults.servoRequestTimeoutMs) || 5000,
    controllerShortcuts
  };
}

// config.js owns the tunables; the button map is merged so a deployment can
// override one mapping without restating the whole block.
function loadControllerShortcuts(source = {}) {
  return {
    ...DEFAULT_CONTROLLER_SHORTCUTS,
    ...source,
    buttons: { ...DEFAULT_CONTROLLER_SHORTCUTS.buttons, ...(source.buttons ?? {}) }
  };
}

// Last status pills, replayed into the VR scene when it starts (VR has no DOM).
const lastStatus = { camera: null, socket: null };

function setStatus(element, text, state = "idle") {
  element.textContent = text;
  element.className = `status status--${state}`;

  const kind = element === elements.streamStatus
    ? "camera"
    : element === elements.socketStatus ? "socket" : null;
  if (kind) {
    lastStatus[kind] = { text, state };
    activeXrController?.setStatusText?.(kind, text, state);
  }
}

// Push the current HUD state into a freshly started VR scene.
function syncXrHud() {
  if (!activeXrController) return;
  activeXrController.setInspectionResult?.(inspectionResult.view());
  activeXrController.setSummaryText?.(elements.summary.textContent);
  activeXrController.setServoStatusText?.(elements.servoFeedback.textContent);
  activeXrController.setControllerInputText?.(elements.controllerInput?.textContent ?? "");
  for (const [kind, status] of Object.entries(lastStatus)) {
    if (status) activeXrController.setStatusText?.(kind, status.text, status.state);
  }
}

function populateSettings() {
  elements.cameraSource.value = config.cameraSource;
  elements.streamUrl.value = config.streamUrl;
  elements.healthUrl.value = config.healthUrl;
  elements.websocketUrl.value = config.websocketUrl;
  elements.promptUrl.value = config.promptUrl;
  elements.servoUrl.value = config.servoUrl;
  elements.modeUrl.value = config.modeUrl;
}

function setPlaceholder(message) {
  elements.placeholderMessage.textContent = message;
  elements.placeholder.hidden = false;
}

function hideStaleVideo(message = "Waiting for a camera source…") {
  elements.stream.classList.add("video-feed--hidden");
  elements.snapshot.classList.add("video-feed--hidden");
  elements.webcam.classList.add("video-feed--hidden");
  elements.canvas.classList.add("video-feed--hidden");
  setPlaceholder(message);
  clearDetections();
}

function revealFreshVideo(mediaElement = elements.stream) {
  if (phoneZoomChanging && isPhoneCameraSource()) return;
  elements.stream.classList.toggle("video-feed--hidden", mediaElement !== elements.stream);
  elements.snapshot.classList.toggle("video-feed--hidden", mediaElement !== elements.snapshot);
  elements.webcam.classList.toggle("video-feed--hidden", mediaElement !== elements.webcam);
  elements.canvas.classList.remove("video-feed--hidden");
  elements.placeholder.hidden = true;
}

function activeMediaElement() {
  if (config.cameraSource === "local" || config.cameraSource === "webrtc") return elements.webcam;
  return isN8nFrameVisible() ? elements.snapshot : elements.stream;
}

function activeMediaDimensions() {
  const media = activeMediaElement();
  if (media === elements.webcam) {
    return { width: media.videoWidth, height: media.videoHeight };
  }
  return { width: media.naturalWidth, height: media.naturalHeight };
}

function isN8nFrameVisible() {
  return !elements.snapshot.classList.contains("video-feed--hidden");
}

function isActiveStream(generation = streamConnectionGeneration) {
  return (
    generation === streamConnectionGeneration &&
    activeStreamUrl &&
    elements.stream.currentSrc === activeStreamUrl
  );
}

function remoteHealthAllowsDisplay() {
  return !activeStreamRequiresHealth || cameraHealthState !== false;
}

function markStreamLive(statusText = "Camera: remote live") {
  window.clearTimeout(streamRetryTimer);
  awaitingFreshFrame = false;
  revealFreshVideo(elements.stream);
  setStatus(elements.streamStatus, statusText, "ok");
}

function stopRemoteStream() {
  window.clearTimeout(streamRetryTimer);
  detachStreamListeners();
  streamConnectionGeneration += 1;
  activeStreamUrl = "";
  activeStreamRequiresHealth = false;
  awaitingFreshFrame = true;
  elements.stream.removeAttribute("src");
  elements.stream.classList.add("video-feed--hidden");
}

function sourceWithCacheKey(source, keyName, generation) {
  try {
    const url = new URL(source, window.location.href);
    if (url.protocol === "http:" || url.protocol === "https:") {
      url.searchParams.set(keyName, `${generation}-${Date.now()}`);
    }
    return url.href;
  } catch {
    return source;
  }
}

function showRemoteSource(source, {
  cacheKey = "",
  retryOnError = false,
  requiresHealth = false,
  connectingText = "Camera: connecting",
  liveText = "Camera: remote live"
} = {}) {
  if (config.cameraSource !== "remote" || (phoneZoomChanging && isPhoneCameraSource())) return;

  window.clearTimeout(streamRetryTimer);
  detachStreamListeners();
  streamConnectionGeneration += 1;
  const generation = streamConnectionGeneration;
  awaitingFreshFrame = true;
  hideStaleVideo("Connecting to remote camera…");
  setStatus(elements.streamStatus, connectingText, "busy");
  activeStreamUrl = "";
  activeStreamRequiresHealth = requiresHealth;
  elements.stream.removeAttribute("src");
  streamResetObserved = elements.stream.naturalWidth === 0;

  const onLoad = () => {
    if (isActiveStream(generation) && remoteHealthAllowsDisplay()) {
      markStreamLive(liveText);
      drawDetections();
    }
  };

  const onError = () => {
    if (!isActiveStream(generation)) return;

    awaitingFreshFrame = true;
    hideStaleVideo("Remote camera could not be loaded.");
    setStatus(elements.streamStatus, "Camera: unavailable", "error");
    if (retryOnError) {
      window.clearTimeout(streamRetryTimer);
      streamRetryTimer = window.setTimeout(() => {
        if (generation === streamConnectionGeneration) connectStream();
      }, config.reconnectDelayMs);
    }
  };

  elements.stream.addEventListener("load", onLoad);
  elements.stream.addEventListener("error", onError);
  detachStreamListeners = () => {
    elements.stream.removeEventListener("load", onLoad);
    elements.stream.removeEventListener("error", onError);
  };

  window.requestAnimationFrame(() => {
    if (generation !== streamConnectionGeneration) return;
    streamResetObserved ||= elements.stream.naturalWidth === 0;
    activeStreamUrl = cacheKey ? sourceWithCacheKey(source, cacheKey, generation) : source;
    elements.stream.src = activeStreamUrl;
  });
}

function connectStream() {
  if (config.cameraSource !== "remote") return;
  if (!config.streamUrl) {
    stopRemoteStream();
    hideStaleVideo("Waiting for a remote URL or n8n camera.source message…");
    setStatus(elements.streamStatus, "Camera: waiting for remote source", "busy");
    return;
  }

  showRemoteSource(config.streamUrl, {
    cacheKey: "hudStream",
    retryOnError: true,
    requiresHealth: Boolean(config.healthUrl)
  });
}

function stopLocalWebcam() {
  localWebcamGeneration += 1;
  for (const track of localWebcamStream?.getTracks?.() ?? []) track.stop();
  localWebcamStream = null;
  elements.webcam.srcObject = null;
  elements.webcam.classList.add("video-feed--hidden");
}

function localCameraErrorMessage(error) {
  if (!window.isSecureContext) return "Local webcam requires HTTPS or localhost.";
  if (error?.name === "NotAllowedError") return "Camera permission was denied.";
  if (error?.name === "NotFoundError") return "No webcam was found on this device.";
  if (error?.name === "NotReadableError") return "The webcam is already in use by another app.";
  return `Could not start the local webcam${error?.message ? `: ${error.message}` : "."}`;
}

async function startLocalWebcam() {
  const generation = ++localWebcamGeneration;
  let mediaStream = null;
  let markLocalLive = null;
  hideStaleVideo("Allow camera access to start the local webcam…");
  setStatus(elements.streamStatus, "Camera: requesting permission", "busy");

  if (!navigator.mediaDevices?.getUserMedia) {
    const message = window.isSecureContext
      ? "This browser does not expose a webcam API."
      : "Local webcam requires HTTPS or localhost.";
    setPlaceholder(message);
    setStatus(elements.streamStatus, "Camera: unavailable", "error");
    return;
  }

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    if (generation !== localWebcamGeneration || config.cameraSource !== "local") {
      for (const track of mediaStream.getTracks()) track.stop();
      return;
    }

    localWebcamStream = mediaStream;
    markLocalLive = () => {
      if (generation !== localWebcamGeneration || config.cameraSource !== "local") return;
      revealFreshVideo(elements.webcam);
      setStatus(elements.streamStatus, "Camera: local live", "ok");
      drawDetections();
    };

    elements.webcam.addEventListener("loadedmetadata", markLocalLive, { once: true });
    elements.webcam.addEventListener("playing", markLocalLive, { once: true });
    elements.webcam.srcObject = mediaStream;
    await elements.webcam.play();
    if (elements.webcam.videoWidth > 0) markLocalLive();

    for (const track of mediaStream.getVideoTracks()) {
      track.addEventListener("ended", () => {
        if (generation !== localWebcamGeneration || config.cameraSource !== "local") return;
        hideStaleVideo("The local webcam stopped.");
        setStatus(elements.streamStatus, "Camera: stopped", "error");
      }, { once: true });
    }
  } catch (error) {
    if (markLocalLive) {
      elements.webcam.removeEventListener("loadedmetadata", markLocalLive);
      elements.webcam.removeEventListener("playing", markLocalLive);
    }
    for (const track of mediaStream?.getTracks?.() ?? []) track.stop();
    if (localWebcamStream === mediaStream) {
      localWebcamStream = null;
      elements.webcam.srcObject = null;
    }
    if (generation !== localWebcamGeneration || config.cameraSource !== "local") return;
    setPlaceholder(localCameraErrorMessage(error));
    setStatus(elements.streamStatus, "Camera: unavailable", "error");
  }
}

function stopWebRtc() {
  if (webrtcReceiver) { webrtcReceiver.stop(); webrtcReceiver = null; }
}

function startWebRtcReceiver() {
  stopWebRtc();
  setPlaceholder("Connecting to phone camera via WebRTC…");
  setStatus(elements.streamStatus, "Camera: waiting for WebRTC", "idle");

  webrtcReceiver = createWebRtcReceiver();
  webrtcReceiver.start(
    (remoteStream) => {
      elements.webcam.srcObject = remoteStream;
      elements.webcam.play().catch(() => {});
      revealFreshVideo(elements.webcam);
      setStatus(elements.streamStatus, "Camera: WebRTC live", "ok");
      drawDetections();
    },
    (state) => {
      const messages = {
        "waiting-for-sender": "Waiting for phone to connect…",
        "requesting-offer": "Phone found, negotiating…",
        "signal-disconnected": "Signaling lost, reconnecting…",
        "sender-left": "Phone disconnected.",
        "failed": "WebRTC connection failed.",
        "disconnected": "WebRTC disconnected."
      };
      if (messages[state]) {
        if (state === "sender-left" || state === "failed" || state === "disconnected") {
          hideStaleVideo(messages[state]);
          setStatus(elements.streamStatus, `Camera: ${state}`, "error");
        } else {
          setPlaceholder(messages[state]);
          setStatus(elements.streamStatus, `Camera: ${state}`, "idle");
        }
      }
    }
  );
}

function connectCamera() {
  stopN8nFrame();
  stopLocalWebcam();
  stopRemoteStream();
  stopHealthPolling();
  stopWebRtc();
  cameraHealthState = null;

  if (config.cameraSource === "webrtc") {
    startWebRtcReceiver();
  } else if (config.cameraSource === "local") {
    void startLocalWebcam();
  } else {
    connectStream();
    startHealthPolling();
  }
}

function applyRemoteCameraSource(command) {
  config = {
    ...config,
    cameraSource: "remote",
    streamUrl: command.streamUrl,
    healthUrl: command.healthUrl
  };
  populateSettings();
  inspectionResult.resetContext(config.cameraSource);
  inspectionResult.setCameraSession(command.sessionId);
  clearDetections();
  connectCamera();
}

function stopN8nFrame() {
  n8nFrameGeneration += 1;
  window.clearTimeout(n8nFrameTimer);
  pendingN8nFrame = null;
  elements.snapshot.classList.add("video-feed--hidden");
  elements.snapshot.removeAttribute("src");
}

function restoreLiveRemoteFeed() {
  stopN8nFrame();
  if (config.cameraSource !== "remote") return;

  if (
    isActiveStream() &&
    elements.stream.naturalWidth > 0 &&
    !awaitingFreshFrame &&
    remoteHealthAllowsDisplay()
  ) {
    revealFreshVideo(elements.stream);
    setStatus(elements.streamStatus, "Camera: remote live", "ok");
    drawDetections();
    return;
  }

  connectStream();
}

function showN8nFrame(imageUrl, {
  clearOverlayOnDisplay = false,
  deferOverlay = false,
  returnToLive = false
} = {}) {
  if (config.cameraSource !== "remote" || (phoneZoomChanging && isPhoneCameraSource())) return;

  n8nFrameGeneration += 1;
  const generation = n8nFrameGeneration;
  window.clearTimeout(n8nFrameTimer);
  if (deferOverlay) elements.canvas.classList.add("video-feed--hidden");
  setStatus(elements.streamStatus, "Camera: loading n8n frame", "busy");

  const candidate = new Image();
  candidate.id = "n8n-frame";
  candidate.className = "camera-feed video-feed--hidden";
  candidate.alt = "Analyzed inspection frame received from n8n";
  candidate.decoding = "async";
  pendingN8nFrame = candidate;

  candidate.addEventListener("load", () => {
    if (generation !== n8nFrameGeneration || config.cameraSource !== "remote") return;

    elements.snapshot.replaceWith(candidate);
    elements.snapshot = candidate;
    pendingN8nFrame = null;
    if (clearOverlayOnDisplay) clearDetections();
    revealFreshVideo(candidate);
    setStatus(elements.streamStatus, "Camera: n8n frame", "ok");
    drawDetections();

    if (returnToLive) {
      n8nFrameTimer = window.setTimeout(() => {
        if (generation !== n8nFrameGeneration) return;
        clearDetections();
        restoreLiveRemoteFeed();
      }, config.detectionTtlMs);
    }
  }, { once: true });

  candidate.addEventListener("error", () => {
    if (generation !== n8nFrameGeneration || config.cameraSource !== "remote") return;

    pendingN8nFrame = null;
    if (deferOverlay) {
      elements.canvas.classList.remove("video-feed--hidden");
      drawDetections();
    }

    if (isN8nFrameVisible()) {
      setStatus(elements.streamStatus, "Camera: n8n frame", "ok");
    } else if (isActiveStream() && elements.stream.naturalWidth > 0) {
      setStatus(elements.streamStatus, "Camera: remote live", "ok");
    } else {
      setStatus(elements.streamStatus, "Camera: n8n frame unavailable", "error");
    }
    console.warn("Could not load the n8n camera frame.");
  }, { once: true });

  candidate.src = imageUrl;
}

// Some Chromium builds do not emit a useful load event for a never-ending
// multipart MJPEG response. The intrinsic width becomes available after the
// first frame, so use it as a second signal that video is actually visible.
window.setInterval(() => {
  if (
    awaitingFreshFrame &&
    streamResetObserved &&
    isActiveStream() &&
    elements.stream.naturalWidth > 0 &&
    !elements.stream.complete &&
    remoteHealthAllowsDisplay()
  ) {
    markStreamLive();
  }
}, 500);

function stopHealthPolling() {
  healthPollGeneration += 1;
  healthRequestController?.abort();
  healthRequestController = null;
  window.clearTimeout(healthPollTimer);
}

function startHealthPolling() {
  stopHealthPolling();
  if (config.cameraSource !== "remote" || !config.healthUrl) return;
  void pollCameraHealth(healthPollGeneration);
}

async function pollCameraHealth(generation) {
  if (
    generation !== healthPollGeneration ||
    config.cameraSource !== "remote" ||
    !config.healthUrl
  ) return;

  const controller = new AbortController();
  healthRequestController = controller;
  const requestTimeout = window.setTimeout(
    () => controller.abort(),
    config.healthRequestTimeoutMs
  );

  try {
    const response = await fetch(config.healthUrl, {
      cache: "no-store",
      signal: controller.signal
    });
    if (generation !== healthPollGeneration) return;

    if (!response.ok) {
      cameraHealthState = false;
      awaitingFreshFrame = true;
      if (isN8nFrameVisible()) return;
      hideStaleVideo();
      const message = response.status === 503
        ? "Camera: unavailable"
        : `Camera: health error (${response.status})`;
      setStatus(elements.streamStatus, message, "error");
      return;
    }

    const health = await response.json();
    if (generation !== healthPollGeneration) return;
    if (inspectionResult.setCameraSession(health.camera?.sessionId)) clearDetections();
    const recovered = cameraHealthState === false;
    cameraHealthState = health.status === "ok";

    if (!cameraHealthState) {
      awaitingFreshFrame = true;
      if (isN8nFrameVisible()) return;
      hideStaleVideo();
      setStatus(elements.streamStatus, "Camera: unavailable", "error");
      return;
    }

    if (isN8nFrameVisible()) return;

    if (recovered) {
      connectStream();
    } else if (elements.stream.naturalWidth > 0 && !awaitingFreshFrame) {
      revealFreshVideo(elements.stream);
      setStatus(elements.streamStatus, "Camera: remote live", "ok");
      if (latestResult && isPhoneCameraSource()) drawDetections();
    } else {
      setStatus(elements.streamStatus, "Camera: ready", "busy");
    }
  } catch (error) {
    if (generation !== healthPollGeneration) return;
    // A failed health read can also be caused by CORS. Let the image's own
    // load/error signal remain authoritative instead of hiding a working feed.
    cameraHealthState = null;
    if (!isN8nFrameVisible() && elements.stream.naturalWidth === 0) {
      elements.placeholder.hidden = false;
      setStatus(elements.streamStatus, "Camera: health unknown", "busy");
    }
  } finally {
    window.clearTimeout(requestTimeout);
    if (healthRequestController === controller) healthRequestController = null;
    if (
      generation === healthPollGeneration &&
      config.cameraSource === "remote" &&
      config.healthUrl
    ) {
      healthPollTimer = window.setTimeout(
        () => pollCameraHealth(generation),
        config.healthPollIntervalMs
      );
    }
  }
}

function connectWebSocket() {
  window.clearTimeout(reconnectTimer);
  connectionGeneration += 1;
  const generation = connectionGeneration;
  clearDetections('Connecting to AI data; waiting for a new result');

  if (socket) {
    socket.onclose = null;
    socket.close();
  }

  setStatus(elements.socketStatus, "AI data: connecting", "busy");

  try {
    socket = new WebSocket(config.websocketUrl);
  } catch (error) {
    setStatus(elements.socketStatus, "AI data: invalid URL", "error");
    scheduleReconnect(generation);
    return;
  }

  socket.addEventListener("open", () => {
    if (generation === connectionGeneration) {
      // A transport reconnect is not a camera restart. Keep ordering state;
      // only a new producer sessionId may reset its frame sequence.
      setStatus(elements.socketStatus, "AI data: connected", "ok");
    }
  });

  socket.addEventListener("message", (event) => {
    if (generation !== connectionGeneration) return;

    try {
      const payload = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      const cameraMessage = parseCameraMessage(payload);

      if (cameraMessage?.kind === "source") {
        applyRemoteCameraSource(cameraMessage);
        setStatus(elements.socketStatus, "AI data: camera source received", "ok");
        return;
      }

      const hasDetectionData = payload?.type === "detections"
        || payload?.detections !== undefined
        || payload?.boxes !== undefined
        || payload?.bbox !== undefined
        || payload?.box !== undefined;
      if (cameraMessage?.kind === "frame" && !hasDetectionData) {
        if (config.cameraSource === "remote") {
          showN8nFrame(cameraMessage.imageUrl, {
            clearOverlayOnDisplay: true,
            returnToLive: true
          });
        }
        setStatus(elements.socketStatus, "AI data: frame received", "ok");
        return;
      }

      const parsed = parseDetectionPayload(payload);
      if (!parsed) return;
      if (!inspectionResult.accept(parsed)) {
        console.info("Ignored an out-of-order or previous-context detection result.");
        return;
      }

      latestResult = parsed;
      setSummary(inspectionResult.view().detectionsText);
      renderInspectionResult();
      setStatus(elements.socketStatus, "AI data: receiving", "ok");

      if (cameraMessage?.kind === "frame" && config.cameraSource === "remote") {
        showN8nFrame(cameraMessage.imageUrl, { deferOverlay: true });
      } else {
        if (isN8nFrameVisible() || pendingN8nFrame) restoreLiveRemoteFeed();
        drawDetections();
      }

      window.clearTimeout(staleTimer);
      staleTimer = window.setTimeout(() => {
        clearDetections();
        if (isN8nFrameVisible() || pendingN8nFrame) restoreLiveRemoteFeed();
      }, config.detectionTtlMs);
    } catch (error) {
      console.warn("Ignored invalid detection message:", error);
      clearDetections("Invalid AI message; waiting for a valid result");
      setStatus(elements.socketStatus, "AI data: invalid message", "error");
    }
  });

  socket.addEventListener("error", () => {
    if (generation === connectionGeneration) {
      clearDetections("AI connection lost");
      setStatus(elements.socketStatus, "AI data: connection error", "error");
    }
  });

  socket.addEventListener("close", () => {
    if (generation !== connectionGeneration) return;
    clearDetections("AI connection lost");
    setStatus(elements.socketStatus, "AI data: reconnecting", "busy");
    scheduleReconnect(generation);
  });
}

function scheduleReconnect(generation) {
  window.clearTimeout(reconnectTimer);
  reconnectTimer = window.setTimeout(() => {
    if (generation === connectionGeneration) connectWebSocket();
  }, config.reconnectDelayMs);
}

function setSummary(text) {
  elements.summary.textContent = text;
  activeXrController?.setSummaryText?.(text);
}

function renderInspectionResult() {
  const view = inspectionResult.view();
  const fields = [[elements.resultBadge, view.badge], [elements.resultHistory, view.historyText],
    [elements.resultTime, view.timeText], [elements.resultAge, [view.ageText, view.freshnessText].filter(Boolean).join(' - ')],
    [elements.resultReason, view.reasonText], [elements.resultScope, view.scopeText],
    [elements.resultDetails, [view.dateText, view.reasonCode, view.backendText, view.frameText, view.suggestionText].filter(Boolean).join(' | ')]];
  for (const [element, text] of fields) {
    if (element.textContent !== text) element.textContent = text;
  }
  elements.resultPanel.dataset.tone = view.tone;
  elements.resultTime.dateTime = view.dateTime;
  activeXrController?.setInspectionResult?.(view);
}

function clearDetections(reason) {
  latestResult = null;
  inspectionResult.invalidate(reason);
  setSummary(inspectionResult.view().detectionsText);
  renderInspectionResult();
  drawDetections();
}

function drawDetections() {
  const rect = elements.stage.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  elements.canvas.width = Math.max(1, Math.round(rect.width * dpr));
  elements.canvas.height = Math.max(1, Math.round(rect.height * dpr));

  const context = elements.canvas.getContext("2d");
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, rect.width, rect.height);
  drawDetectionBoxes(context, { width: rect.width, height: rect.height }, activeMediaDimensions());
}

// The DOM overlay and VR texture each map boxes using their own viewport.
function drawDetectionBoxes(context, viewport, mediaDimensions) {
  if (!latestResult) return;
  const overlaySource = latestResult.source ?? {
    width: mediaDimensions.width || viewport.width,
    height: mediaDimensions.height || viewport.height
  };
  let displaySource = overlaySource;
  if (isPhoneCameraSource() && mediaDimensions.width > 0 && mediaDimensions.height > 0) {
    const displayedAspect = mediaDimensions.width / mediaDimensions.height;
    const detectedAspect = overlaySource.width / overlaySource.height;
    // A result for a different orientation or crop cannot be placed on this feed.
    if (Math.abs(detectedAspect / displayedAspect - 1) > 0.01) return;
    displaySource = mediaDimensions;
  }

  for (const detection of latestResult.detections) {
    const displayBox = mapBoxToDisplay(detection, overlaySource, viewport, cameraFit, displaySource);

    context.strokeStyle = detection.color;
    context.fillStyle = detection.color;
    context.lineWidth = Math.max(3, Math.min(viewport.width, viewport.height) / 180);
    context.strokeRect(displayBox.x, displayBox.y, displayBox.width, displayBox.height);

    const confidence = detection.confidence === null
      ? ""
      : ` ${Math.round(detection.confidence * 100)}%`;
    const label = `${detection.label}${confidence}`;
    context.font = "700 15px system-ui, sans-serif";
    const textWidth = context.measureText(label).width;
    const labelY = Math.max(0, displayBox.y - 28);
    context.fillRect(displayBox.x, labelY, textWidth + 18, 28);
    context.fillStyle = "#07110f";
    context.fillText(label, displayBox.x + 9, labelY + 19);
  }
}

// Fixed resolution for the VR screen texture. It must NOT track the 2D
// detection-overlay canvas's live (dpr-scaled, layout-dependent) size:
// resizing a <canvas> that a three.js CanvasTexture is actively reading
// from mid-session spams `glCopySubTextureCHROMIUM: Offset overflows
// texture dimensions` GL errors every frame (confirmed while testing
// this mode against a WebXR emulator).
const highDetailVr = viewParams.get("vr") === "1080";
const VR_CANVAS_WIDTH = highDetailVr ? 1920 : 1280;
const VR_CANVAS_HEIGHT = highDetailVr ? 1080 : 720;

function compositeVrFrame() {
  // DOM intervals may pause in WebXR. Refresh age/freshness from the XR loop.
  if (Date.now() - lastResultRenderAt >= 1000) {
    renderInspectionResult();
    lastResultRenderAt = Date.now();
  }
  const context = elements.vrCompositeCanvas.getContext("2d");
  const media = activeMediaElement();
  const mediaDimensions = activeMediaDimensions();
  const viewport = { width: VR_CANVAS_WIDTH, height: VR_CANVAS_HEIGHT };

  if (mediaDimensions.width > 0 && mediaDimensions.height > 0 && !media.classList.contains("video-feed--hidden")) {
    context.fillStyle = "#e3edfb";
    context.fillRect(0, 0, VR_CANVAS_WIDTH, VR_CANVAS_HEIGHT);
    const fitImage = cameraFit === "contain" ? getContainedImageRect : getCoveredImageRect;
    const destRect = fitImage(viewport, mediaDimensions);
    context.drawImage(media, destRect.x, destRect.y, destRect.width, destRect.height);
    drawDetectionBoxes(context, viewport, mediaDimensions);
  } else {
    drawVrPlaceholder(context);
  }
}

// Light-blue "waiting for camera" card shown on the VR screen until a frame
// is available (mirrors the dashed camera placeholder of the 2D/AR HUD).
function vrRoundRect(context, x, y, w, h, r) {
  context.moveTo(x + r, y);
  context.arcTo(x + w, y, x + w, y + h, r);
  context.arcTo(x + w, y + h, x, y + h, r);
  context.arcTo(x, y + h, x, y, r);
  context.arcTo(x, y, x + w, y, r);
  context.closePath();
}

function drawVrPlaceholder(context) {
  context.fillStyle = "#e3edfb";
  context.fillRect(0, 0, VR_CANVAS_WIDTH, VR_CANVAS_HEIGHT);

  context.save();
  context.setLineDash([14, 10]);
  context.lineWidth = 3;
  context.strokeStyle = "rgba(60, 100, 165, 0.5)";
  context.beginPath();
  vrRoundRect(context, 28, 28, VR_CANVAS_WIDTH - 56, VR_CANVAS_HEIGHT - 56, 28);
  context.stroke();
  context.restore();

  // camera glyph
  const cx = VR_CANVAS_WIDTH / 2;
  const cy = VR_CANVAS_HEIGHT / 2 - 70;
  context.save();
  context.strokeStyle = "#1c3a6b";
  context.lineWidth = 9;
  context.lineJoin = "round";
  context.beginPath();
  vrRoundRect(context, cx - 80, cy - 46, 160, 110, 16);
  context.stroke();
  context.beginPath();
  context.arc(cx, cy + 9, 30, 0, Math.PI * 2);
  context.stroke();
  context.restore();

  context.textAlign = "center";
  context.fillStyle = "#14284b";
  context.font = "700 44px system-ui, sans-serif";
  context.fillText("Waiting for camera", cx, cy + 150);
  context.fillStyle = "#3d5a85";
  context.font = "500 27px system-ui, sans-serif";
  const message = elements.placeholderMessage.textContent || "Link a camera to start live inspection";
  context.fillText(message.length > 70 ? `${message.slice(0, 69)}…` : message, cx, cy + 200);
  context.textAlign = "start";
}

function isPhoneCameraSource() {
  if (config.cameraSource !== "remote") return false;
  try {
    const stream = new URL(config.streamUrl, window.location.href);
    return stream.origin === window.location.origin && stream.pathname === "/phone-camera/stream.mjpg";
  } catch { return false; }
}

const phoneCameraControls = createPhoneCameraControls({
  isActive: isPhoneCameraSource,
  getCode: () => elements.phoneControlCode.value,
  onState(state) {
    const wasChanging = phoneZoomChanging;
    phoneZoomChanging = state.active && (state.status === "pending" || (wasChanging && !state.available));
    if (phoneZoomChanging && !wasChanging) {
      stopN8nFrame();
      stopRemoteStream();
      hideStaleVideo("Waiting for a fresh frame after phone camera zoom…");
    } else if (wasChanging && !phoneZoomChanging && state.active) {
      connectStream();
    }
    const enabled = state.active && state.available && state.supported && state.authorized && !state.busy && state.status !== "pending";
    const value = Number.isFinite(state.value) ? `${state.value.toFixed(2)}×` : "Camera";
    const message = !state.active ? "Select the iPhone feed to control its camera." :
      state.status === "pending" ? "Waiting for the iPhone to confirm camera zoom…" :
      !state.available ? "Waiting for the iPhone camera." :
      !state.supported ? "This phone/browser does not expose camera zoom control." :
      !state.authorized ? "Enter the phone pairing code below to enable camera controls." :
      state.error ? `Camera zoom error: ${state.error}` : `Phone camera ${value} (${state.min}–${state.max}×)`;
    elements.zoomReset.textContent = value;
    elements.zoomReset.setAttribute("aria-label", `Reset phone camera zoom (${value})`);
    elements.zoomOut.disabled = !enabled || state.value <= state.min;
    elements.zoomIn.disabled = !enabled || state.value >= state.max;
    elements.zoomReset.disabled = !enabled;
    elements.zoomFeedback.textContent = message;
    activeXrController?.setZoomText?.(message);
  }
});
elements.zoomOut.addEventListener("click", () => void phoneCameraControls.send("out"));
elements.zoomIn.addEventListener("click", () => void phoneCameraControls.send("in"));
elements.zoomReset.addEventListener("click", () => void phoneCameraControls.send("reset"));
elements.phoneControlCode.addEventListener("input", () => phoneCameraControls.render());
const cameraControlTimer = window.setInterval(() => void phoneCameraControls.refresh(), 250);

function stopVrRenderLoop() {
  if (vrRenderLoopHandle !== null) {
    window.cancelAnimationFrame(vrRenderLoopHandle);
    vrRenderLoopHandle = null;
  }
}

function startVrRenderLoop() {
  stopVrRenderLoop();
  const tick = () => {
    compositeVrFrame();
    vrRenderLoopHandle = window.requestAnimationFrame(tick);
  };
  tick();
}

function setModeButtonsState(mode) {
  for (const button of elements.modeButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  }
  elements.fullscreenButton.disabled = mode !== VIEW_MODES.FLAT;
  phoneCameraControls.render();
}

async function exitCurrentXrMode() {
  stopVrRenderLoop();
  document.documentElement.classList.remove("xr-ar-active");
  if (activeControllerShortcuts) {
    activeControllerShortcuts.stop();
    activeControllerShortcuts = null;
  }
  const controller = activeXrController;
  activeXrController = null;
  if (controller) controller.stop();
}

async function enterViewMode(targetMode) {
  if (targetMode === currentViewMode) return;

  await exitCurrentXrMode();
  currentViewMode = VIEW_MODES.FLAT;
  setModeButtonsState(VIEW_MODES.FLAT);

  if (targetMode === VIEW_MODES.FLAT) return;

  const contextError = xrContextError(targetMode);
  if (contextError) {
    setStatus(elements.streamStatus, contextError, "error");
    return;
  }

  if (targetMode === VIEW_MODES.AR) {
    if (!(await isImmersiveArSupported())) {
      setStatus(elements.streamStatus, "AR passthrough is not supported on this browser/device.", "error");
      return;
    }
    try {
      activeXrController = await startArPassthrough({
        overlayRoot: elements.appShell,
        onEnd: () => { void enterViewMode(VIEW_MODES.FLAT); }
      });
      document.documentElement.classList.add("xr-ar-active");
      activeControllerShortcuts = startControllerShortcuts(activeXrController.session);
      currentViewMode = VIEW_MODES.AR;
      setModeButtonsState(VIEW_MODES.AR);
    } catch (error) {
      console.warn("Could not start AR passthrough:", error);
      setStatus(elements.streamStatus, `Could not start AR passthrough: ${describeXrStartError(error).text}`, "error");
    }
    return;
  }

  if (targetMode === VIEW_MODES.VR) {
    if (!(await isImmersiveVrSupported())) {
      setStatus(elements.streamStatus, "VR cinema mode is not supported on this browser/device.", "error");
      return;
    }
    try {
      elements.vrCompositeCanvas.width = VR_CANVAS_WIDTH;
      elements.vrCompositeCanvas.height = VR_CANVAS_HEIGHT;
      compositeVrFrame();
      activeXrController = await startVrCinema({
        compositeCanvasId: elements.vrCompositeCanvas.id,
        onFrame: compositeVrFrame,
        onEnd: () => { void enterViewMode(VIEW_MODES.FLAT); }
      });
      startVrRenderLoop();
      syncXrHud();
      activeControllerShortcuts = startControllerShortcuts(activeXrController.session);
      currentViewMode = VIEW_MODES.VR;
      setModeButtonsState(VIEW_MODES.VR);
    } catch (error) {
      console.warn("Could not start VR cinema mode:", error);
      setStatus(elements.streamStatus, `Could not start VR cinema: ${describeXrStartError(error).text}`, "error");
    }
  }
}

for (const button of elements.modeButtons) {
  button.addEventListener("click", () => {
    void enterViewMode(button.dataset.mode);
  });
}

// Fetch A-Frame before the first VR cinema tap, so that tap still counts as
// a user gesture by the time the session is requested.
void isImmersiveVrSupported()
  .then((supported) => (supported ? preloadVrCinema() : undefined))
  .catch((error) => console.warn("Could not preload VR cinema:", error));

elements.promptForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const prompt = elements.promptInput.value.trim();
  if (!prompt) return;

  elements.promptSubmit.disabled = true;
  elements.promptFeedback.className = "feedback";
  elements.promptFeedback.textContent = "Updating detection target…";

  try {
    await sendPrompt({
      url: config.promptUrl,
      prompt,
      timeoutMs: config.promptTimeoutMs
    });
    inspectionResult.setTarget(prompt);
    clearDetections();

    elements.promptFeedback.className = "feedback feedback--ok";
    elements.promptFeedback.textContent = `Detection target updated to “${prompt}”.`;
  } catch (error) {
    elements.promptFeedback.className = "feedback feedback--error";
    elements.promptFeedback.textContent = error.name === "AbortError"
      ? "Could not update n8n: request timed out."
      : `Could not update n8n: ${error.message}`;
  } finally {
    elements.promptSubmit.disabled = false;
  }
});

// `accepted: false` from the control unit is a valid, non-error response
// (wrong mode, or the unit is mid-cycle) — surfaced as feedback rather
// than treated as a thrown error like a network failure or timeout.
async function runServoAction(trigger, action, describeSuccess) {
  if (trigger.disabled) return null;
  const wasDisabled = trigger.disabled;
  trigger.disabled = true;
  elements.servoFeedback.className = "feedback";
  elements.servoFeedback.textContent = "Sending…";
  mirrorServoFeedbackToVr();

  try {
    const result = await action();
    renderControlFeedback(result, describeSuccess);
    return result;
  } catch (error) {
    elements.servoFeedback.className = "feedback feedback--error";
    elements.servoFeedback.textContent = error.name === "AbortError"
      ? "Control unit request timed out."
      : `Control unit error: ${error.message}`;
    return null;
  } finally {
    trigger.disabled = wasDisabled;
    mirrorServoFeedbackToVr();
  }
}

function renderControlFeedback(result, describeSuccess) {
  const { state, text } = controlFeedback(result, describeSuccess);
  elements.servoFeedback.className = `feedback${state === "idle" ? "" : ` feedback--${state}`}`;
  elements.servoFeedback.textContent = text;
}

async function setServoMode(mode) {
  const trigger = mode === "auto" ? elements.servoModeAuto : elements.servoModeManual;
  const result = await runServoAction(
    trigger,
    () => setMode({ url: config.modeUrl, mode, timeoutMs: config.servoRequestTimeoutMs }),
    (res) => `Mode set to ${res.mode ?? mode}.`
  );
  if (result?.accepted) {
    elements.servoModeAuto.setAttribute("aria-pressed", String(mode === "auto"));
    elements.servoModeManual.setAttribute("aria-pressed", String(mode === "manual"));
  }
}

// VR cinema has no DOM buttons to read feedback from, so every controller
// action is mirrored onto the floating status line in the scene.
function mirrorServoFeedbackToVr() {
  activeXrController?.setServoStatusText?.(elements.servoFeedback.textContent);
}

function syncAngleUi(angle) {
  elements.servoAngle.value = String(angle);
  elements.servoAngleValue.textContent = String(angle);
}

// Thumbstick jogs can arrive faster than the ESP32 answers, so keep only the
// newest requested angle and send the next one when the previous settles.
async function pushControllerAngle(angle) {
  pendingControllerAngle = angle;
  if (controllerAngleSending) return;

  controllerAngleSending = true;
  try {
    while (pendingControllerAngle !== null) {
      const next = pendingControllerAngle;
      pendingControllerAngle = null;
      try {
        const result = await setServoAngle({
          url: config.servoUrl,
          angle: next,
          timeoutMs: config.servoRequestTimeoutMs
        });
        renderControlFeedback(result, () => `Servo angle command accepted: ${next}°.`);
      } catch (error) {
        elements.servoFeedback.className = "feedback feedback--error";
        elements.servoFeedback.textContent = error.name === "AbortError"
          ? "Control unit request timed out."
          : `Control unit error: ${error.message}`;
        pendingControllerAngle = null;
        break;
      }
      mirrorServoFeedbackToVr();
    }
  } finally {
    controllerAngleSending = false;
    mirrorServoFeedbackToVr();
  }
}

async function handleControllerAction(action) {
  // Do not race a mode change with a sweep or another controller command.
  if (controllerActionBusy || controllerAngleSending) {
    elements.servoFeedback.textContent = "Wait for the current control request to finish, then press again.";
    mirrorServoFeedbackToVr();
    return;
  }
  controllerActionBusy = true;
  try {
    if (action === "reject" || action === "pass") {
      await runServoAction(
        controllerTrigger,
        () => sendVerdict({
          servoUrl: config.servoUrl,
          action,
          timeoutMs: config.servoRequestTimeoutMs
        }),
        (res) => (action === "reject" ? `Marked as ${res.status ?? "reject"}.` : "Marked as pass.")
      );
    } else if (action === "sweep") {
      await runServoAction(
        controllerTrigger,
        () => runSweep({ url: config.servoUrl, timeoutMs: config.servoRequestTimeoutMs }),
        () => "Sweep command accepted."
      );
    } else if (action === "manual" || action === "auto") {
      await setServoMode(action);
    }
  } finally {
    controllerActionBusy = false;
    mirrorServoFeedbackToVr();
  }
}

function startControllerShortcuts(session) {
  if (!session) {
    console.warn("No WebXR session available, controller shortcuts are disabled.");
    return null;
  }

  const conveyor = createConveyorSender({
    servoUrl: config.servoUrl,
    onError: () => {
      elements.servoFeedback.textContent = "Conveyor connection lost. Release the stick before retrying.";
      mirrorServoFeedbackToVr();
    }
  });
  return attachXrControllerShortcuts({
    session,
    shortcuts: config.controllerShortcuts,
    initialAngle: controllerAngle,
    onCameraZoom: action => { void phoneCameraControls.send(action); },
    onConveyor: (direction) => conveyor.setDirection(direction),
    onStop: () => conveyor.stop(),
    onAngle: (angle) => {
      if (controllerActionBusy) {
        activeControllerShortcuts?.setAngle?.(controllerAngle);
        return;
      }
      controllerAngle = angle;
      syncAngleUi(angle);
      void pushControllerAngle(angle);
    },
    onAction: (action) => {
      void handleControllerAction(action);
    },
    onDebug: xrDebugEnabled
      ? (text) => {
          console.info(`[xr-controller] ${text}`);
          if (elements.controllerInput) {
            elements.controllerInput.hidden = false;
            elements.controllerInput.textContent = `Input: ${text}`;
          }
          activeXrController?.setControllerInputText?.(`Input: ${text}`);
        }
      : null
  });
}

elements.servoModeAuto.addEventListener("click", () => void setServoMode("auto"));
elements.servoModeManual.addEventListener("click", () => void setServoMode("manual"));

elements.servoAngle.addEventListener("input", () => {
  elements.servoAngleValue.textContent = elements.servoAngle.value;
});

elements.servoAngle.addEventListener("change", () => {
  const angle = Number(elements.servoAngle.value);
  controllerAngle = clampAngle(angle);
  activeControllerShortcuts?.setAngle?.(controllerAngle);
  void runServoAction(
    elements.servoAngle,
    () => setServoAngle({ url: config.servoUrl, angle, timeoutMs: config.servoRequestTimeoutMs }),
    () => `Servo set to ${angle}°.`
  );
});

elements.servoSweep.addEventListener("click", () => {
  void runServoAction(
    elements.servoSweep,
    () => runSweep({ url: config.servoUrl, timeoutMs: config.servoRequestTimeoutMs }),
    () => "Sweep triggered."
  );
});

elements.servoPass.addEventListener("click", () => {
  void runServoAction(
    elements.servoPass,
    () => sendVerdict({ servoUrl: config.servoUrl, action: "pass", timeoutMs: config.servoRequestTimeoutMs }),
    () => "Marked as pass."
  );
});

elements.servoReject.addEventListener("click", () => {
  void runServoAction(
    elements.servoReject,
    () => sendVerdict({ servoUrl: config.servoUrl, action: "reject", timeoutMs: config.servoRequestTimeoutMs }),
    (res) => `Marked as ${res.status ?? "reject"}.`
  );
});

elements.settingsForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const previousCameraSource = config.cameraSource;
  const previousWebsocketUrl = config.websocketUrl;
  const previousStreamUrl = config.streamUrl;
  const previousHealthUrl = config.healthUrl;
  config = {
    ...config,
    cameraSource: ["remote", "webrtc"].includes(elements.cameraSource.value) ? elements.cameraSource.value : "local",
    streamUrl: elements.streamUrl.value.trim(),
    healthUrl: elements.healthUrl.value.trim(),
    websocketUrl: elements.websocketUrl.value.trim(),
    promptUrl: elements.promptUrl.value.trim(),
    servoUrl: elements.servoUrl.value.trim(),
    modeUrl: elements.modeUrl.value.trim()
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  if (
    config.cameraSource !== previousCameraSource ||
    config.websocketUrl !== previousWebsocketUrl ||
    config.streamUrl !== previousStreamUrl || config.healthUrl !== previousHealthUrl
  ) inspectionResult.resetContext(config.cameraSource);
  clearDetections();
  connectCamera();
  connectWebSocket();
});

elements.resetSettings.addEventListener("click", () => {
  localStorage.removeItem(STORAGE_KEY);
  config = loadConfig();
  populateSettings();
  inspectionResult.resetContext(config.cameraSource);
  clearDetections();
  connectCamera();
  connectWebSocket();
});

elements.fullscreenButton.addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      // Fullscreen the whole app shell (not just the video stage) so the
      // prompt panel and status HUD stay in the DOM subtree and can float
      // over the camera feed instead of disappearing.
      await elements.appShell.requestFullscreen();
    }
  } catch (error) {
    console.warn("Fullscreen is unavailable:", error);
  }
});

document.addEventListener("fullscreenchange", () => {
  const isFullscreen = document.fullscreenElement === elements.appShell;
  elements.fullscreenButton.textContent = isFullscreen ? "Exit fullscreen" : "Fullscreen";

  // Fold the prompt form into the same floating bar as the detection
  // summary/mode buttons instead of leaving it as a second, separate
  // floating card — merging the two was cluttering the fullscreen view.
  if (isFullscreen && currentViewMode === VIEW_MODES.FLAT) {
    elements.viewerToolbar.appendChild(elements.promptForm);
    elements.promptForm.classList.add("prompt-form--docked");
  } else if (!isFullscreen && elements.promptForm.classList.contains("prompt-form--docked")) {
    promptFormHome.parent.insertBefore(elements.promptForm, promptFormHome.nextSibling);
    elements.promptForm.classList.remove("prompt-form--docked");
  }

  drawDetections();
});

if ("ResizeObserver" in window) {
  new ResizeObserver(drawDetections).observe(elements.stage);
} else {
  window.addEventListener("resize", drawDetections);
}

const resultAgeTimer = window.setInterval(renderInspectionResult, 1000);

window.addEventListener("pagehide", () => {
  window.clearInterval(resultAgeTimer);
  window.clearInterval(cameraControlTimer);
  phoneCameraControls.stop();
  elements.phoneControlCode.value = "";
  connectionGeneration += 1;
  socket?.close();
  stopLocalWebcam();
  stopRemoteStream();
  stopHealthPolling();
  stopWebRtc();
});

populateSettings();
phoneCameraControls.render();
void phoneCameraControls.refresh();
connectCamera();
connectWebSocket();
void installXrEmulatorIfRequested();
