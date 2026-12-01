import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHandler } from "../tools/hud-server.mjs";

// app.js and index.html drive the DOM, so node --test cannot import them and a
// stale copy of either file passes every behavioural test. PR #43 committed
// such a copy and silently removed the left-stick conveyor control from main.
// These checks read the shipped files as text and fail if any link between the
// controller stick and the ESP32 conveyor request is cut.
const read = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8");
const app = read("../js/app.js");
const html = read("../index.html");

const LOST = "The left-stick conveyor control is missing from pico-webapp. " +
  "A stale copy of app.js or index.html was probably committed over it " +
  "(this is how PR #43 removed it). Restore the wiring from main.";

// Text of the first `name({ ... })` call, with balanced braces.
function callBlock(source, name) {
  const start = source.indexOf(`${name}({`);
  if (start < 0) return null;
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  return null;
}

test("app.js creates the conveyor sender from the servo URL", () => {
  assert.match(app, /import\s*\{[^}]*\bcreateConveyorSender\b[^}]*\}\s*from\s*["']\.\/conveyor\.js["']/, LOST);
  const sender = callBlock(app, "createConveyorSender");
  assert.ok(sender, LOST);
  assert.match(sender, /\bservoUrl\s*:\s*config\.servoUrl\b/, LOST);
});

test("the left stick drives the conveyor and ending the XR session stops it", () => {
  const name = app.match(/\b(?:const|let)\s+(\w+)\s*=\s*createConveyorSender\(/)?.[1];
  assert.ok(name, LOST);
  const shortcuts = callBlock(app, "attachXrControllerShortcuts");
  assert.ok(shortcuts, LOST);
  assert.match(shortcuts, new RegExp(`\\bonConveyor\\s*:[^,]*\\b${name}\\.setDirection\\(`), LOST);
  assert.match(shortcuts, new RegExp(`\\bonStop\\s*:[^,]*\\b${name}\\.stop\\(`), LOST);
});

test("both AR passthrough and VR cinema start the controller shortcuts", () => {
  const starts = app.match(/activeControllerShortcuts\s*=\s*startControllerShortcuts\(/g) ?? [];
  assert.ok(starts.length >= 2, "Controller shortcuts, and with them the conveyor, must start in AR and in VR cinema.");
});

test("the HUD page loads app.js as a module", () => {
  assert.match(html, /<script[^>]*\btype="module"[^>]*\bsrc="\.\/js\/app\.js(?:\?[^"]*)?"/, LOST);
});

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function send(base, pathname, { method = "GET", body = "" } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(base, {
      path: pathname,
      method,
      headers: body ? { "content-type": "application/json" } : {}
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("the HUD proxy forwards the conveyor lease and command routes unchanged", async (t) => {
  const received = [];
  const upstream = await listen(t, (req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      received.push({ method: req.method, url: req.url, body, type: req.headers["content-type"] });
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"lease":7}');
    });
  });
  const root = await mkdtemp(path.join(tmpdir(), "cn360-conveyor-wiring-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "index.html"), "<h1>VisionQC</h1>");
  const base = await listen(t, createHandler({ root, controlUnit: upstream }));

  const lease = await send(base, "/esp/conveyor/lease");
  assert.equal(lease.status, 200);
  assert.deepEqual(JSON.parse(lease.body), { lease: 7 });

  const command = '{"direction":1,"controller_session":"boot","sequence":2,"lease":7}';
  const moved = await send(base, "/esp/conveyor", { method: "POST", body: command });
  assert.equal(moved.status, 200);
  assert.deepEqual(JSON.parse(moved.body), { lease: 7 });

  assert.deepEqual(received, [
    { method: "GET", url: "/conveyor/lease", body: "", type: undefined },
    { method: "POST", url: "/conveyor", body: command, type: "application/json" }
  ]);
});
