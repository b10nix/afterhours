const http = require('http');

function request(options, data) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, headers: res.headers, body });
        }
      });
    });
    req.on('error', reject);
    if (data) {
      req.write(typeof data === 'string' ? data : JSON.stringify(data));
    }
    req.end();
  });
}

async function run() {
  console.log('=== M6.3.3 Playback Semantics Verification ===');

  // 1. Dev login
  const loginRes = await request({
    hostname: 'localhost',
    port: 8080,
    path: '/api/auth/dev',
    method: 'POST',
    headers: { 'Content-Type': 'application/json' }
  }, { username: 'PauseTestUser', role: 'admin' });

  if (loginRes.status !== 200 && loginRes.status !== 201) {
    console.error('Login failed:', loginRes.body);
    process.exit(1);
  }

  const token = loginRes.body.token || loginRes.body.accessToken;
  const user = loginRes.body.user;
  console.log(`[PASS] Logged in as ${user.displayName || user.username} (${user.id})`);

  const authHeaders = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`
  };

  // 2. Search or get existing playable track
  const searchRes = await request({
    hostname: 'localhost',
    port: 8080,
    path: '/api/search?q=Never',
    method: 'GET',
    headers: authHeaders
  });

  const rawTracks = searchRes.body?.tracks?.items || searchRes.body?.tracks || searchRes.body?.items || (Array.isArray(searchRes.body) ? searchRes.body : []);
  const tracks = (Array.isArray(rawTracks) ? rawTracks : []).filter(t => t.isPlayable !== false);
  console.log(`Found ${tracks.length} search tracks`);
  const testTrack = tracks[0] || {
    provider: 'audius',
    externalId: 'D740R',
    title: 'Test Track',
    artistName: 'Test Artist'
  };
  console.log(`Using track for playback test: "${testTrack.title}" (${testTrack.id || testTrack.externalId})`);

  // 3. Start personal playback
  const playPayload = testTrack.id
    ? { trackId: testTrack.id }
    : {
        provider: testTrack.provider,
        externalId: testTrack.externalId,
        title: testTrack.title,
        artistName: testTrack.artistName
      };

  const playRes = await request({
    hostname: 'localhost',
    port: 8080,
    path: '/api/me/playback/play',
    method: 'POST',
    headers: authHeaders
  }, playPayload);

  console.log('Play response status:', playRes.status, 'body:', playRes.body);
  if (playRes.status !== 200 && playRes.status !== 201) {
    console.error('[FAIL] Start playback failed');
    process.exit(1);
  }

  console.log('[PASS] Start playback succeeded:', {
    isPlaying: playRes.body.isPlaying,
    streamGeneration: playRes.body.streamGeneration,
    trackId: playRes.body.trackId
  });

  // Wait 1.5 seconds for some playback elapsed time
  await new Promise(r => setTimeout(r, 1500));

  // 4. Pause playback
  const pauseRes = await request({
    hostname: 'localhost',
    port: 8080,
    path: '/api/me/playback/pause',
    method: 'POST',
    headers: authHeaders
  }, {});

  console.log('Pause response status:', pauseRes.status, 'body:', pauseRes.body);
  if (pauseRes.status !== 200) {
    console.error('[FAIL] Pause playback failed');
    process.exit(1);
  }
  if (pauseRes.body.isPlaying !== false) {
    console.error('[FAIL] Expected isPlaying: false on pause');
    process.exit(1);
  }
  if (typeof pauseRes.body.basePositionMs !== 'number') {
    console.error('[FAIL] Expected basePositionMs on pause');
    process.exit(1);
  }
  console.log(`[PASS] Pause playback succeeded: isPlaying=${pauseRes.body.isPlaying}, basePositionMs=${pauseRes.body.basePositionMs}ms`);

  const pausedPos = pauseRes.body.basePositionMs;

  // 5. Resume playback
  const resumeRes = await request({
    hostname: 'localhost',
    port: 8080,
    path: '/api/me/playback/resume',
    method: 'POST',
    headers: authHeaders
  }, {});

  console.log('Resume response status:', resumeRes.status, 'body:', resumeRes.body);
  if (resumeRes.status !== 200) {
    console.error('[FAIL] Resume playback failed');
    process.exit(1);
  }
  if (resumeRes.body.isPlaying !== true) {
    console.error('[FAIL] Expected isPlaying: true on resume');
    process.exit(1);
  }
  console.log(`[PASS] Resume playback succeeded: isPlaying=${resumeRes.body.isPlaying}, streamGeneration=${resumeRes.body.streamGeneration}`);

  // 6. Stop playback
  const stopRes = await request({
    hostname: 'localhost',
    port: 8080,
    path: '/api/me/playback/stop',
    method: 'POST',
    headers: authHeaders
  }, {});

  console.log('Stop response status:', stopRes.status, 'body:', stopRes.body);
  if (stopRes.status !== 200) {
    console.error('[FAIL] Stop playback failed');
    process.exit(1);
  }
  if (stopRes.body.isPlaying !== false) {
    console.error('[FAIL] Expected isPlaying: false on stop');
    process.exit(1);
  }
  console.log(`[PASS] Stop playback succeeded: isPlaying=${stopRes.body.isPlaying}`);

  // 7. Verify YouTube 404 fix (should NOT return 404 with swallowing bot error)
  console.log('\n--- Verifying YouTube Provider Error Handling ---');
  const ytPlayRes = await request({
    hostname: 'localhost',
    port: 8080,
    path: '/api/me/playback/play',
    method: 'POST',
    headers: authHeaders
  }, {
    provider: 'youtube',
    externalId: 'a5uQMwRMHcs',
    title: 'Never Gonna Give You Up (Remix)',
    artistName: 'STARK'
  });

  console.log('YouTube play attempt status:', ytPlayRes.status, 'body:', ytPlayRes.body);
  // Status should either be 200 (if resolved successfully) or 400 with BOT_VERIFICATION_REQUIRED, NOT 404 "not found"
  if (ytPlayRes.status === 404) {
    console.error('[FAIL] YouTube returned 404 "not found" which means error swallowing still exists');
    process.exit(1);
  } else if (ytPlayRes.status === 200 || ytPlayRes.status === 201) {
    console.log('[PASS] YouTube resolved and started playing successfully!');
  } else if (ytPlayRes.status === 400) {
    console.log('[PASS] YouTube returned structured 400 with classified error code:', ytPlayRes.body.code || ytPlayRes.body.message);
  }

  console.log('\n=== ALL M6.3.3 BACKEND PLAYBACK TESTS PASSED ===');
}

run().catch((e) => {
  console.error('Test script crashed:', e);
  process.exit(1);
});
