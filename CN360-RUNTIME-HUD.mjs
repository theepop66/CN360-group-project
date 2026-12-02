import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const PROMPT_PATH = '/n8n/webhook/detection-prompt';
const MAX_BODY_BYTES = 16 * 1024;

function reply(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function runtimeConfigScript(original) {
  return original + `
// Local runtime connection; served without changing the main checkout.
(() => {
  const promptUrl = window.location.origin + '${PROMPT_PATH}';
  window.HUD_CONFIG = Object.freeze({ ...window.HUD_CONFIG, n8nPromptWebhookUrl: promptUrl });
  try {
    const key = 'cn360-hud-connections';
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    if (saved.promptUrl) {
      const previous = new URL(saved.promptUrl, window.location.origin);
      const localHosts = ['n8n.local', 'localhost', '127.0.0.1', '172.20.10.3', '172.20.10.4', window.location.hostname];
      if (localHosts.includes(previous.hostname) &&
          ['/webhook/detection-prompt', '${PROMPT_PATH}'].includes(previous.pathname)) {
        saved.promptUrl = promptUrl;
        localStorage.setItem(key, JSON.stringify(saved));
      }
    }
  } catch { /* The HUD handles corrupt or unavailable browser storage. */ }
})();
`;
}

export const PROMPT_CLIENT_SOURCE = `
export async function sendPrompt({ fetchImpl = fetch, url, prompt, timeoutMs = 8000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt }), signal: controller.signal
    });
    const body = await response.clone().json().catch(() => null);
    if (!response.ok) throw new Error(body?.error || body?.reason || body?.message || ('n8n returned HTTP ' + response.status));
    if (body?.status !== 'updated') throw new Error('n8n did not confirm the prompt update. Check the Prompt Capture workflow.');
    return response;
  } finally { clearTimeout(timer); }
}
`;

export function createPromptProxy({ n8nOrigin = 'http://127.0.0.1:5678', fetchImpl = fetch, timeoutMs = 6000 } = {}) {
  const origin = new URL(n8nOrigin);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password ||
      origin.pathname !== '/' || origin.search || origin.hash) throw new Error('Use an n8n HTTP(S) origin without a path or credentials.');
  return async function proxy(req, res) {
    const health = req.url === '/n8n/health';
    if (!health && req.url !== PROMPT_PATH) return false;
    const method = health ? 'GET' : 'POST';
    if (req.method !== method) { reply(res, 405, { error: method + ' required' }); return true; }
    const requestOrigin = (req.socket.encrypted ? 'https://' : 'http://') + req.headers.host;
    if (req.headers.origin && req.headers.origin !== requestOrigin) {
      reply(res, 403, { error: 'Open the HUD and submit the prompt from the same address.' }); return true;
    }
    try {
      let body;
      if (!health) {
        if (!(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
          reply(res, 415, { error: 'A JSON prompt is required.' }); return true;
        }
        const chunks = []; let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) { reply(res, 413, { error: 'Prompt request is too large.' }); return true; }
          chunks.push(chunk);
        }
        let incoming;
        try { incoming = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { reply(res, 400, { error: 'Invalid JSON prompt.' }); return true; }
        if (typeof incoming.prompt !== 'string' || !incoming.prompt.trim()) {
          reply(res, 400, { error: 'Enter a detection target.' }); return true;
        }
        body = JSON.stringify({ prompt: incoming.prompt.trim() });
      }
      const response = await fetchImpl(new URL(health ? '/healthz/readiness' : '/webhook/detection-prompt', origin), {
        method, headers: body ? { 'Content-Type': 'application/json' } : {}, body,
        redirect: 'manual', signal: AbortSignal.timeout(timeoutMs)
      });
      const result = await response.json().catch(() => null);
      if (response.status >= 300 && response.status < 400) {
        reply(res, 502, { error: 'n8n redirected the request. Check the local n8n endpoint.' });
      } else if (!health && response.status === 404) {
        reply(res, 404, { error: 'The n8n detection-prompt webhook is missing or inactive. Activate the Prompt Capture workflow.' });
      } else if (!health && response.ok && result?.status !== 'updated') {
        reply(res, 502, { error: 'n8n did not confirm the prompt update. Check the Prompt Capture workflow response.' });
      } else if (!response.ok) {
        reply(res, response.status, { error: result?.reason || result?.error || result?.message || ('n8n returned HTTP ' + response.status) });
      } else {
        reply(res, response.status, result ?? { status: 'ok' });
      }
      console.log('[hud] n8n ' + method + ' ' + (health ? 'health' : 'prompt') + ' -> HTTP ' + response.status);
    } catch (error) {
      const timedOut = ['TimeoutError', 'AbortError'].includes(error.name);
      const detail = error.cause?.code || error.code || error.message;
      reply(res, timedOut ? 504 : 502, { error: timedOut
        ? 'Local n8n did not respond within 6 seconds. Check n8n and the Prompt Capture execution.'
        : 'Cannot reach local n8n (' + detail + '). Start the n8n container on port 5678.' });
      console.error('[hud] n8n ' + (timedOut ? 'timeout' : detail));
    }
    return true;
  };
}

