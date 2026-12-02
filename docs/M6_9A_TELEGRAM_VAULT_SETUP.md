# M6.9A — Telegram Vault MTProto Adapter & Secure Setup Guide

**Milestone:** M6.9A (Telegram Vault Adapter & Inventory Schema)  
**Channel:** `-1004414876471`  
**MTProto Client:** `teleproto` (actively maintained GramJS fork) in-process inside `afterhours-server`  
**Authentication Mode:** Dedicated **User MTProto Session** (`TELEGRAM_VAULT_STRING_SESSION`)

---

## 1. Architecture & Isolation Guarantees

1. **V1 Session Conflict Prevention:**
   - V1 Telethon uses `TELEGRAM_STRING_SESSION`.
   - V2 explicitly uses a separate environment variable: `TELEGRAM_VAULT_STRING_SESSION` (and **never** reads `TELEGRAM_STRING_SESSION`).
   - Never copy V1's session string into V2. Running two processes concurrently with the same Telegram MTProto auth key triggers `AUTH_KEY_DUPLICATED` and invalidates the session.
2. **User MTProto Session Only (Not Bot API):**
   - `TELEGRAM_BOT_TOKEN` remains strictly reserved for Telegram Mini App `initData` HMAC authentication.
   - `TelegramVaultAdapter` never authenticates with `TELEGRAM_BOT_TOKEN` and explicitly disconnects/rejects if `me.bot === true`.
   - A User MTProto session is required for historical channel enumeration (`iterMessages`) and large (`>20 MB`) FLAC downloads.
3. **Disconnected / No-Op Default State:**
   - When `TELEGRAM_VAULT_STRING_SESSION` (or `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_VAULT_CHAT_ID`) is unset, `TelegramVaultAdapter` remains in `connectionState = 'unconfigured'` without making outbound Telegram connections.
   - Existing local filesystem Vault scanning (`GET /api/admin/vault/tracks`, `POST /api/admin/vault/import`) and playback resolution continue working unchanged.

---

## 2. Database Schema Delivered in M6.9A

Migration: `TelegramVaultInventorySchema1700000000008` ([1700000000008-TelegramVaultInventorySchema.ts](file:///c:/Users/ASUS/Documents/Afterhours/afterhours-v2/server/src/database/migrations/1700000000008-TelegramVaultInventorySchema.ts))

- `vault_inventory_items`: Tracks discovered Vault channel messages with `UNIQUE ("chat_id", "message_id")`, MTProto file metadata (`telegram_document_id`, `access_hash`, `file_unique_id`, `mime_type`, `file_size_bytes`, `duration_sec`, `filename`), verification fields (`sha256`, `scan_status`, `import_status`), and provenance (`track_id`, `imported_by_user_id`, timestamps).
- `vault_scan_checkpoints`: Tracks scan cursor (`last_scanned_message_id`, `highest_seen_message_id`, counts, status) keyed by `chat_id`.
- `track_sources` extensions: Adds nullable `telegram_chat_id`, `telegram_message_id`, and `telegram_file_unique_id` + partial index.
- `media_assets`: Adds `MediaStorageBackend.Telegram` (`'telegram'`) alongside `'local_disk'`.

---

## 3. Secure Setup Procedure (Operator Action Required)

When you are ready to connect V2 to Vault channel `-1004414876471`:

1. Obtain `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` from [https://my.telegram.org](https://my.telegram.org).
2. Confirm the target Telegram **user account** is a member/admin of channel `-1004414876471` (capable of reading history and downloading audio documents).
3. Run the interactive session generator **locally** in your own terminal (never commit or share the output):

   ```bash
   cd afterhours-v2/server
   node scripts/generate-telegram-vault-session.cjs
   ```

4. Complete the phone number, login code, and optional 2FA prompt directly in your terminal.
5. Add the variables to `afterhours-v2/deploy/.env` (never commit `.env`):

   ```env
   TELEGRAM_API_ID=your_numeric_api_id
   TELEGRAM_API_HASH=your_api_hash
   TELEGRAM_VAULT_CHAT_ID=-1004414876471
   TELEGRAM_VAULT_STRING_SESSION=your_newly_generated_user_session
   ```

6. Rebuild/restart only `afterhours-server`:

   ```bash
   docker --context default compose -f deploy/docker-compose.yml up -d --build --no-deps server
   ```

7. Verify via Admin API (`GET /api/admin/vault/status` with an Admin JWT):
   - Confirm `telegramVault.connectionState === "connected"`
   - Confirm `telegramVault.account.isBot === false`
   - Confirm `telegramVault.channelInfo.accessConfirmed === true`

---

## 4. Mandatory M6.9B Pre-Gate: Large-FLAC Stability Benchmark

Before starting **M6.9B (Historical Inventory Scan & Admin UI)** or **M6.9C (Download & Catalog Ingestion)**, execute and verify the `teleproto` large-file benchmark against `-1004414876471`:

1. **Test Sample:** Download at least 3 lossless FLAC messages `>= 80–100 MB` from `-1004414876471` using `teleproto` inside the `afterhours-server` container environment.
2. **Metrics to Record:**
   - End-to-end download completion rate (zero truncated/0-byte files; SHA-256 stability across repeat download).
   - Average throughput (MB/s) and chunk retry / `FloodWaitError` behavior.
   - Peak Node.js RSS memory delta during concurrent/sequential FLAC download (must remain bounded with disk streaming, not buffering multi-hundred-MB files in RAM).
   - Server event-loop health during download (`GET /api/health/ready` stays responsive).
3. **Fallback Trigger:** If `teleproto` exhibits repeated DC connection drops, memory spikes, or stalled `>100 MB` FLAC transfers, switch the download worker to the **Python Telethon Sidecar** fallback documented in `M6_9_ARCHITECTURE_REVIEW.md` §3 before M6.9B/C.
