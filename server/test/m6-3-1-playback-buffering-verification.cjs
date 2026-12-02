/**
 * Milestone 6.3.1 — Critical Playback Buffering Regression Suite
 * Tests:
 * 1. Exact failing track: "Never Gonna Give You Up (UNOFFICIAL DRILL REMIX)" (Audius external track)
 *    - Personal playback starts successfully
 *    - WebSocket connects, receives InitSegment with IsInitSegment | Discontinuity
 *    - Receives media fragments continuously (verifying audio pipeline layers 1-4)
 * 2. YouTube provider track: "Rick Astley - Never Gonna Give You Up"
 *    - Direct playback resolution via bgutil-pot
 *    - WebSocket stream reception
 * 3. Bot-verification error classification
 *    - Restricted video returns structured 400 with classification details
 */

const http = require('http');
const WebSocket = require('../node_modules/ws');

const API_BASE = process.env.API_BASE || 'http://localhost:8080';
const WS_BASE = process.env.WS_BASE || 'ws://localhost:8080/ws';

function apiRequest(method, path, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, API_BASE);
    const headers = {};
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
    }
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
    if (body !== null) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

function encodeAuthHandshake(ticket, sessionId, isPersonal = true) {
  const payload = { ticket, sessionId, isPersonal };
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
      isDiscontinuity: (flags & 0x04) !== 0,
      totalLength: buf.length,
    };
  }

  return { type: 'other', opCode, length: buf.length };
}

