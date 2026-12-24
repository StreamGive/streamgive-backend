# Security Overview for Operators

This document provides a high-level summary of security controls in StreamGive. Each control is explained with links to detailed documentation and the configuration setting that changes its behavior.

## Signature Verification

**What it does:** Ensures that admin and owner API requests are signed with a valid Stellar keypair, preventing unauthorized access to privileged operations.

**How it works:** Both admin and owner authentication require requests to be signed using SEP-53 message signing. The signature covers the HTTP method, URL, timestamp, and request body hash, binding the signature to a specific request and preventing replay attacks.

**Configuration:**

- Admin authentication: Set `ADMIN_ADDRESS` or `ADMIN_ADDRESSES` (comma-separated list) with Stellar public keys allowed to perform admin operations.
- Owner authentication: Verifies any valid Stellar address provided in `x-owner-address` header against the owner field in the resource being accessed.

**More details:** See [middleware/adminAuth.ts](../src/middleware/adminAuth.ts) and [middleware/ownerAuth.ts](../src/middleware/ownerAuth.ts)

## Webhook URL Validation

**What it does:** Prevents webhook destinations from pointing to internal/private network addresses that could expose sensitive infrastructure.

**How it works:** Webhook destination URLs are validated to reject localhost, private IP ranges (RFC 1918), and other non-routable addresses before they are saved or used.

**Configuration:** Webhook URL validation is always active and cannot be disabled. Only publicly routable HTTP/HTTPS URLs are accepted.

**More details:** See [WEBHOOKS.md](./WEBHOOKS.md#webhook-destinations)

## Rate Limits

**What it does:** Protects the API from abuse by limiting the number of requests a client can make within a time window.

**How it works:** Rate limiting is applied per-route and per-client, using configurable thresholds to prevent excessive API usage that could degrade service availability.

**Configuration:** Set `RATE_LIMIT_MAX` and `RATE_LIMIT_WINDOW_MS` environment variables to control the maximum number of requests and the time window (in milliseconds) for rate limiting.

**More details:** Rate limiting is enforced at the API gateway level before requests reach route handlers.

## Metrics Token

**What it does:** Protects the metrics endpoint from unauthorized access, ensuring that operational metrics are only visible to authorized monitoring systems.

**How it works:** Requests to the `/metrics` endpoint must include a valid bearer token in the `Authorization` header. Without the correct token, metrics are not exposed.

**Configuration:** Set `METRICS_TOKEN` environment variable with a secure random token. If not set, the metrics endpoint is accessible without authentication (suitable for local development only).

**More details:** The metrics endpoint exposes Prometheus-compatible metrics for monitoring application health and performance.

## Replay Prevention

**What it does:** Prevents captured signed requests from being replayed by an attacker within the timestamp validity window.

**How it works:** A replay store (in-memory by default, Redis-backed for production) tracks recently seen signatures by their unique combination of address, method, URL, and timestamp. Duplicate signatures are rejected even if the timestamp is still valid.

**Configuration:**

- Clock skew tolerance: `MAX_CLOCK_SKEW_MS` is set to 5 minutes (hardcoded in middleware)
- Replay store: Can be replaced with a Redis-backed store using `setAdminReplayStore()` and `setOwnerReplayStore()` functions

**More details:** See [middleware/replayStore.ts](../src/middleware/replayStore.ts) and the signature verification implementation in [middleware/signatureVerifier.ts](../src/middleware/signatureVerifier.ts)
