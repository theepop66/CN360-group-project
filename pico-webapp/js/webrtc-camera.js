// WebRTC camera module: peer-to-peer video from phone to VR headset.
// Sender adds a camera MediaStream track; receiver gets it with <100 ms
// latency at full frame rate — no JPEG round-trip through the server.

const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

function signalingUrl() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}/rtc`;
}

function connectHttpSignaling(role, onMessage, onOpen, onClose) {
  let closed = false;
  let open = false;
  let clientId = null;
  let pollAbort = null;

  const handle = {
    isOpen: () => open && !closed && clientId !== null,
    send(text) {
      if (!handle.isOpen()) return;
      fetch(`/rtc/send?id=${encodeURIComponent(clientId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: text,
        cache: "no-store"
      }).catch(() => {});
    },
    close() {
      if (closed) return;
      closed = true;
      open = false;
      pollAbort?.abort();
      if (clientId) {
        const id = clientId;
        clientId = null;
        fetch(`/rtc/leave?id=${encodeURIComponent(id)}`, { method: "POST", keepalive: true }).catch(() => {});
      }
    }
  };

  (async () => {
    try {
      const joinRes = await fetch(`/rtc/join?role=${encodeURIComponent(role)}`, {
        method: "POST",
        cache: "no-store"
      });
      if (!joinRes.ok || closed) {
        if (!closed) onClose?.();
        return;
      }
      const data = await joinRes.json();
      if (!data?.id || closed) {
        if (!closed) onClose?.();
        return;
      }
      clientId = data.id;
      open = true;
      onOpen?.();

      while (!closed && clientId) {
        pollAbort = new AbortController();
        const pollRes = await fetch(`/rtc/poll?id=${encodeURIComponent(clientId)}`, {
          cache: "no-store",
          signal: pollAbort.signal
        });
        if (closed) return;
        if (!pollRes.ok) break;
        const payload = await pollRes.json();
        for (const raw of payload?.messages ?? []) {
          try { onMessage(JSON.parse(raw)); } catch { /* ignore malformed */ }
        }
      }
    } catch {
      // Aborted or network dropped; fall through to onClose if still active.
    }
    if (!closed) {
      open = false;
      clientId = null;
      onClose?.();
    }
  })();

  return handle;
}

function connectSignaling(role, onMessage, onOpen, onClose) {
  let closed = false;
  let opened = false;
  let ws = null;
  let httpFallback = null;

  const handle = {
    isOpen: () => {
      if (closed) return false;
      if (httpFallback) return httpFallback.isOpen();
      return ws?.readyState === WebSocket.OPEN;
    },
    send(text) {
      if (closed) return;
      if (httpFallback) { httpFallback.send(text); return; }
      if (ws?.readyState === WebSocket.OPEN) ws.send(text);
    },
    close() {
      if (closed) return;
      closed = true;
      httpFallback?.close();
      httpFallback = null;
      try { ws?.close(); } catch { /* ignore */ }
      ws = null;
    }
  };

  try {
    ws = new WebSocket(signalingUrl());
  } catch {
    httpFallback = connectHttpSignaling(role, onMessage, onOpen, onClose);
    return handle;
  }

  ws.onopen = () => {
    if (closed) { ws.close(); return; }
    opened = true;
    ws.send(JSON.stringify({ type: "join", role }));
    onOpen?.();
  };
  ws.onmessage = (event) => {
    if (closed) return;
    try { onMessage(JSON.parse(event.data)); } catch { /* ignore malformed */ }
  };
  ws.onclose = () => {
    if (closed) return;
    // Many mobile browsers reject wss:// on self-signed certs even after
    // accepting the HTTPS page; fall back seamlessly to HTTPS long-polling.
    if (!opened && !httpFallback) {
      ws = null;
      httpFallback = connectHttpSignaling(role, onMessage, onOpen, onClose);
      return;
    }
    onClose?.();
  };
  ws.onerror = () => {};
  return handle;
}

