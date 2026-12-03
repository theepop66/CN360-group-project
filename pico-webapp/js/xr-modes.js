// Pure helpers for the three HUD view modes: a normal 2D page, a WebXR
// "immersive-ar" passthrough session, and a WebXR "immersive-vr" cinema
// session. Kept dependency-free so it can be unit tested with node --test,
// unlike the WebXR session code in ar-passthrough.js/vr-cinema.js which
// needs a real browser.

export const VIEW_MODES = Object.freeze({
  FLAT: "flat",
  AR: "ar",
  VR: "vr"
});

export function isViewMode(value) {
  return value === VIEW_MODES.FLAT || value === VIEW_MODES.AR || value === VIEW_MODES.VR;
}

export function xrContextError(viewMode, secureContext = globalThis.isSecureContext) {
  if (viewMode === VIEW_MODES.FLAT || secureContext !== false) return null;
  const label = viewMode === VIEW_MODES.AR ? "AR passthrough" : "VR cinema";
  return `${label} requires HTTPS. Open the HTTPS HUD on port 8443 on your headset.`;
}

export async function isSessionModeSupported(sessionMode, xr = globalThis.navigator?.xr) {
  if (!xr?.isSessionSupported) return false;
  try {
    return await xr.isSessionSupported(sessionMode);
  } catch {
    return false;
  }
}

export function isImmersiveArSupported(xr = globalThis.navigator?.xr) {
  return isSessionModeSupported("immersive-ar", xr);
}

export function isImmersiveVrSupported(xr = globalThis.navigator?.xr) {
  return isSessionModeSupported("immersive-vr", xr);
}

// What to do about each way the browser can refuse requestSession().
const XR_START_HINTS = Object.freeze({
  SecurityError: "The tap had expired before VR was requested. Tap Try again.",
  InvalidStateError: "Another VR session is still open. Close the PICO browser completely (or restart the headset), then try again.",
  NotAllowedError: "The browser blocked VR for this site. Reset this site's permissions in the PICO browser, reload and try again.",
  NotSupportedError: "The headset rejected the VR settings this page asked for (floor-level tracking)."
});

// A-Frame reports every refused session as "Failed to enter VR mode
// (`requestSession`)" and keeps the browser's real DOMException as `cause`.
// Surface that one, since its name is what tells the causes apart.
export function describeXrStartError(error) {
  const cause = error?.cause ?? error;
  const name = typeof cause?.name === "string" && cause.name !== "Error" ? cause.name : "";
  const message = cause?.message || error?.message || "unknown error";
  return {
    name,
    text: name ? `${name}: ${message}` : message,
    hint: XR_START_HINTS[name] ?? ""
  };
}
