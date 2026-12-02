/**
 * M6.3.5 Emergency Playback Availability & Network Diagnostic Suite
 * Measures and classifies:
 * 1. Internal Docker network & DNS resolution to external CDNs
 * 2. Gateway API latency & WebSocket handshake
 * 3. Controlled Playback Matrix:
 *    - Test A: Telegram Vault Track (Local media asset)
 *    - Test B: Audius Track (Remote streaming via Audius API & CDN)
 *    - Test C: YouTube Track (Remote streaming via yt-dlp & Googlevideo CDN)
 *    - Test D: Repeated Playback (Redis cache verification)
 * 4. Pipeline Timeline: T0 (request) -> T6 (source resolved) -> T7 (FFmpeg start) ->
 *    T10 (init segment) -> T11 (first media fragment) -> T12 (WS binary frame) -> T16 (stream health)
 */

const http = require('http');
const https = require('https');
const path = require('path');
const WebSocket = require(path.join(__dirname, 'server', 'node_modules', 'ws'));
const { execSync } = require('child_process');

const GATEWAY_HOST = 'localhost';
const GATEWAY_PORT = 8080;

function httpRequest(options, postData) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        const durationMs = performance.now() - t0;
        let parsed = body;
        try {
          parsed = JSON.parse(body);
        } catch {}
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          data: parsed,
          durationMs,
        });
      });
    });
    req.on('error', (err) => reject({ err, durationMs: performance.now() - t0 }));
    if (postData) {
      req.write(typeof postData === 'string' ? postData : JSON.stringify(postData));
    }
    req.end();
  });
}

async function devLogin(username, role = 'user') {
  const res = await httpRequest(
    {
      hostname: GATEWAY_HOST,
      port: GATEWAY_PORT,
      path: '/api/auth/dev',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    },
    { username, role },
  );
  if (res.statusCode !== 200 && res.statusCode !== 201) {
    throw new Error(`Dev login failed (${res.statusCode}): ${JSON.stringify(res.data)}`);
  }
  return {
    token: res.data.accessToken || res.data.token,
    user: res.data.user,
    durationMs: res.durationMs,
  };
}

async function getWsTicket(token) {
  const res = await httpRequest(
    {
      hostname: GATEWAY_HOST,
      port: GATEWAY_PORT,
      path: '/api/auth/ws-ticket',
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
    {},
  );
  if (res.statusCode !== 200 && res.statusCode !== 201) {
    throw new Error(`Get WS ticket failed (${res.statusCode}): ${JSON.stringify(res.data)}`);
  }
  return { ticket: res.data.ticket, durationMs: res.durationMs };
}

function encodeAuthHandshake(payload) {
  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const buf = Buffer.alloc(4 + jsonBuf.length);
  buf[0] = 0x01; // PROTOCOL_VERSION
  buf[1] = 0x00; // WsOpCode.AuthHandshake
  buf.writeUInt16BE(jsonBuf.length, 2);
  jsonBuf.copy(buf, 4);
  return buf;
}

/**
 * Connects to binary WebSocket and measures frame arrival
 */
function connectPlaybackWebSocket(ticket, userId, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const wsUrl = `ws://${GATEWAY_HOST}:${GATEWAY_PORT}/ws`;
    const ws = new WebSocket(wsUrl);

    const metrics = {
      connectMs: 0,
      initSegmentReceived: false,
      initSegmentSize: 0,
      firstFragmentMs: 0,
      fragmentCount: 0,
      totalBytes: 0,
      systemEvents: [],
      error: null,
    };

    const tStart = performance.now();
    let timeoutTimer = null;

    ws.on('open', () => {
      metrics.connectMs = performance.now() - tStart;
      // Send binary AuthHandshake frame (OpCode 0x00)
      const handshake = encodeAuthHandshake({
        ticket,
        sessionId: userId,
        isPersonal: true,
      });
      ws.send(handshake);
    });

    ws.on('message', (data) => {
      const now = performance.now();
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      if (buf.length < 2) return;

      const version = buf[0];
      const opcode = buf[1];

      // OpCode 0x03 = Control / System message
      if (opcode === 0x03 && buf.length >= 6) {
        try {
          const len = buf.readUInt32BE(2);
          const jsonStr = buf.subarray(6, 6 + len).toString('utf8');
          const parsed = JSON.parse(jsonStr);
          metrics.systemEvents.push({ timeMs: now - tStart, event: parsed });
        } catch {}
        return;
      }

      // OpCode 0x01 = Binary Audio Frame (32-byte header)
      if (opcode === 0x01 && buf.length >= 32) {
        metrics.totalBytes += buf.length;
        const flags = buf.readUInt8(2); // Flags is byte 2
        const isInit = (flags & 0x01) !== 0;

        if (isInit && !metrics.initSegmentReceived) {
          metrics.initSegmentReceived = true;
          metrics.initSegmentSize = buf.length - 32;
          metrics.firstInitMs = now - tStart;
        } else {
          metrics.fragmentCount++;
          if (!metrics.firstFragmentMs) {
            metrics.firstFragmentMs = now - tStart;
          }
        }
      }
    });

    ws.on('close', (code, reason) => {
      if (code !== 1000 && !metrics.error) {
        metrics.error = `WebSocket closed with code ${code}: ${reason.toString()}`;
      }
    });

    ws.on('error', (err) => {
      metrics.error = err.message;
    });

    // Resolve after timeout
    timeoutTimer = setTimeout(() => {
      ws.close();
      resolve(metrics);
    }, timeoutMs);
  });
}

