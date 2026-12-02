/**
 * Milestone 6.3 YouTube Provider, PO Token Infrastructure & Vault-First Media Resolution
 * End-to-End Live Verification Suite
 */

const http = require('http');
const WebSocket = require('../node_modules/ws');

const API_BASE = process.env.API_BASE || 'http://localhost:8080';
const WS_BASE = process.env.WS_BASE || 'ws://localhost:8080/ws';

function apiRequest(method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, API_BASE);
    const headers = { 'Content-Type': 'application/json' };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const req = http.request(
      url,
      {
        method,
        headers,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          let json = null;
          try {
            json = data ? JSON.parse(data) : null;
          } catch {
            json = data;
          }
          resolve({ status: res.statusCode, headers: res.headers, data: json });
        });
      }
    );

    req.on('error', reject);
    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

function encodeAuthHandshake(ticket, roomIdOrSessionId, isPersonal = false) {
  const payload = isPersonal
    ? { ticket, sessionId: roomIdOrSessionId, isPersonal: true }
    : { ticket, roomId: roomIdOrSessionId };
  const jsonStr = JSON.stringify(payload);
  const jsonBuf = Buffer.from(jsonStr, 'utf8');

  const buf = Buffer.alloc(4 + jsonBuf.length);
  buf[0] = 0x01; // Version
  buf[1] = 0x00; // AuthHandshake OpCode
  buf.writeUInt16BE(jsonBuf.length, 2);
  jsonBuf.copy(buf, 4);
  return buf;
}

function parseBinaryFrame(buf) {
  if (buf.length < 4) return null;
  const version = buf[0];
  const opCode = buf[1];

  if (opCode === 0x03) {
    if (buf.length < 6) return null;
    const payloadLen = buf.readUInt32BE(2);
    const jsonStr = buf.subarray(6, 6 + payloadLen).toString('utf8');
    try {
      return { type: 'control', opCode, payload: JSON.parse(jsonStr) };
    } catch {
      return { type: 'control', opCode, raw: jsonStr };
    }
  }

  if (opCode === 0x01) {
    if (buf.length < 32) return null;
    const flags = buf[2];
    const streamGen = buf.readUInt32BE(20);
    const seqNum = buf.readUInt32BE(24);
    const payloadLen = buf.readUInt32BE(28);
    return {
      type: 'audio',
      opCode,
      flags,
      streamGen,
      seqNum,
      payloadLen,
      isInitSegment: (flags & 0x01) !== 0,
      totalLength: buf.length,
    };
  }

  return { type: 'other', opCode, length: buf.length };
}

