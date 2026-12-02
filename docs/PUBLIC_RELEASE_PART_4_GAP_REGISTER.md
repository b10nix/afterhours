# Public Release Part 4 — Gap Register

**Date:** 2026-12-01  
**Status:** No Open Critical or High Gaps

| ID | Area | Description | Severity | Status | Notes |
|---|---|---|---|---|---|
| P4-GAP-01 | WebSocket Handshake | Suspended users / revoked sessions were not checked on WS ticket consumption, and active WS connections were not closed on suspension/revocation. | High | **Closed** | Fixed in `ws-message-router.service.ts`, `ws-broadcaster.service.ts`, and `auth.service.ts`. |
| P4-GAP-02 | Rate Limiting | Global `RateLimitGuard` ran before route-level `JwtAuthGuard`, causing `req.user` to be `undefined` and falling back to IP-based buckets. | High | **Closed** | Fixed in `rate-limit.guard.ts` via verified JWT extraction (`rate-limit.guard.spec.ts`). |
| P4-GAP-03 | CORS Preflight | `X-Admin-CSRF` missing from `allowedHeaders` in `main.ts`. | Medium | **Closed** | Added to `main.ts`. |
| P4-GAP-04 | Admin User Management | Missing Admin user directory, detail view, suspend/reactivate with reason, and session revocation UI/API. | Medium | **Closed** | Implemented in `AdminUsersController`, `AdminUsersService`, and `AdminUsersSection.tsx`. |
| P4-GAP-05 | Production VPS Verification | Production `CORS_ORIGINS`, TLS, and live VPS rate-limit tuning remain out of scope for local dev milestone. | Low (Deferred) | **Deferred to Deployment** | Intentional local-development boundary. |