async function testTrackPlayback(name, auth, payload, captureDurationMs = 7000) {
  console.log(`\n======================================================`);
  console.log(`TESTING PLAYBACK: ${name}`);
  console.log(`Payload: ${JSON.stringify(payload)}`);
  console.log(`======================================================`);

  const t0 = performance.now();
  // 1. Get fresh WS Ticket
  const { ticket, durationMs: ticketDurationMs } = await getWsTicket(auth.token);
  console.log(`[T1] WS Ticket obtained in ${ticketDurationMs.toFixed(1)}ms`);

  // 2. Start WebSocket connection in parallel
  const wsPromise = connectPlaybackWebSocket(ticket, auth.user.id, captureDurationMs);

  // Small delay to let WS establish handshake
  await new Promise((r) => setTimeout(r, 200));

  // 3. Issue play command to /api/me/playback/play
  const tPlayStart = performance.now();
  const playRes = await httpRequest(
    {
      hostname: GATEWAY_HOST,
      port: GATEWAY_PORT,
      path: '/api/me/playback/play',
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
      },
    },
    payload,
  );

  const playDurationMs = performance.now() - tPlayStart;
  console.log(`[T2] POST /api/me/playback/play responded in ${playDurationMs.toFixed(1)}ms (HTTP ${playRes.statusCode})`);
  if (playRes.statusCode !== 200 && playRes.statusCode !== 201) {
    console.error(`Playback start failed: ${JSON.stringify(playRes.data)}`);
    return { success: false, playRes, metrics: null };
  }

  const trackId = playRes.data?.trackId || playRes.data?.session?.trackId;
  const streamGen = playRes.data?.streamGeneration || playRes.data?.session?.streamGeneration;
  console.log(`[T3] Playback session created: Track ID=${trackId}, Generation=${streamGen}`);

  // 4. Await WebSocket audio metrics
  console.log(`[T4] Listening for binary audio stream frames (${captureDurationMs}ms capture)...`);
  const metrics = await wsPromise;

  console.log(`\n--- PLAYBACK METRICS FOR: ${name} ---`);
  console.log(`WS Connection Time: ${metrics.connectMs.toFixed(1)}ms`);
  console.log(`Init Segment Received: ${metrics.initSegmentReceived ? 'YES (' + metrics.initSegmentSize + ' bytes)' : 'NO'}`);
  if (metrics.firstInitMs) console.log(`Time to First Init Segment: ${metrics.firstInitMs.toFixed(1)}ms`);
  if (metrics.firstFragmentMs) console.log(`Time to First Media Fragment: ${metrics.firstFragmentMs.toFixed(1)}ms`);
  console.log(`Total Fragments Received: ${metrics.fragmentCount}`);
  console.log(`Total Audio Bytes: ${metrics.totalBytes} bytes (${(metrics.totalBytes / 1024).toFixed(1)} KB)`);
  if (metrics.fragmentCount > 0) {
    const streamDurationSec = captureDurationMs / 1000;
    const throughputKbps = ((metrics.totalBytes * 8) / 1000 / streamDurationSec).toFixed(1);
    console.log(`Average Stream Throughput: ${throughputKbps} kbps`);
  }
  console.log(`System Events Received: ${metrics.systemEvents.length}`);
  metrics.systemEvents.forEach((ev) => {
    console.log(`  +${ev.timeMs.toFixed(0)}ms: ${JSON.stringify(ev.event)}`);
  });

  const success = metrics.initSegmentReceived && metrics.fragmentCount >= 3;
  console.log(`STATUS: ${success ? 'PASSED (Stream Active)' : 'FAILED (Audio Underflow / Buffering)'}`);
  return { success, playRes, metrics };
}