async function main() {
  const { values } = parseArgs({ options: Object.fromEntries([
    'repo', 'http-port', 'https-port', 'cert', 'key', 'phone-ca', 'control-unit', 'relay-origin'
  ].map(name => [name, { type: 'string' }])) });
  if (!values.repo) throw new Error('--repo is required');
  const repo = resolve(values.repo);
  const root = join(repo, 'pico-webapp');
  const load = name => import(pathToFileURL(join(root, 'tools', name)).href);
  const { createHandler, attachDetectionRelay } = await load('hud-server.mjs');
  const { attachWebRtcSignaling } = await load('webrtc-signal.mjs');
  const { createPhoneCamera } = await load('phone-camera.mjs');
  const phoneCamera = createPhoneCamera();
  const relayOrigin = values['relay-origin'] || 'http://127.0.0.1:8081';
  const base = createHandler({ root, phoneCamera, phoneCaBytes: readFileSync(values['phone-ca']),
    controlUnit: values['control-unit'] || 'http://172.20.10.5', relayOrigin });
  const proxy = createPromptProxy();
  const config = runtimeConfigScript(readFileSync(join(root, 'config.js'), 'utf8'));
  const handler = (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (['/config.js', '/js/prompt.js'].includes(pathname) && ['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? '' : pathname === '/config.js' ? config : PROMPT_CLIENT_SOURCE);
      return;
    }
    proxy(req, res).then(handled => { if (!handled) base(req, res); }).catch(error => {
      console.error('[hud] gateway error: ' + error.message);
      if (!res.headersSent) reply(res, 500, { error: 'HUD gateway error' }); else res.destroy();
    });
  };
  const servers = [
    [createHttpServer(handler), Number(values['http-port'] || 8082)],
    [createHttpsServer({ cert: readFileSync(values.cert), key: readFileSync(values.key) }, handler), Number(values['https-port'] || 8445)]
  ];
  const stop = () => { phoneCamera.close(); for (const [server] of servers) { server.closeAllConnections(); server.close(); } };
  try {
    for (const [server, port] of servers) {
      attachDetectionRelay(server, { relayOrigin });
      attachWebRtcSignaling(server);
      await new Promise((accept, reject) => { server.once('error', reject); server.listen(port, '0.0.0.0', accept); });
    }
  } catch (error) { stop(); throw error; }
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  console.log('[hud] serving ' + root);
  console.log('[hud] /esp/* -> ' + (values['control-unit'] || 'http://172.20.10.5'));
  console.log('[hud] /detections -> ' + relayOrigin + '/detections');
  console.log('[hud] ' + PROMPT_PATH + ' -> http://127.0.0.1:5678/webhook/detection-prompt');
  console.log('[hud] n8n health: /n8n/health');
  console.log('[hud] HTTP http://localhost:' + servers[0][1] + '/');
  console.log('[hud] HTTPS https://localhost:' + servers[1][1] + '/');
  console.log('[hud] Phone pairing code (enter only on the iPhone): ' + phoneCamera.pairingCode);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error('[hud] ' + error.message); process.exitCode = 1; });
}
