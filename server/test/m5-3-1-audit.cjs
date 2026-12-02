/**
 * Milestone 5.3.1 Security & Playback Context Audit
 * Two-User Personal Playback Isolation & Collaborative Room Regression
 */

const http = require('http');
const WebSocket = require('../node_modules/ws');

const API_BASE = 'http://localhost:8080';
const WS_BASE = 'ws://localhost:8080/ws';

const TRACK_ALICE = 'd4e3a00e-283c-459e-a315-05b265324445'; // "Breakeven" by The Script
const TRACK_BOB = 'd728de15-da28-4eb9-80ca-2f3745b2f7f9';   // "What the Hell" by Avril Lavigne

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
    // Control / System Event (6-byte header: 1B version, 1B opcode, 4B uint32 BE length)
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
    // Audio Frame (32-byte header)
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

async function runAudit() {
  console.log('================================================================');
  console.log('   AFTERHOURS V2 — M5.3.1 SECURITY & REGRESSION AUDIT SUITE    ');
  console.log('================================================================\n');

  // -------------------------------------------------------------
  // STEP 1: Authenticate Alice and Bob
  // -------------------------------------------------------------
  console.log('[1/5] Authenticating Alice (admin) and Bob (user)...');
  const aliceLogin = await apiRequest('POST', '/api/auth/dev', { username: 'alice_audit', role: 'admin' });
  const bobLogin = await apiRequest('POST', '/api/auth/dev', { username: 'bob_audit', role: 'user' });

  if (aliceLogin.status !== 200 || !aliceLogin.data.accessToken) {
    throw new Error(`Alice authentication failed: ${JSON.stringify(aliceLogin)}`);
  }
  if (bobLogin.status !== 200 || !bobLogin.data.accessToken) {
    throw new Error(`Bob authentication failed: ${JSON.stringify(bobLogin)}`);
  }

  const aliceToken = aliceLogin.data.accessToken;
  const aliceUser = aliceLogin.data.user;
  const bobToken = bobLogin.data.accessToken;
  const bobUser = bobLogin.data.user;

  console.log(`✓ Alice authenticated: ID=${aliceUser.id}, Username=@${aliceUser.profile.username}, Role=${aliceUser.globalRole}`);
  console.log(`✓ Bob authenticated: ID=${bobUser.id}, Username=@${bobUser.profile.username}, Role=${bobUser.globalRole}`);

  // -------------------------------------------------------------
  // STEP 2: Personal Listening Two-User Isolation (Alice Plays, Bob Tests)
  // -------------------------------------------------------------
  console.log('\n[2/5] Testing Two-User Personal Playback Isolation (Alice Plays)...');

  // Stop any existing personal playback first
  await apiRequest('POST', '/api/me/playback/stop', {}, aliceToken);
  await apiRequest('POST', '/api/me/playback/stop', {}, bobToken);

  // 1. Alice starts real Vault track ("Breakeven")
  console.log('-> Alice starts personal playback of track "Breakeven" (ID: ' + TRACK_ALICE + ')...');
  const aliceStartRes = await apiRequest('POST', '/api/me/playback/play', { trackId: TRACK_ALICE }, aliceToken);
  if (aliceStartRes.status !== 200) {
    throw new Error(`Alice failed to start personal playback: ${JSON.stringify(aliceStartRes)}`);
  }
  console.log(`✓ Alice personal playback started. Generation=${aliceStartRes.data.streamGeneration}, isPlaying=${aliceStartRes.data.isPlaying}`);

  // 2. Bob tries to retrieve Alice's personal playback state
  console.log("-> Checking if Bob's GET /api/me/playback leaks Alice's state...");
  const bobGetRes = await apiRequest('GET', '/api/me/playback', null, bobToken);
  console.log(`  Bob GET /api/me/playback status: ${bobGetRes.status}`);
  if (bobGetRes.data && bobGetRes.data.isPlaying && bobGetRes.data.trackId === TRACK_ALICE) {
    throw new Error("SECURITY VIOLATION: Bob retrieved Alice's personal playback state!");
  }
  console.log(`✓ PASS: Bob's playback state is isolated (Bob isPlaying: ${bobGetRes.data ? bobGetRes.data.isPlaying : 'none'})`);

  // Bob tries query parameters / route spoofing
  const bobSpoofRes = await apiRequest('GET', `/api/me/playback?userId=${aliceUser.id}`, null, bobToken);
  if (bobSpoofRes.data && bobSpoofRes.data.isPlaying && bobSpoofRes.data.trackId === TRACK_ALICE) {
    throw new Error("SECURITY VIOLATION: Bob bypassed isolation via ?userId query spoofing!");
  }
  console.log("✓ PASS: Bob cannot inspect Alice's playback state via query parameters.");

  // 3. Bob tries to pause or stop Alice's playback
  console.log("-> Checking if Bob can pause or stop Alice's playback...");
  await apiRequest('POST', '/api/me/playback/pause', {}, bobToken);
  const aliceStateCheck = await apiRequest('GET', '/api/me/playback', null, aliceToken);
  if (!aliceStateCheck.data || !aliceStateCheck.data.isPlaying) {
    throw new Error("SECURITY VIOLATION: Bob successfully paused Alice's personal playback!");
  }
  console.log("✓ PASS: Bob cannot pause Alice's personal playback (Alice is still playing).");

  await apiRequest('POST', '/api/me/playback/stop', {}, bobToken);
  const aliceStateCheck2 = await apiRequest('GET', '/api/me/playback', null, aliceToken);
  if (!aliceStateCheck2.data || !aliceStateCheck2.data.isPlaying) {
    throw new Error("SECURITY VIOLATION: Bob successfully stopped Alice's personal playback!");
  }
  console.log("✓ PASS: Bob cannot stop Alice's personal playback (Alice is still playing).");

  // 4. WebSocket Stream Isolation: Bob tries to spoof sessionId to Alice's stream
  console.log("-> Checking WebSocket isolation: Bob attempts to connect to Alice's personal stream channel...");
  const bobTicketRes = await apiRequest('POST', '/api/auth/ws-ticket', {}, bobToken);
  if (bobTicketRes.status !== 200 || !bobTicketRes.data.ticket) {
    throw new Error(`Failed to issue WS ticket for Bob: ${JSON.stringify(bobTicketRes)}`);
  }
  const bobTicket = bobTicketRes.data.ticket;

  // Bob connects to /ws and attempts AuthHandshake with { ticket: bobTicket, sessionId: aliceUser.id, isPersonal: true }
  const bobSpoofResult = await new Promise((resolve) => {
    const ws = new WebSocket(WS_BASE);
    let rejectedCode = null;
    let rejectedReason = null;
    let receivedAudio = false;

    ws.on('open', () => {
      // Send spoofed handshake
      const handshake = encodeAuthHandshake(bobTicket, aliceUser.id, true);
      ws.send(handshake);
    });

    ws.on('message', (data) => {
      const frame = parseBinaryFrame(Buffer.from(data));
      if (frame && frame.type === 'audio') {
        receivedAudio = true;
      }
    });

    ws.on('close', (code, reason) => {
      rejectedCode = code;
      rejectedReason = reason.toString('utf8');
      resolve({ closed: true, rejectedCode, rejectedReason, receivedAudio });
    });

    setTimeout(() => {
      try { ws.close(); } catch {}
      resolve({ closed: false, rejectedCode, rejectedReason, receivedAudio });
    }, 2500);
  });

  console.log(`  Bob spoofed connection outcome: closed=${bobSpoofResult.closed}, code=${bobSpoofResult.rejectedCode}, reason="${bobSpoofResult.rejectedReason}"`);
  if (!bobSpoofResult.closed || bobSpoofResult.rejectedCode !== 4001 || bobSpoofResult.receivedAudio) {
    throw new Error(`SECURITY VIOLATION: Server allowed Bob to connect to Alice's personal stream! (Code: ${bobSpoofResult.rejectedCode})`);
  }
  console.log("✓ PASS: Gateway strictly rejected Bob's unauthorized personal session connection with Close Code 4001.");

  // Alice connects to her own stream to verify valid streaming
  console.log("-> Verifying Alice receives her own personal audio stream frames...");
  const aliceTicketRes = await apiRequest('POST', '/api/auth/ws-ticket', {}, aliceToken);
  const aliceTicket = aliceTicketRes.data.ticket;

  const aliceStreamResult = await new Promise((resolve) => {
    const ws = new WebSocket(WS_BASE);
    let joined = false;
    let audioFramesCount = 0;
    let hasInitSegment = false;

    ws.on('open', () => {
      const handshake = encodeAuthHandshake(aliceTicket, aliceUser.id, true);
      ws.send(handshake);
    });

    ws.on('message', (data) => {
      const frame = parseBinaryFrame(Buffer.from(data));
      if (frame) {
        if (frame.type === 'control' && frame.payload && frame.payload.event === 'room:joined') {
          joined = true;
        }
        if (frame.type === 'audio') {
          audioFramesCount++;
          if (frame.isInitSegment) hasInitSegment = true;
        }
      }
    });

    setTimeout(() => {
      try { ws.close(); } catch {}
      resolve({ joined, audioFramesCount, hasInitSegment });
    }, 3000);
  });

  console.log(`  Alice stream: joined=${aliceStreamResult.joined}, audioFrames=${aliceStreamResult.audioFramesCount}, hasInitSegment=${aliceStreamResult.hasInitSegment}`);
  if (!aliceStreamResult.joined || aliceStreamResult.audioFramesCount === 0 || !aliceStreamResult.hasInitSegment) {
    throw new Error("Alice failed to receive her personal audio stream!");
  }
  console.log(`✓ PASS: Alice received verified fMP4 audio stream (${aliceStreamResult.audioFramesCount} frames with InitSegment).`);

  // Stop Alice's personal playback
  await apiRequest('POST', '/api/me/playback/stop', {}, aliceToken);

  // -------------------------------------------------------------
  // STEP 3: Personal Listening Reverse Isolation (Bob Plays, Alice Tests)
  // -------------------------------------------------------------
  console.log('\n[3/5] Testing Reverse Isolation (Bob Starts Personal Playback)...');
  const bobStartRes = await apiRequest('POST', '/api/me/playback/play', { trackId: TRACK_BOB }, bobToken);
  if (bobStartRes.status !== 200) {
    throw new Error(`Bob failed to start personal playback: ${JSON.stringify(bobStartRes)}`);
  }
  console.log(`✓ Bob personal playback started. Generation=${bobStartRes.data.streamGeneration}, isPlaying=${bobStartRes.data.isPlaying}`);

  const aliceCheckBobState = await apiRequest('GET', '/api/me/playback', null, aliceToken);
  if (aliceCheckBobState.data && aliceCheckBobState.data.isPlaying && aliceCheckBobState.data.trackId === TRACK_BOB) {
    throw new Error("SECURITY VIOLATION: Alice retrieved Bob's personal playback state!");
  }
  console.log("✓ PASS: Alice cannot retrieve Bob's personal playback state.");

  // Stop Bob's personal playback
  await apiRequest('POST', '/api/me/playback/stop', {}, bobToken);

  // -------------------------------------------------------------
  // STEP 4: Collaborative Room Regression (Alice Host, Bob Member)
  // -------------------------------------------------------------
  console.log('\n[4/5] Testing Collaborative Room Regression (Alice Host, Bob Member)...');

  // Alice creates a room
  console.log('-> Alice creates collaborative room "Audit Room M5.3.1"...');
  const createRoomRes = await apiRequest('POST', '/api/rooms', {
    title: 'Audit Room M5.3.1',
    isPrivate: false,
    maxMembers: 10,
  }, aliceToken);

  if (createRoomRes.status !== 201 || !createRoomRes.data.id) {
    throw new Error(`Failed to create room: ${JSON.stringify(createRoomRes)}`);
  }
  const roomId = createRoomRes.data.id;
  console.log(`✓ Room created with UUID: ${roomId} (Host: Alice)`);

  // Alice connects to room WS
  const aliceRoomTicketRes = await apiRequest('POST', '/api/auth/ws-ticket', {}, aliceToken);
  const aliceRoomWs = new WebSocket(WS_BASE);
  const aliceRoomEvents = [];
  const aliceAudioFrames = [];

  aliceRoomWs.on('open', () => {
    aliceRoomWs.send(encodeAuthHandshake(aliceRoomTicketRes.data.ticket, roomId, false));
  });
  aliceRoomWs.on('message', (data) => {
    const frame = parseBinaryFrame(Buffer.from(data));
    if (frame) {
      if (frame.type === 'control') aliceRoomEvents.push(frame.payload);
      if (frame.type === 'audio') aliceAudioFrames.push(frame);
    }
  });

  // Bob connects to room WS as listener member
  const bobRoomTicketRes = await apiRequest('POST', '/api/auth/ws-ticket', {}, bobToken);
  const bobRoomWs = new WebSocket(WS_BASE);
  const bobRoomEvents = [];
  const bobAudioFrames = [];

  bobRoomWs.on('open', () => {
    bobRoomWs.send(encodeAuthHandshake(bobRoomTicketRes.data.ticket, roomId, false));
  });
  bobRoomWs.on('message', (data) => {
    const frame = parseBinaryFrame(Buffer.from(data));
    if (frame) {
      if (frame.type === 'control') bobRoomEvents.push(frame.payload);
      if (frame.type === 'audio') bobAudioFrames.push(frame);
    }
  });

  // Wait 1.5s for WebSocket handshakes to settle
  await new Promise((r) => setTimeout(r, 1500));

  console.log(`-> Alice starts collaborative room playback of "${TRACK_ALICE}"...`);
  const roomPlayRes = await apiRequest('POST', `/api/rooms/${roomId}/playback/play`, {
    trackId: TRACK_ALICE,
  }, aliceToken);

  if (roomPlayRes.status !== 200) {
    throw new Error(`Room playback failed: ${JSON.stringify(roomPlayRes)}`);
  }
  console.log(`✓ Room playback started. Generation=${roomPlayRes.data.streamGeneration}, isPlaying=${roomPlayRes.data.isPlaying}`);

  // Wait 3.5s for audio frames to stream to both Alice and Bob
  await new Promise((r) => setTimeout(r, 3500));

  console.log(`  Alice room audio frames received: ${aliceAudioFrames.length}`);
  console.log(`  Bob room audio frames received: ${bobAudioFrames.length}`);

  if (aliceAudioFrames.length === 0 || bobAudioFrames.length === 0) {
    throw new Error("Collaborative audio frames were not synchronized to both host and member!");
  }
  console.log("✓ PASS: Both Alice (Host) and Bob (Member) received synchronized collaborative audio frames.");

  // Test Pause Permissions: Bob (non-host) tries to pause the room
  console.log("-> Checking permissions: Bob attempts to pause collaborative room playback...");
  const bobPauseRes = await apiRequest('POST', `/api/rooms/${roomId}/playback/pause`, {}, bobToken);
  console.log(`  Bob pause status code: ${bobPauseRes.status} (${bobPauseRes.data ? bobPauseRes.data.message : ''})`);
  if (bobPauseRes.status !== 403) {
    throw new Error(`SECURITY VIOLATION: Non-host Bob was permitted to pause room playback! (Status: ${bobPauseRes.status})`);
  }
  console.log("✓ PASS: Non-host member Bob rejected with 403 Forbidden when attempting to pause room.");

  // Alice pauses room playback
  console.log("-> Alice (Host) pauses room playback...");
  const alicePauseRes = await apiRequest('POST', `/api/rooms/${roomId}/playback/pause`, {}, aliceToken);
  if (alicePauseRes.status !== 200 || alicePauseRes.data.isPlaying !== false) {
    throw new Error(`Alice failed to pause room playback: ${JSON.stringify(alicePauseRes)}`);
  }
  console.log("✓ PASS: Host Alice successfully paused room playback.");

  // Alice resumes room playback
  console.log("-> Alice (Host) resumes room playback...");
  const aliceResumeRes = await apiRequest('POST', `/api/rooms/${roomId}/playback/resume`, {}, aliceToken);
  if (aliceResumeRes.status !== 200 || aliceResumeRes.data.isPlaying !== true) {
    throw new Error(`Alice failed to resume room playback: ${JSON.stringify(aliceResumeRes)}`);
  }
  console.log(`✓ PASS: Host Alice successfully resumed room playback (Generation: ${aliceResumeRes.data.streamGeneration}).`);

  // Clean up WebSockets
  try { aliceRoomWs.close(); } catch {}
  try { bobRoomWs.close(); } catch {}

  // -------------------------------------------------------------
  // STEP 5: Personal Playback into Room Cross-Contamination Test
  // -------------------------------------------------------------
  console.log('\n[5/5] Testing Room Cross-Contamination (Personal Playback while Room is Active)...');
  // Alice starts Personal Playback while room is running
  await apiRequest('POST', '/api/me/playback/play', { trackId: TRACK_BOB }, aliceToken);

  // Check room playback state: room should still be tracking TRACK_ALICE, NOT TRACK_BOB
  const roomCheck = await apiRequest('GET', `/api/rooms/${roomId}`, null, aliceToken);
  if (roomCheck.data.playback && roomCheck.data.playback.trackId === TRACK_BOB) {
    throw new Error("CROSS-CONTAMINATION: Alice's personal track contaminated the collaborative room!");
  }
  console.log("✓ PASS: Alice's personal playback did NOT broadcast into or contaminate the active Room.");

  // Clean up
  await apiRequest('POST', '/api/me/playback/stop', {}, aliceToken);
  await apiRequest('POST', `/api/rooms/${roomId}/playback/stop`, {}, aliceToken);

  console.log('\n================================================================');
  console.log('   ALL AUDIT VERIFICATIONS PASSED CLEANLY (100% SUCCESS)        ');
  console.log('================================================================\n');
}

runAudit().catch((err) => {
  console.error('\n❌ AUDIT FAILED WITH ERROR:', err);
  process.exit(1);
});
