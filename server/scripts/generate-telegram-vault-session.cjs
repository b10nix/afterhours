/**
 * Interactive CLI helper for the operator to generate a dedicated Afterhours V2
 * User MTProto StringSession (`TELEGRAM_VAULT_STRING_SESSION`).
 *
 * SECURITY NOTES:
 * - Never run unattended / in CI. Requires an interactive TTY.
 * - Never reuse V1's `TELEGRAM_STRING_SESSION` — V2 must have its own dedicated session.
 * - Never pass `TELEGRAM_BOT_TOKEN` here; User MTProto auth is required for
 *   historical channel enumeration and large (>20MB) FLAC downloads.
 */

'use strict';

const readline = require('readline');
const { TelegramClient } = require('teleproto');
const { StringSession } = require('teleproto/sessions');

if (!process.stdin.isTTY) {
  console.error('Refusing to run: interactive TTY required for user MTProto sign-in.');
  process.exit(1);
}

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    if (!hidden) {
      rl.question(question, (answer) => resolve(String(answer || '').trim()));
      return;
    }

    const stdin = process.stdin;
    const onData = (char) => {
      const str = char.toString('utf8');
      if (str === '\r' || str === '\n' || str === '\u0004') {
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
      } else {
        process.stdout.write('*');
      }
    };
    process.stdout.write(question);
    stdin.on('data', onData);
    rl.question('', (answer) => {
      stdin.removeListener('data', onData);
      resolve(String(answer || '').trim());
    });
  });
}

async function main() {
  try {
    console.log('\n=== Afterhours V2 — Dedicated User MTProto Session Generator ===');
    console.log('NOTE: Never reuse V1 TELEGRAM_STRING_SESSION or a Bot Token.\n');

    const rawApiId = process.env.TELEGRAM_API_ID || (await ask('TELEGRAM_API_ID: '));
    const apiId = parseInt(rawApiId, 10);
    if (!Number.isInteger(apiId) || apiId <= 0) {
      throw new Error('TELEGRAM_API_ID must be a positive integer.');
    }

    const apiHash = process.env.TELEGRAM_API_HASH || (await ask('TELEGRAM_API_HASH: '));
    if (!apiHash) {
      throw new Error('TELEGRAM_API_HASH is required.');
    }

    const client = new TelegramClient(new StringSession(''), apiId, apiHash, {
      connectionRetries: 3,
    });

    await client.start({
      phoneNumber: async () => ask('Phone number (with country code, e.g. +1...): '),
      password: async () => ask('2FA password (press Enter if none): ', { hidden: true }),
      phoneCode: async () => ask('Login code received in Telegram: '),
      onError: (err) => {
        console.error('Auth error:', err?.message || err);
      },
    });

    const me = await client.getMe();
    if (me?.bot) {
      throw new Error('Authenticated entity is a bot; a User account is required.');
    }

    const sessionStr = client.session.save();
    console.log('\nAuthenticated user:', me?.username ? `@${me.username}` : String(me?.id || 'unknown'));
    console.log('\nCopy this value into deploy/.env as TELEGRAM_VAULT_STRING_SESSION (keep it secret!):\n');
    console.log(`TELEGRAM_VAULT_STRING_SESSION=${sessionStr}`);
    console.log('');

    await client.disconnect();
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error('\nFailed:', err?.message || err);
  process.exit(1);
});