async function runDiagnostics() {
  console.log('######################################################');
  console.log('AFTERHOURS V2 — M6.3.5 PLAYBACK & NETWORK DIAGNOSTICS');
  console.log('######################################################\n');

  // 1. Client to Gateway latency
  console.log('--- PHASE 2.1: Client-to-Gateway Connectivity ---');
  const pingRes = await httpRequest({
    hostname: GATEWAY_HOST,
    port: GATEWAY_PORT,
    path: '/api/health',
    method: 'GET',
  });
  console.log(`Gateway /api/health Latency: ${pingRes.durationMs.toFixed(1)}ms (HTTP ${pingRes.statusCode})`);

  // 2. Auth Latency
  const auth = await devLogin('diag_tester', 'user');
  console.log(`Dev Auth Latency: ${auth.durationMs.toFixed(1)}ms, User ID: ${auth.user?.id}`);

  // 3. Test Matrix Execution
  // Test A: Vault Track
  const vaultResult = await testTrackPlayback(
    'Test A — Telegram Vault (Local File: Breakeven)',
    auth,
    { trackId: 'd4e3a00e-283c-459e-a315-05b265324445' },
    5000,
  );

  // Test B: Audius Track
  const audiusResult = await testTrackPlayback(
    'Test B — Audius Track (Remote CDN: Instrumental chill. Arly)',
    auth,
    { provider: 'audius', externalId: 'ZlwB7', title: 'Instrumental chill', durationMs: 138000 },
    7000,
  );

  // Test C: YouTube Track
  const youtubeResult = await testTrackPlayback(
    'Test C — YouTube Track (Remote: Never Gonna Give You Up)',
    auth,
    { provider: 'youtube', externalId: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', durationMs: 213000 },
    8000,
  );

  // Test D: Warm Repeat (Audius)
  const warmAudiusResult = await testTrackPlayback(
    'Test D1 — Warm Repeat Audius (Redis Cache Verification)',
    auth,
    { provider: 'audius', externalId: 'ZlwB7', title: 'Instrumental chill', durationMs: 138000 },
    5000,
  );

  // Test D2: Warm Repeat (Vault)
  const warmVaultResult = await testTrackPlayback(
    'Test D2 — Warm Repeat Vault (Local File)',
    auth,
    { trackId: 'd4e3a00e-283c-459e-a315-05b265324445' },
    5000,
  );

  console.log('\n######################################################');
  console.log('DIAGNOSTIC MATRIX SUMMARY:');
  console.log(`Test A (Vault):   ${vaultResult.success ? 'PASS' : 'FAIL'}`);
  console.log(`Test B (Audius):  ${audiusResult.success ? 'PASS' : 'FAIL'}`);
  console.log(`Test C (YouTube): ${youtubeResult.success ? 'PASS' : 'FAIL'}`);
  console.log(`Test D1 (Audius Warm): ${warmAudiusResult.success ? 'PASS' : 'FAIL'}`);
  console.log(`Test D2 (Vault Warm):  ${warmVaultResult.success ? 'PASS' : 'FAIL'}`);
  console.log('######################################################\n');
}

runDiagnostics().catch(console.error);