// ── Sender (phone) ─────────────────────────────────────────────────────
export function createWebRtcSender(mediaStream) {
  let ws = null;
  let pc = null;
  let pendingCandidates = [];
  let generation = 0;
  let onStatus = () => {};

  function createPeerForReceiver() {
    const peer = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    for (const track of mediaStream.getTracks()) {
      peer.addTrack(track, mediaStream);
    }
    peer.onicecandidate = (event) => {
      if (event.candidate && ws?.isOpen()) {
        ws.send(JSON.stringify({ type: "candidate", candidate: event.candidate }));
      }
    };
    peer.onconnectionstatechange = () => {
      onStatus(peer.connectionState);
    };
    return peer;
  }

  async function flushCandidates(peer) {
    const queued = pendingCandidates;
    pendingCandidates = [];
    for (const candidate of queued) {
      if (pc !== peer) return;
      try { await peer.addIceCandidate(new RTCIceCandidate(candidate)); } catch { /* ignore stale */ }
    }
  }

  async function handleMessage(msg) {
    try {
      if (msg.type === "answer") {
        if (!pc) return;
        const peer = pc;
        await peer.setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp: msg.sdp }));
        await flushCandidates(peer);
      } else if (msg.type === "candidate") {
        if (!msg.candidate) return;
        if (!pc || !pc.remoteDescription) {
          pendingCandidates.push(msg.candidate);
          return;
        }
        try { await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch { /* ignore stale */ }
      } else if (msg.type === "request-offer") {
        pc?.close();
        pendingCandidates = [];
        pc = createPeerForReceiver();
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        ws?.send(JSON.stringify({ type: "offer", sdp: offer.sdp }));
      }
    } catch (error) {
      console.warn("[webrtc sender]", error);
    }
  }

  function start(statusCallback) {
    const gen = ++generation;
    if (statusCallback) onStatus = statusCallback;

    ws = connectSignaling("sender", handleMessage, () => {
      onStatus("connected-to-signal");
    }, () => {
      if (gen !== generation) return;
      onStatus("signal-disconnected");
      setTimeout(() => { if (gen === generation) start(statusCallback); }, 2000);
    });
  }

  function stop() {
    generation++;
    pc?.close(); pc = null;
    pendingCandidates = [];
    ws?.close(); ws = null;
  }

  return { start, stop };
}

// ── Receiver (VR headset / HUD) ────────────────────────────────────────
export function createWebRtcReceiver() {
  let ws = null;
  let pc = null;
  let pendingCandidates = [];
  let generation = 0;
  let onTrack = () => {};
  let onStatus = () => {};

  async function flushCandidates(peer) {
    const queued = pendingCandidates;
    pendingCandidates = [];
    for (const candidate of queued) {
      if (pc !== peer) return;
      try { await peer.addIceCandidate(new RTCIceCandidate(candidate)); } catch { /* ignore stale */ }
    }
  }

  async function handleMessage(msg) {
    try {
      if (msg.type === "sender-ready") {
        ws?.send(JSON.stringify({ type: "request-offer" }));
        onStatus("requesting-offer");
      } else if (msg.type === "sender-left") {
        pc?.close(); pc = null;
        pendingCandidates = [];
        onStatus("sender-left");
      } else if (msg.type === "offer") {
        pc?.close();
        pendingCandidates = [];
        const peer = new RTCPeerConnection({ iceServers: ICE_SERVERS });
        pc = peer;
        peer.ontrack = (event) => {
          onTrack(event.streams[0] ?? new MediaStream([event.track]));
          onStatus("streaming");
        };
        peer.onicecandidate = (event) => {
          if (event.candidate && ws?.isOpen()) {
            ws.send(JSON.stringify({ type: "candidate", candidate: event.candidate }));
          }
        };
        peer.onconnectionstatechange = () => {
          const state = peer.connectionState;
          if (state === "failed" || state === "disconnected") onStatus(state);
        };
        await peer.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp: msg.sdp }));
        if (pc !== peer) return;
        await flushCandidates(peer);
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        ws?.send(JSON.stringify({ type: "answer", sdp: answer.sdp }));
      } else if (msg.type === "candidate") {
        if (!msg.candidate) return;
        if (!pc || !pc.remoteDescription) {
          pendingCandidates.push(msg.candidate);
          return;
        }
        try { await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch { /* ignore stale */ }
      }
    } catch (error) {
      console.warn("[webrtc receiver]", error);
    }
  }

  function start(trackCallback, statusCallback) {
    const gen = ++generation;
    if (trackCallback) onTrack = trackCallback;
    if (statusCallback) onStatus = statusCallback;

    ws = connectSignaling("receiver", handleMessage, () => {
      onStatus("waiting-for-sender");
    }, () => {
      if (gen !== generation) return;
      onStatus("signal-disconnected");
      setTimeout(() => { if (gen === generation) start(trackCallback, statusCallback); }, 2000);
    });
  }

  function stop() {
    generation++;
    pc?.close(); pc = null;
    pendingCandidates = [];
    ws?.close(); ws = null;
  }

  return { start, stop };
}