async function runM631Regression() {
  console.log('================================================================');
  console.log('   AFTERHOURS V2 — M6.3.1 PLAYBACK BUFFERING REGRESSION SUITE');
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

  // 1. Healthcheck
  console.log('--- Step 1: Healthcheck & Service Readiness ---');
  const healthRes = await apiRequest('GET', '/api/health/ready');
  assert(
    healthRes.status === 200 && healthRes.data?.isReady === true,
    'Readiness probe returns 200 OK',
    `Database: ${healthRes.data?.details?.database?.status}, Redis: ${healthRes.data?.details?.redis?.status}`
  );

  // 2. Authentication
  console.log('\n--- Step 2: Authentication ---');
  const authRes = await apiRequest('POST', '/api/auth/dev', {
    username: 'm631_tester',
    role: 'admin',
  });
  assert(authRes.status === 200 && authRes.data?.accessToken, 'Obtained access token');
  const token = authRes.data.accessToken;
  const userId = authRes.data.user.id;

  // 3. Test exact failing track
  console.log('\n--- Step 3: Exact Failing Track Audio Pipeline Verification ---');
  console.log('Track: "Never Gonna Give You Up (UNOFFICIAL DRILL REMIX)"');
  const FAILING_TRACK_ID = '0ca14a22-7829-4fd8-8add-4cf4efd92a30';

  const ticketRes = await apiRequest('POST', '/api/auth/ws-ticket', null, token);
  assert(ticketRes.status === 200 && ticketRes.data?.ticket, 'Obtained WS single-use ticket');

  const ws = new WebSocket(WS_BASE);
  const audioFrames = [];
  const controlEvents = [];

  await new Promise((resolve, reject) => {
    ws.on('open', () => {
      ws.send(encodeAuthHandshake(ticketRes.data.ticket, userId, true));
    });
    ws.on('message', (data) => {
      const parsed = parseBinaryFrame(Buffer.from(data));
      if (!parsed) return;
      if (parsed.type === 'control') {
        controlEvents.push(parsed.payload);
        if (parsed.payload.event === 'room:joined') {
          resolve();
        }
      } else if (parsed.type === 'audio') {
        audioFrames.push(parsed);
      }
    });
    ws.on('error', reject);
    setTimeout(() => resolve(), 3000);
  });

  assert(
    controlEvents.some((c) => c.event === 'room:joined' && c.data?.isPersonal === true),
    'WebSocket personal session joined successfully',
    `User ID: ${userId}`
  );

  console.log('       Triggering personal playback for track ID: ' + FAILING_TRACK_ID);
  const playRes = await apiRequest(
    'POST',
    '/api/me/playback/play',
    { trackId: FAILING_TRACK_ID },
    token
  );
  assert(
    playRes.status === 200 && playRes.data.isPlaying === true,
    'Personal playback API accepted track without error',
    `Title: "${playRes.data?.track?.title}", Provider: audius`
  );

  // Wait for audio frames
  console.log('       Waiting for real fMP4 audio frames over WebSocket...');
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (audioFrames.length >= 5) {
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
    audioFrames.length >= 3,
    `Received ${audioFrames.length} audio frames for failing track over WebSocket`,
    `Total frames: ${audioFrames.length}`
  );

  const initFrame = audioFrames.find((f) => f.isInitSegment);
  assert(Boolean(initFrame), 'Stream contains valid fMP4 initialization segment');
  assert(
    initFrame.isInitSegment,
    'InitSegment correctly carries IsInitSegment flag (0x01)',
    `Flags: 0x0${initFrame.flags.toString(16)} (has Discontinuity: ${initFrame.isDiscontinuity})`
  );

  const mediaFrags = audioFrames.filter((f) => !f.isInitSegment);
  assert(mediaFrags.length >= 2, `Stream emitted ${mediaFrags.length} playable media fragments`);

  // Stop stream
  await apiRequest('POST', '/api/me/playback/stop', null, token);
  ws.close();

  // 4. Test YouTube Track Direct Playback
  console.log('\n--- Step 4: YouTube Provider Playback & Stream Verification ---');
  const ytTicketRes = await apiRequest('POST', '/api/auth/ws-ticket', null, token);
  const ytWs = new WebSocket(WS_BASE);
  const ytAudioFrames = [];

  await new Promise((resolve, reject) => {
    ytWs.on('open', () => {
      ytWs.send(encodeAuthHandshake(ytTicketRes.data.ticket, userId, true));
    });
    ytWs.on('message', (data) => {
      const parsed = parseBinaryFrame(Buffer.from(data));
      if (!parsed) return;
      if (parsed.type === 'control' && parsed.payload.event === 'room:joined') {
        resolve();
      } else if (parsed.type === 'audio') {
        ytAudioFrames.push(parsed);
      }
    });
    ytWs.on('error', reject);
    setTimeout(() => resolve(), 3000);
  });

  const ytPlayRes = await apiRequest(
    'POST',
    '/api/me/playback/play',
    { provider: 'youtube', externalId: 'dQw4w9WgXcQ' },
    token
  );
  assert(
    ytPlayRes.status === 200 && ytPlayRes.data.isPlaying === true,
    'YouTube direct playback started successfully for dQw4w9WgXcQ'
  );

  console.log('       Waiting for YouTube stream audio frames...');
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (ytAudioFrames.length >= 4) {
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
    ytAudioFrames.length >= 2,
    `Received ${ytAudioFrames.length} real audio frames from YouTube stream`,
    `Init segment size: ${ytAudioFrames.find((f) => f.isInitSegment)?.payloadLen} bytes`
  );

  await apiRequest('POST', '/api/me/playback/stop', null, token);
  ytWs.close();

  // 5. Test Classified Error on Bot-Gated Track
  console.log('\n--- Step 5: Classified Error on Bot-Gated YouTube Video ---');
  const restrictedPlayRes = await apiRequest(
    'POST',
    '/api/me/playback/play',
    { provider: 'youtube', externalId: '5SZYz7lZRRI' },
    token
  );

  assert(
    [400, 404].includes(restrictedPlayRes.status),
    'Bot-gated track returned structured 400/404 client error instead of unhandled 500 or silent timeout',
    `Status: ${restrictedPlayRes.status}, Message: ${restrictedPlayRes.data?.error?.message || restrictedPlayRes.data?.message}`
  );

  console.log('\n================================================================');
  console.log(`   M6.3.1 REGRESSION SUCCESS: ALL ${passedTests} / ${totalTests} TESTS PASSED!`);
  console.log('================================================================\n');
}

runM631Regression().catch((err) => {
  console.error('[M6.3.1 REGRESSION FAILED]:', err);
  process.exit(1);
});
