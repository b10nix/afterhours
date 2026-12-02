# Public Release Part 4 — Security Audit & Hardening Report

**Date:** 2026-12-01  
**Scope:** Local development repository (`C:\Users\ASUS\Documents\Afterhours\afterhours-v2`)  
**Status:** PASS (Critical/High findings remediated)

---

## 1. Executive Summary

A source-level and runtime security audit was performed across authentication, session management, WebSocket authorization, rate limiting, CORS/CSRF protections, R2 backup privacy, and administrative user governance. Two High-severity gaps and two Medium-severity gaps were identified and fixed.

---

## 2. Audit Findings & Remediations

| ID | Severity | Component | Finding | Remediation |
|---|---|---|---|---|
| SEC-01 | **High** | `server/src/rooms/gateway/ws-message-router.service.ts`, `ws-broadcaster.service.ts`, `auth.service.ts` | `WsMessageRouterService.handleAuthHandshake()` consumed single-use WS tickets without verifying whether the user account was suspended or whether the issuing `UserSession` had been revoked, and there was no immediate disconnect for already-open WebSockets on suspension/revocation. | Added `AuthService.isUserActiveAndSessionValid(userId, sessionId)` check in `handleAuthHandshake` (closing with `WsCloseCode.Unauthorized` if suspended/revoked), added `WsBroadcasterService.disconnectUser()` to immediately terminate active WS connections on Admin suspension/session revocation, and added suspension check in `AuthService.loginWithDev()`. |
| SEC-02 | **High** | `server/src/common/rate-limit/rate-limit.guard.ts` | `RateLimitGuard` is registered globally as `APP_GUARD` and runs before route-level `@UseGuards(JwtAuthGuard)`. Because `req.user` was `undefined` at that phase, authenticated routes always fell back to `ip:<ip>` instead of `user:<userId>`. | Added `extractVerifiedUserId(req)` using `JwtService.verify()` on Bearer tokens / `sat` or `session_token` cookies so non-auth routes accurately key by `user:<userId>`, while `auth` and `admin_auth` remain keyed by `ip:<ip>`. |
| SEC-03 | **Medium** | `server/src/main.ts` | CORS `allowedHeaders` omitted `X-Admin-CSRF`, which would block cross-origin preflight requests for Admin web mutations when explicit `CORS_ORIGINS` are configured. | Added `'X-Admin-CSRF'` to `allowedHeaders` in `main.ts`. |
| SEC-04 | **Medium** | `server/src/admin/` & `client/src/components/admin/` | No administrative user directory, sanitized detail inspection, suspension workflow with mandatory reason, or bulk session revocation existed. | Implemented `UserSuspensionMetadata1700000000021` migration, `AdminUsersService`, `AdminUsersController` (`/api/admin/users/*`), `adminUsersApi`, and `AdminUsersSection.tsx` with full `AdminAuditService` logging. |

---

## 3. Verified Existing Controls

- **Telegram `initData` validation (`TelegramValidatorService`):** Enforces HMAC-SHA256 verification, duplicate-parameter rejection, `auth_date` replay window (`86400s`), and future-timestamp clock skew bounds (`60s`).
- **Independent Admin Web Auth (`AdminWebAuthService` & `AdminAuthController`):** Uses Argon2id (`memoryCost: 65536, timeCost: 3, parallelism: 1`), 5-attempt lockout for 15 minutes, 12-hour HttpOnly `ah_admin_session` cookie, `ah_admin_csrf` + `x-admin-csrf` double-submit CSRF protection with `Origin`/`Referer` verification on mutations, and full audit logging.
- **Audit Redaction (`AdminAuditService`):** Recursively redacts cookies, secrets, tokens, passwords, API keys, signed URLs, and Deezer ARLs before persistence.
- **Private R2 Backups (`PostgresBackupService`):** Uploads PostgreSQL custom-format dumps directly to private R2 keys (`r2.writeFromFile`) with streaming SHA-256 verification and zero public ACLs or public URLs.
