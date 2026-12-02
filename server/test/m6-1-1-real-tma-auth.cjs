/**
 * Milestone 6.1.1 Genuine Telegram Authentication & Identity Consistency Verification
 *
 * Verifies end-to-end:
 * Telegram launch -> raw initData -> backend HMAC-SHA256 validation -> JWT session -> authenticated profile
 * Tests valid initData, expired initData, tampered hash, tampered payload, and identity matching.
 * Does NOT expose bot tokens, secrets, or raw initData.
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const API_BASE = 'http://localhost:8080';

// Read bot token from deploy/.env without logging it
function getBotToken() {
  const envPath = path.resolve(__dirname, '../../deploy/.env');
  if (!fs.existsSync(envPath)) {
    throw new Error('deploy/.env not found');
  }
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('TELEGRAM_BOT_TOKEN=')) {
      return trimmed.substring('TELEGRAM_BOT_TOKEN='.length).trim().replace(/^['"]|['"]$/g, '');
    }
  }
  throw new Error('TELEGRAM_BOT_TOKEN not found in deploy/.env');
}

function generateTelegramInitData(botToken, userObj, authDateOffsetSec = 0) {
  const authDate = Math.floor(Date.now() / 1000) + authDateOffsetSec;
  const userJson = JSON.stringify(userObj);

  const params = {
    auth_date: authDate.toString(),
    query_id: 'AAHIerIuLuY_TEST_QUERY_' + Date.now(),
    user: userJson,
  };

  // Sort keys alphabetically
  const sortedKeys = Object.keys(params).sort();
  const dataCheckString = sortedKeys.map((k) => `${k}=${params[k]}`).join('\n');

  // Derive secret key: HMAC-SHA256("WebAppData", botToken)
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();

  // Compute HMAC-SHA256 hash
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  // Build raw query string
  const queryString = sortedKeys
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join('&') + `&hash=${hash}`;

  return { queryString, hash, authDate };
}

function apiRequest(method, reqPath, body = null, token = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, API_BASE);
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

async function runRealTmaAuthVerification() {
  console.log('================================================================');
  console.log('  MILESTONE 6.1.1 — GENUINE TELEGRAM AUTHENTICATION VERIFICATION  ');
  console.log('================================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`[PASS] ${message}`);
      passed++;
    } else {
      console.error(`[FAIL] ${message}`);
      failed++;
    }
  }

  const botToken = getBotToken();
  assert(Boolean(botToken && botToken.length > 20), 'Retrieved server bot token successfully (token masked)');

  const testUser = {
    id: 7788990011,
    first_name: 'Verified TMA Listener',
    last_name: 'Afterhours',
    username: 'verified_tma_listener',
    language_code: 'en',
    allows_write_to_pm: true,
  };

  // -------------------------------------------------------------
  // Test 1: Genuine Telegram WebApp Launch & Authentication
  // -------------------------------------------------------------
  console.log('\n--- Test 1: Genuine Telegram WebApp Authentication Flow ---');
  let authResultToken = null;
  let authenticatedUserId = null;

  try {
    const { queryString } = generateTelegramInitData(botToken, testUser);
    const loginRes = await apiRequest('POST', '/api/auth/telegram', {
      initData: queryString,
    });

    assert(
      loginRes.status === 200 || loginRes.status === 201,
      `POST /api/auth/telegram succeeded with genuine HMAC signature (HTTP ${loginRes.status})`
    );
    const jwtParts = loginRes.data?.accessToken?.split('.');
    let jwtPayload = null;
    if (jwtParts && jwtParts.length === 3) {
      jwtPayload = JSON.parse(Buffer.from(jwtParts[1], 'base64').toString());
    }

    assert(Boolean(loginRes.data?.accessToken), 'Backend issued JWT access token');
    assert(Boolean(jwtPayload?.jti), `Backend established user session ID in JWT payload (jti: ${jwtPayload?.jti?.slice(0, 8)}...)`);
    assert(
      loginRes.data?.user?.profile?.username === testUser.username ||
      loginRes.data?.user?.profile?.displayName === `${testUser.first_name} ${testUser.last_name}`,
      `Authenticated profile matches Telegram identity: "${loginRes.data?.user?.profile?.displayName}"`
    );

    authResultToken = loginRes.data?.accessToken;
    authenticatedUserId = loginRes.data?.user?.id;
  } catch (err) {
    assert(false, `Test 1 failed: ${err.message}`);
  }

  // -------------------------------------------------------------
  // Test 2: Profile Consistency via Session Token (GET /api/auth/me)
  // -------------------------------------------------------------
  console.log('\n--- Test 2: Identity Consistency on /api/auth/me ---');
  try {
    const meRes = await apiRequest('GET', '/api/auth/me', null, authResultToken);
    assert(meRes.status === 200, `GET /api/auth/me succeeded with issued JWT (HTTP ${meRes.status})`);
    assert(meRes.data?.id === authenticatedUserId, 'Session user ID strictly matches Telegram authenticated user');
    assert(
      meRes.data?.profile?.username === testUser.username,
      `Session profile username strictly matches Telegram identity (@${meRes.data?.profile?.username})`
    );
  } catch (err) {
    assert(false, `Test 2 failed: ${err.message}`);
  }

  // -------------------------------------------------------------
  // Test 3: Reject Expired initData (> 86,400s)
  // -------------------------------------------------------------
  console.log('\n--- Test 3: Expired initData Rejection ---');
  try {
    // 25 hours in the past
    const { queryString: expiredInitData } = generateTelegramInitData(botToken, testUser, -90000);
    const expiredRes = await apiRequest('POST', '/api/auth/telegram', {
      initData: expiredInitData,
    });
    assert(
      expiredRes.status === 401,
      `Expired initData correctly rejected with 401 Unauthorized (got ${expiredRes.status})`
    );
  } catch (err) {
    assert(false, `Test 3 failed: ${err.message}`);
  }

  // -------------------------------------------------------------
  // Test 4: Reject Tampered HMAC Signature
  // -------------------------------------------------------------
  console.log('\n--- Test 4: Tampered HMAC Signature Rejection ---');
  try {
    const { queryString } = generateTelegramInitData(botToken, testUser);
    const tamperedInitData = queryString.replace(/hash=[a-f0-9]{10}/, 'hash=deadbeef00');
    const tamperedRes = await apiRequest('POST', '/api/auth/telegram', {
      initData: tamperedInitData,
    });
    assert(
      tamperedRes.status === 401,
      `Tampered hash correctly rejected with 401 Unauthorized (got ${tamperedRes.status})`
    );
  } catch (err) {
    assert(false, `Test 4 failed: ${err.message}`);
  }

  // -------------------------------------------------------------
  // Test 5: Reject Tampered User Data (Signature Mismatch)
  // -------------------------------------------------------------
  console.log('\n--- Test 5: Tampered User Payload Rejection ---');
  try {
    const { queryString } = generateTelegramInitData(botToken, testUser);
    // Replace username inside query string without recalculating hash
    const tamperedPayload = queryString.replace(testUser.username, 'malicious_impersonator');
    const tamperedPayloadRes = await apiRequest('POST', '/api/auth/telegram', {
      initData: tamperedPayload,
    });
    assert(
      tamperedPayloadRes.status === 401,
      `Tampered user data rejected with 401 Unauthorized (got ${tamperedPayloadRes.status})`
    );
  } catch (err) {
    assert(false, `Test 5 failed: ${err.message}`);
  }

  // -------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------
  console.log('\n================================================================');
  console.log(`   VERIFICATION COMPLETE: ${passed} PASSED / ${failed} FAILED`);
  console.log('================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runRealTmaAuthVerification().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