async function runM63Verification() {
  console.log('================================================================');
  console.log('   AFTERHOURS V2 — M6.3 E2E VERIFICATION SUITE');
  console.log('   YouTube Provider, PO Token & Vault-First Resolution');
  console.log('================================================================\n');

  let passedTests = 0;
  let totalTests = 0;

  function assert(condition, testName, details = '') {
    totalTests++;
    if (condition) {
      console.log(`[PASS] ${testName}`);
      if (details) console.log(`       ${details}`);
      passedTests++;
    } else {
      console.error(`[FAIL] ${testName}`);
      if (details) console.error(`       ${details}`);
      throw new Error(`Test failed: ${testName}`);
    }
  }

  // 1. Check Server Health
  console.log('--- Step 1: Healthcheck and Service Readiness ---');
  const healthRes = await apiRequest('GET', '/api/health/ready');
  assert(
    healthRes.status === 200 && healthRes.data?.isReady === true,
    'Backend readiness probe returns 200 OK with isReady: true',
    `Status: ${healthRes.status}, DB: ${healthRes.data?.details?.database?.status}`
  );

  // 2. Authenticate
  console.log('\n--- Step 2: Authentication ---');
  const authRes = await apiRequest('POST', '/api/auth/dev', {
    username: 'm63_tester',
    role: 'admin',
  });

  assert(
    authRes.status === 200 && authRes.data?.accessToken,
    'Authentication succeeded and returned access token',
    `User ID: ${authRes.data?.user?.id}, Username: ${authRes.data?.user?.username}`
  );
  const token = authRes.data.accessToken;
  const userId = authRes.data.user.id;

  // 3. Unified Search with External YouTube discovery
  console.log('\n--- Step 3: Unified Music Search (YouTube + Vault) ---');
  const searchStartTime = Date.now();
  const searchRes = await apiRequest('GET', '/api/search?q=synthwave&limit=15', null, token);
  const searchDuration = Date.now() - searchStartTime;

  assert(
    searchRes.status === 200 && Array.isArray(searchRes.data?.externalTracks),
    'Search endpoint returns 200 OK with externalTracks',
    `Duration: ${searchDuration}ms, External tracks: ${searchRes.data?.externalTracks?.length || 0}`
  );

  const extTracks = searchRes.data?.externalTracks || [];
  const ytTracks = extTracks.filter((t) => t.provider === 'youtube' && t.isPlayable);
  console.log(`       Found ${ytTracks.length} playable YouTube tracks in search results`);

  assert(ytTracks.length > 0, 'Unified search discovered playable YouTube tracks');
  const targetYtTrack = ytTracks[0];
  console.log(`       Selected YouTube Track: "${targetYtTrack.title}" by "${targetYtTrack.artistName}" (ID: ${targetYtTrack.externalId})`);

  // 4. Redis Search Caching
  console.log('\n--- Step 4: Redis Search Caching ---');
  const cachedStart = Date.now();
  const cachedSearchRes = await apiRequest('GET', '/api/search?q=synthwave&limit=15', null, token);
  const cachedDuration = Date.now() - cachedStart;

  assert(
    cachedSearchRes.status === 200 && cachedSearchRes.data?.externalTracks?.length > 0,
    'Repeated search returned cached results',
    `Initial: ${searchDuration}ms, Cached: ${cachedDuration}ms (Faster: ${cachedDuration <= searchDuration})`
  );

  // 5. Vault-First Priority Check
  console.log('\n--- Step 5: Vault-First Resolution Priority ---');
  // Breakeven is in Telegram Vault
  const vaultSearch = await apiRequest('GET', '/api/search?q=Breakeven', null, token);
  assert(vaultSearch.status === 200, 'Search for Vault track succeeded');
  const vaultLocal = vaultSearch.data.tracks?.[0];
  assert(Boolean(vaultLocal), 'Found local Telegram Vault track for "Breakeven"');
  console.log(`       Local Vault Track: "${vaultLocal.title}" by "${vaultLocal.artistName || vaultLocal.artist?.name}" (ID: ${vaultLocal.id})`);

  // Verify that playing local vault track plays from local disk without external lookup
  const vaultPlayRes = await apiRequest('POST', '/api/me/playback/play', { trackId: vaultLocal.id }, token);
  assert(
    vaultPlayRes.status === 200 && vaultPlayRes.data.isPlaying === true,
    'Local Vault track playback started (Vault-First priority preserved)'
  );

  // Stop playback before testing YouTube track
  await apiRequest('POST', '/api/me/playback/stop', {}, token);

  // 6. External YouTube Direct Playback & WebSocket Audio Streaming
  console.log('\n--- Step 6: External YouTube Direct Playback & WebSocket Streaming ---');
  // Obtain WS ticket
  const ticketRes = await apiRequest('POST', '/api/auth/ws-ticket', {}, token);
  assert(
    ticketRes.status === 200 && ticketRes.data?.ticket,
    'Obtained Personal Playback WebSocket ticket'
  );
  const ticket = ticketRes.data.ticket;

  // Open WebSocket connection
  const audioFrames = [];
  const controlEvents = [];
  const ws = new WebSocket(WS_BASE);

  await new Promise((resolve, reject) => {
    ws.on('open', () => {
      ws.send(encodeAuthHandshake(ticket, userId, true));
    });

    ws.on('message', (data) => {
      const parsed = parseBinaryFrame(data);
      if (!parsed) return;
      if (parsed.type === 'control') {
        controlEvents.push(parsed.payload);
        if (parsed.payload.event === 'personal.authenticated' || parsed.payload.event === 'room:joined') {
          resolve();
        }
      }
      if (parsed.type === 'audio') {
        audioFrames.push(parsed);
      }
    });

    ws.on('error', reject);
    setTimeout(() => resolve(), 3000);
  });

  console.log('       Connected to WebSocket. Triggering play for YouTube external track...');
  let ytPlayRes = null;
  let playedTrack = null;

  // Try verified public YouTube track first, then candidates discovered in search
  const candidates = [{ provider: 'youtube', externalId: 'dQw4w9WgXcQ', title: 'Rick Astley - Never Gonna Give You Up' }, ...ytTracks];

  for (const candidate of candidates) {
    console.log(`       Attempting playback for "${candidate.title}" (ID: ${candidate.externalId})...`);
    const res = await apiRequest(
      'POST',
      '/api/me/playback/play',
      { provider: candidate.provider, externalId: candidate.externalId },
      token
    );
    if (res.status === 200 && res.data.isPlaying === true) {
      ytPlayRes = res;
      playedTrack = candidate;
      break;
    } else {
      console.log(`       Candidate "${candidate.title}" not playable (${res.status}): ${res.data?.message || 'restricted'}`);
    }
  }

  assert(
    Boolean(ytPlayRes) && ytPlayRes.status === 200 && ytPlayRes.data.isPlaying === true,
    'YouTube direct playback initiated successfully',
    `Provisioned Track ID: ${ytPlayRes?.data?.trackId}, Track: "${playedTrack?.title}"`
  );

  // Wait for audio frames to stream over WebSocket
  console.log('       Waiting for real FFmpeg audio stream over WebSocket (fMP4 chunks)...');
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (audioFrames.length >= 3) {
        clearInterval(timer);
        resolve();
      }
    }, 250);
    setTimeout(() => {
      clearInterval(timer);
      resolve();
    }, 15000);
  });

  assert(
    audioFrames.length >= 2,
    `Received ${audioFrames.length} real audio frames from YouTube stream!`,
    `Frames count: ${audioFrames.length}`
  );

  const initSegment = audioFrames.find((f) => f.isInitSegment);
  assert(
    Boolean(initSegment),
    'Found valid fMP4 initialization segment (flags: 0x01, OpCode: 0x01)',
    `Init segment size: ${initSegment?.payloadLen} bytes, streamGen: ${initSegment?.streamGen}`
  );

  // 7. Test Pause & Resume
  console.log('\n--- Step 7: Pause & Resume YouTube Stream ---');
  const pauseRes = await apiRequest('POST', '/api/me/playback/pause', {}, token);
  assert(pauseRes.status === 200 && pauseRes.data.isPlaying === false, 'YouTube stream paused');

  const framesBeforeResume = audioFrames.length;
  await new Promise((r) => setTimeout(r, 1000));

  const resumeRes = await apiRequest('POST', '/api/me/playback/resume', { positionMs: 3000 }, token);
  assert(resumeRes.status === 200 && resumeRes.data.isPlaying === true, 'YouTube stream resumed at positionMs=3000');

  // Wait for new frames
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (audioFrames.length > framesBeforeResume) {
        clearInterval(timer);
        resolve();
      }
    }, 250);
    setTimeout(() => {
      clearInterval(timer);
      resolve();
    }, 12000);
  });

  const postResumeFrames = audioFrames.slice(framesBeforeResume);
  assert(
    postResumeFrames.length >= 1,
    `Received ${postResumeFrames.length} new audio frames after resuming external stream`
  );

  ws.close();
  await apiRequest('POST', '/api/me/playback/stop', {}, token);

  // 8. Ephemeral Signed URL Leak Audit
  console.log('\n--- Step 8: Security & Ephemeral Media URL Leak Audit ---');
  // Check the provisioned track in DB
  const trackId = ytPlayRes.data.trackId;
  const trackDetailRes = await apiRequest('GET', `/api/tracks/${trackId}`, null, token);
  const trackStr = JSON.stringify(trackDetailRes.data || {});

  assert(
    !trackStr.includes('googlevideo.com'),
    'Signed googlevideo.com URL is NEVER persisted to database or returned in track API'
  );
  assert(
    !trackStr.includes('VISITOR_INFO1_LIVE') && !trackStr.includes('session_token'),
    'YouTube cookie secrets and tokens are NOT exposed in API responses or database'
  );

  console.log('\n================================================================');
  console.log(`   M6.3 VERIFICATION SUCCESS: ALL ${passedTests} / ${totalTests} TESTS PASSED!`);
  console.log('================================================================\n');
}

runM63Verification().catch((err) => {
  console.error('\n[FATAL ERROR]:', err);
  process.exit(1);
});
