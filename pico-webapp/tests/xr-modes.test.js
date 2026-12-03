import { test } from "node:test";
import assert from "node:assert/strict";
import {
  VIEW_MODES,
  isViewMode,
  xrContextError,
  isSessionModeSupported,
  isImmersiveArSupported,
  isImmersiveVrSupported,
  describeXrStartError
} from "../js/xr-modes.js";

test("recognizes only the three declared view modes", () => {
  assert.equal(isViewMode(VIEW_MODES.FLAT), true);
  assert.equal(isViewMode(VIEW_MODES.AR), true);
  assert.equal(isViewMode(VIEW_MODES.VR), true);
  assert.equal(isViewMode("immersive-ar"), false);
  assert.equal(isViewMode(undefined), false);
});

test("insecure immersive modes identify HTTPS as the missing requirement", () => {
  assert.match(xrContextError(VIEW_MODES.VR, false), /VR cinema requires HTTPS/);
  assert.match(xrContextError(VIEW_MODES.AR, false), /AR passthrough requires HTTPS/);
  assert.equal(xrContextError(VIEW_MODES.FLAT, false), null);
  assert.equal(xrContextError(VIEW_MODES.VR, true), null);
});

test("reports unsupported when navigator.xr is missing", async () => {
  assert.equal(await isSessionModeSupported("immersive-ar", undefined), false);
});

test("reports unsupported when isSessionSupported is not a function", async () => {
  assert.equal(await isSessionModeSupported("immersive-ar", {}), false);
});

test("forwards the session mode to navigator.xr.isSessionSupported", async () => {
  const requestedModes = [];
  const xr = {
    isSessionSupported: async (mode) => {
      requestedModes.push(mode);
      return mode === "immersive-ar";
    }
  };

  assert.equal(await isImmersiveArSupported(xr), true);
  assert.equal(await isImmersiveVrSupported(xr), false);
  assert.deepEqual(requestedModes, ["immersive-ar", "immersive-vr"]);
});

test("treats a rejected support check as unsupported instead of throwing", async () => {
  const xr = { isSessionSupported: async () => { throw new Error("boom"); } };
  assert.equal(await isSessionModeSupported("immersive-vr", xr), false);
});

test("describes the browser error that A-Frame wraps as the cause", () => {
  const cause = new DOMException("There is already an active, immersive XRSession.", "InvalidStateError");
  const wrapped = new Error("Failed to enter VR mode (`requestSession`)", { cause });
  const described = describeXrStartError(wrapped);
  assert.equal(described.name, "InvalidStateError");
  assert.equal(described.text, "InvalidStateError: There is already an active, immersive XRSession.");
  assert.match(described.hint, /Close the PICO browser/);
});

test("describes an unwrapped DOMException from a direct requestSession call", () => {
  const described = describeXrStartError(new DOMException("The requested session requires user activation.", "SecurityError"));
  assert.equal(described.text, "SecurityError: The requested session requires user activation.");
  assert.match(described.hint, /Try again/);
});

test("keeps plain errors as their message with no hint", () => {
  const described = describeXrStartError(new Error("Could not load A-Frame from the CDN. Is this device online?"));
  assert.equal(described.name, "");
  assert.equal(described.text, "Could not load A-Frame from the CDN. Is this device online?");
  assert.equal(described.hint, "");
  assert.equal(describeXrStartError(undefined).text, "unknown error");
});
