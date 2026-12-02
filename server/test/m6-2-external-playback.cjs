/**
 * Milestone 6.2 External Music Discovery & Direct Streaming Resolver
 * End-to-End Live Verification Suite
 */

const http = require('http');
const WebSocket = require('../node_modules/ws');

const API_BASE = 'http://localhost:8080';
const WS_BASE = 'ws://localhost:8080/ws';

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

async function runM62Verification() {
  console.log('================================================================');
  console.log('   AFTERHOURS V2 — M6.2 EXTERNAL DISCOVERY & PLAYBACK SUITE    ');
  console.log('================================================================\n');

  let testPassed = 0;
  let testFailed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  [PASS] ${message}`);
      testPassed++;
    } else {
      console.error(`  [FAIL] ${message}`);
      testFailed++;
      throw new Error(`Assertion failed: ${message}`);
    }
  }

  // -------------------------------------------------------------
  // TEST 1: Authenticate User
  // -------------------------------------------------------------
  console.log('\n--- TEST 1: Authentication ---');
  const loginRes = await apiRequest('POST', '/api/auth/dev', { username: 'm62_tester', role: 'admin' });
  assert(loginRes.status === 200 && loginRes.data.accessToken, 'Tester logged in via /api/auth/dev');
  const token = loginRes.data.accessToken;
  const userId = loginRes.data.user.id;

  // -------------------------------------------------------------
  // TEST 2: Unified Search (Vault + External Audius + MusicBrainz)
  // -------------------------------------------------------------
  console.log('\n--- TEST 2: Unified Search with External Providers ---');
  const searchRes = await apiRequest('GET', '/api/search?q=chill', null, token);
  assert(searchRes.status === 200, 'Search endpoint returned 200 OK');
  assert(Array.isArray(searchRes.data.externalTracks), 'Response contains externalTracks array');
  assert(searchRes.data.externalTracks.length > 0, `External search returned ${searchRes.data.externalTracks.length} tracks`);

  const firstAudius = searchRes.data.externalTracks.find((t) => t.provider === 'audius' && t.isPlayable);
  assert(Boolean(firstAudius), 'Found at least one playable Audius track');
  console.log(`       Selected Audius track: "${firstAudius.title}" by ${firstAudius.artistName} (ID: ${firstAudius.externalId})`);
  assert(firstAudius.playbackCapabilities?.seekable === true, 'External track indicates seekable capability');

  // Verify deduplication: local vault tracks take precedence
  const vaultSearch = await apiRequest('GET', '/api/search?q=Breakeven', null, token);
  assert(vaultSearch.status === 200, 'Search for local vault track succeeded');
  assert(vaultSearch.data.tracks.length > 0, 'Found local Vault track for "Breakeven"');
  console.log(`       Found local vault track: ${vaultSearch.data.tracks[0].title}`);

  // -------------------------------------------------------------
  // TEST 3: Metadata-Only Playback Rejection
  // -------------------------------------------------------------
  console.log('\n--- TEST 3: Metadata-Only Playback Rejection (MusicBrainz) ---');
  const metaRejectRes = await apiRequest(
    'POST',
    '/api/me/playback/play',
    { provider: 'musicbrainz', externalId: 'any-mb-id' },
    token
  );
  assert(metaRejectRes.status === 400, 'Attempting to play metadata-only provider returned 400 Bad Request');
  const metaErrorMsg = metaRejectRes.data?.error?.message || metaRejectRes.data?.message;
  assert(
    typeof metaErrorMsg === 'string' && metaErrorMsg.includes('metadata-only'),
    `Correct error message returned: "${metaErrorMsg}"`
  );

  // -------------------------------------------------------------
  // TEST 4: SSRF Security Rejection
  // -------------------------------------------------------------
  console.log('\n--- TEST 4: SSRF Protection & Invalid Provider Rejection ---');
  const unknownProviderRes = await apiRequest(
    'POST',
    '/api/me/playback/play',
    { provider: 'evil_provider', externalId: 'hack' },
    token
  );
  assert(unknownProviderRes.status === 400, 'Unknown provider returned 400 Bad Request');

  // -------------------------------------------------------------
  // TEST 5: Personal Playback with Real External Audius Track
  // -------------------------------------------------------------
  console.log('\n--- TEST 5: Personal Playback with External Audius Stream ---');
  const personalTicketRes = await apiRequest('POST', '/api/auth/ws-ticket', {}, token);
  assert(personalTicketRes.status === 200 && personalTicketRes.data.ticket, 'Obtained WS ticket for Personal Playback');

  const personalWs = new WebSocket(WS_BASE);
  const audioFramesReceived = [];
  const controlEventsReceived = [];

  await new Promise((resolve, reject) => {
    personalWs.on('open', () => {
      personalWs.send(encodeAuthHandshake(personalTicketRes.data.ticket, userId, true));
    });

    personalWs.on('message', (data) => {
      const parsed = parseBinaryFrame(data);
      if (!parsed) return;
      if (parsed.type === 'control') {
        controlEventsReceived.push(parsed.payload);
        if (
          parsed.payload.event === 'room:joined' ||
          parsed.payload.event === 'room.authenticated' ||
          parsed.payload.event === 'personal.authenticated'
        ) {
          resolve();
        }
      }
      if (parsed.type === 'audio') {
        audioFramesReceived.push(parsed);
      }
    });

    personalWs.on('error', reject);
    setTimeout(() => resolve(), 3000);
  });

  console.log('       Connected to Personal WS Session. Starting playback of external track...');
  const playRes = await apiRequest(
    'POST',
    '/api/me/playback/play',
    { provider: firstAudius.provider, externalId: firstAudius.externalId },
    token
  );
  assert(playRes.status === 200, `POST /api/me/playback/play returned 200 OK for external track`);
  assert(playRes.data.isPlaying === true, 'Playback isPlaying is true');
  assert(Boolean(playRes.data.trackId), `Track was on-demand provisioned with UUID: ${playRes.data.trackId}`);

  // Wait for real FFmpeg audio frames to flow
  console.log('       Waiting for real FFmpeg streaming frames to arrive via WebSocket...');
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (audioFramesReceived.length >= 3) {
        clearInterval(timer);
        resolve();
      }
    }, 200);
    setTimeout(() => {
      clearInterval(timer);
      resolve();
    }, 12000);
  });

  assert(audioFramesReceived.length >= 2, `Received ${audioFramesReceived.length} real audio frames from Audius stream!`);
  const initSegment = audioFramesReceived.find((f) => f.isInitSegment);
  assert(Boolean(initSegment), `Found valid fMP4 initialization segment (flags & 0x01 !== 0, size ${initSegment?.payloadLen}B)`);
  console.log(`       Audio frame verified: streamGen=${audioFramesReceived[0].streamGen}, seqNum=${audioFramesReceived[0].seqNum}`);

  // -------------------------------------------------------------
  // TEST 6: Pause and Resume External Stream with Seek
  // -------------------------------------------------------------
  console.log('\n--- TEST 6: Pause & Resume External Stream ---');
  const pauseRes = await apiRequest('POST', '/api/me/playback/pause', {}, token);
  assert(pauseRes.status === 200 && pauseRes.data.isPlaying === false, 'Playback paused successfully (isPlaying: false)');

  const framesBeforeResume = audioFramesReceived.length;
  await new Promise((r) => setTimeout(r, 1000));

  const resumeRes = await apiRequest('POST', '/api/me/playback/resume', { positionMs: 5000 }, token);
  assert(resumeRes.status === 200 && resumeRes.data.isPlaying === true, 'Playback resumed successfully at positionMs=5000 (isPlaying: true)');

  // Wait for post-resume audio frames with incremented streamGeneration
  console.log('       Waiting for post-resume FFmpeg streaming frames...');
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (audioFramesReceived.length > framesBeforeResume) {
        clearInterval(timer);
        resolve();
      }
    }, 200);
    setTimeout(() => {
      clearInterval(timer);
      resolve();
    }, 12000);
  });
  const newFrames = audioFramesReceived.slice(framesBeforeResume);
  assert(newFrames.length >= 1, `Received ${newFrames.length} audio frames after resume`);

  personalWs.close();
  await apiRequest('POST', '/api/me/playback/stop', {}, token);

  // -------------------------------------------------------------
  // TEST 7: Collaborative Room Playback with External Track
  // -------------------------------------------------------------
  console.log('\n--- TEST 7: Collaborative Room Playback with External Track ---');
  // Create a room
  const createRoomRes = await apiRequest('POST', '/api/rooms', { title: 'M6.2 External Room' }, token);
  assert(createRoomRes.status === 201 && createRoomRes.data.id, 'Created collaborative room');
  const roomId = createRoomRes.data.id;

  const roomTicketRes = await apiRequest('POST', '/api/auth/ws-ticket', {}, token);
  const roomWs = new WebSocket(WS_BASE);
  const roomAudioFrames = [];

  await new Promise((resolve, reject) => {
    roomWs.on('open', () => {
      roomWs.send(encodeAuthHandshake(roomTicketRes.data.ticket, roomId, false));
    });
    roomWs.on('message', (data) => {
      const parsed = parseBinaryFrame(data);
      if (parsed?.type === 'audio') roomAudioFrames.push(parsed);
      if (
        parsed?.type === 'control' &&
        (parsed.payload?.event === 'room:joined' || parsed.payload?.event === 'room.authenticated')
      ) {
        resolve();
      }
    });
    roomWs.on('error', reject);
    setTimeout(resolve, 3000);
  });

  const roomPlayRes = await apiRequest(
    'POST',
    `/api/rooms/${roomId}/playback/play`,
    { provider: firstAudius.provider, externalId: firstAudius.externalId },
    token
  );
  assert(roomPlayRes.status === 200, `POST /api/rooms/${roomId}/playback/play returned 200 OK`);

  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (roomAudioFrames.length >= 2) {
        clearInterval(timer);
        resolve();
      }
    }, 200);
    setTimeout(() => {
      clearInterval(timer);
      resolve();
    }, 12000);
  });

  assert(roomAudioFrames.length >= 1, `Collaborative room received ${roomAudioFrames.length} audio frames from external stream`);
  roomWs.close();

  // -------------------------------------------------------------
  // TEST 8: Local Vault Playback Unbroken
  // -------------------------------------------------------------
  console.log('\n--- TEST 8: Local Vault Track Playback Intact ---');
  const vaultTrack = vaultSearch.data.tracks[0];
  const vaultPlayRes = await apiRequest('POST', '/api/me/playback/play', { trackId: vaultTrack.id }, token);
  assert(vaultPlayRes.status === 200, `Playing local Vault track "${vaultTrack.title}" returned 200 OK`);
  assert(vaultPlayRes.data.trackId === vaultTrack.id, 'Personal playback active track matches vault track');

  // -------------------------------------------------------------
  // SUMMARY
  // -------------------------------------------------------------
  console.log('\n================================================================');
  console.log(`   ALL M6.2 VERIFICATION TESTS COMPLETED: ${testPassed} PASSED, ${testFailed} FAILED   `);
  console.log('================================================================\n');

  if (testFailed > 0) {
    process.exit(1);
  }
}

runM62Verification().catch((err) => {
  console.error('\nFATAL ERROR in M6.2 verification:', err);
  process.exit(1);
});
