/**
 * Milestone 6.1 — Telegram Mini App Integration & Mobile Runtime Live Audit
 *
 * Verifies:
 * 1. Gateway & Static Assets: Serving index.html with Telegram SDK script and compiled assets.
 * 2. Telegram Auth Protocol: POST /api/auth/telegram rejecting forged/empty payloads.
 * 3. Health & Gateway Routing: Backend readiness and WebSocket endpoints.
 * 4. Production Bundle Integrity: Inspects compiled bundle for TelegramService and BackButton logic.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const API_BASE = 'http://localhost:8080';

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

async function runM61Audit() {
  console.log('================================================================');
  console.log('   AFTERHOURS V2 — MILESTONE 6.1 TMA RUNTIME & INTEGRATION AUDIT  ');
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

  // -------------------------------------------------------------
  // Phase 1: Gateway & Static Asset Verification
  // -------------------------------------------------------------
  console.log('--- Phase 1: Gateway Serving & HTML SDK Verification ---');
  try {
    const htmlRes = await apiRequest('GET', '/');
    assert(htmlRes.status === 200, `Gateway serves index.html with 200 OK (got ${htmlRes.status})`);
    assert(
      typeof htmlRes.data === 'string' && htmlRes.data.includes('https://telegram.org/js/telegram-web-app.js'),
      'index.html contains Telegram WebApp SDK script tag'
    );
    assert(
      typeof htmlRes.data === 'string' && htmlRes.data.includes('id="root"'),
      'index.html contains root container mount point'
    );
  } catch (err) {
    assert(false, `Phase 1 failed: ${err.message}`);
  }

  // -------------------------------------------------------------
  // Phase 2: Backend Health & API Gateway
  // -------------------------------------------------------------
  console.log('\n--- Phase 2: Health Readiness & Gateway Forwarding ---');
  try {
    const healthRes = await apiRequest('GET', '/api/health/ready');
    assert(healthRes.status === 200, `Backend /api/health/ready returns 200 OK (got ${healthRes.status})`);
    assert(healthRes.data?.isReady === true, `Backend isReady is true (got ${healthRes.data?.isReady})`);
  } catch (err) {
    assert(false, `Phase 2 failed: ${err.message}`);
  }

  // -------------------------------------------------------------
  // Phase 3: Telegram Authentication Endpoint Validation
  // -------------------------------------------------------------
  console.log('\n--- Phase 3: Telegram Auth Endpoint Security & Validation ---');
  try {
    // 3a. Empty body
    const emptyRes = await apiRequest('POST', '/api/auth/telegram', {});
    assert(
      emptyRes.status === 400 || emptyRes.status === 401,
      `POST /api/auth/telegram with empty body correctly rejected (${emptyRes.status})`
    );

    // 3b. Forged / invalid initData string
    const forgedRes = await apiRequest('POST', '/api/auth/telegram', {
      initData: 'query_id=forged&user=%7B%22id%22%3A999%7D&hash=invalid_hash_signature',
    });
    assert(
      forgedRes.status === 401 || forgedRes.status === 500,
      `POST /api/auth/telegram with invalid signature rejected (${forgedRes.status})`
    );

    // 3c. Malformed JSON
    const malformedRes = await apiRequest('POST', '/api/auth/telegram', {
      initData: 'not_a_valid_query_string',
    });
    assert(
      malformedRes.status === 401 || malformedRes.status === 400 || malformedRes.status === 500,
      `POST /api/auth/telegram with malformed string rejected (${malformedRes.status})`
    );
  } catch (err) {
    assert(false, `Phase 3 failed: ${err.message}`);
  }

  // -------------------------------------------------------------
  // Phase 4: Production Bundle Audit
  // -------------------------------------------------------------
  console.log('\n--- Phase 4: Client Production Bundle Code Audit ---');
  try {
    const distDir = path.resolve(__dirname, '../../client/dist/assets');
    const files = fs.readdirSync(distDir);
    const jsFiles = files.filter((f) => f.endsWith('.js'));
    assert(jsFiles.length > 0, `Found ${jsFiles.length} JS bundle chunks in dist/assets`);

    let foundTgService = false;
    let foundBackButton = false;
    let foundViewportSync = false;

    for (const jsFile of jsFiles) {
      const content = fs.readFileSync(path.join(distDir, jsFile), 'utf8');
      if (content.includes('isTelegramMiniApp') || content.includes('viewportChanged')) {
        foundTgService = true;
      }
      if (content.includes('BackButton') || content.includes('dismissTopOverlay')) {
        foundBackButton = true;
      }
      if (content.includes('--tg-viewport-height') || content.includes('--app-height')) {
        foundViewportSync = true;
      }
    }

    assert(foundTgService, 'Production bundle includes TelegramService and WebApp event bindings');
    assert(foundBackButton, 'Production bundle includes Telegram BackButton synchronization');
    assert(foundViewportSync, 'Production bundle includes dynamic viewport CSS bindings');
  } catch (err) {
    assert(false, `Phase 4 failed: ${err.message}`);
  }

  // -------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------
  console.log('\n================================================================');
  console.log(`   AUDIT COMPLETE: ${passed} PASSED / ${failed} FAILED`);
  console.log('================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runM61Audit().catch((err) => {
  console.error('Fatal audit error:', err);
  process.exit(1);
});
