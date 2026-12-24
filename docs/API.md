# StreamGive REST API

Reference for the HTTP endpoints registered by the backend. Except for health
checks and metrics, all routes are mounted under `/v1`.

Replace angle-bracket placeholders (`<UUID>`, `<STELLAR_PUBLIC_KEY>`, etc.) with
real values. All timestamps are ISO 8601 strings unless explicitly noted as Unix
milliseconds.

> For copy-ready `curl` commands and sample responses for every public endpoint,
> see [API examples](API-EXAMPLES.md).

## Contents

- [Pagination](#pagination)
- [Authentication](#authentication)
  - [Admin signature](#admin-signature)
  - [Owner signature](#owner-signature)
- [HTTP error contract](#http-error-contract)
- [Caching and conditional requests](#caching-and-conditional-requests)
- [Integer and amount representation](#integer-and-amount-representation)
- [Donors](#donors)
- [Donor email alerts](#donor-email-alerts)
- [Health and metrics](#health-and-metrics)
- [NGOs](#ngos)
- [Streams](#streams)
- [Admin](#admin)

---

## Pagination

All cursor endpoints accept an integer `limit` from `1` to `100` (default: `100`).
Omit `cursor` for the first page, then pass the previous response's `nextCursor`
unchanged while keeping the same filters and sort order. Cursors are exclusive
UUIDs pointing to the last returned row. Stop when `nextCursor` is `null`, even
if the page returns exactly `limit` items.

| `GET` endpoint                 | Default / max | Cursor / offset semantics                                                                  | End of results / unknown cursor                                         |
| ------------------------------ | ------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `/v1/streams`                  | `100` / `100` | Stream UUID, newest first                                                                  | `hasMore: false, nextCursor: null`                                      |
| `/v1/streams/:id/activity`     | `100` / `100` | Event UUID, newest first                                                                   | `hasMore: false, nextCursor: null`. Unknown UUID returns `400`.         |
| `/v1/donors`                   | `100` / `100` | Donor UUID in the requested ranking                                                        | `nextCursor: null`. Cursor outside ranking returns `400`.               |
| `/v1/donors/:address/activity` | `100` / `100` | Event UUID, newest first                                                                   | `hasMore: false, nextCursor: null`. Unknown UUID returns `400`.         |
| `/v1/ngos`                     | `100` / `100` | NGO UUID in the selected sort and search                                                   | `nextCursor: null`                                                      |
| `/v1/ngos/all`                 | `100` / `100` | NGO UUID, newest first                                                                     | `nextCursor: null`                                                      |
| `/v1/ngos/:id/donors`          | `100` / `100` | Donor UUID, ascending by ID                                                                | `nextCursor: null`                                                      |
| `/v1/admin/dead-letters`       | `100` / `100` | Dead-letter UUID, newest first                                                             | `hasMore: false, nextCursor: null`. Unknown UUID returns an empty page. |
| `/v1/admin/notification-logs`  | `100` / `100` | Log UUID, newest first                                                                     | `hasMore: false, nextCursor: null`. Unknown UUID returns an empty page. |
| `/v1/ngo-applications`         | `100` / `100` | `offset` (default `0`, max `10000`). Advance by the number of items returned in each page. | Stop on an empty page or when the next offset reaches `total`.          |

- `GET /v1/ngos/:id` embeds up to 10 recent streams and returns
  `recentStreamsNextCursor` when more exist. Pass it to `GET /v1/streams`
  filtered to the same NGO.
- The donor CSV export streams the full result using internal batching.
- Other unpaged list endpoints do not accept a continuation token.

---

## Authentication

Endpoints are **Public**, **Admin signature**, or **Owner signature**.
Unknown routes return `404 {"error":"not_found"}`.

### Shared signing rules (SEP-53)

Both admin and owner signatures sign the same canonical payload string:

```text
METHOD:URL:TIMESTAMP:BODY_HASH
```

---

## HTTP error contract

Errors are JSON bodies of the form `{ "error": "<code>" }`. Besides the
per-endpoint errors below, these codes can be returned by many routes.

| Status | Body                                       | When it is returned                                                                                                                                                                                    |
| ------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `503`  | `{ "error": "maintenance" }`               | `MAINTENANCE_MODE` is on and the request is a write (any method other than `GET`, `HEAD` or `OPTIONS`). Sent with a `Retry-After: 300` header; reads keep working.                                     |
| `503`  | `{ "error": "admin_auth_not_configured" }` | An admin route was called while no admin addresses are configured on the server (neither `ADMIN_ADDRESSES` nor `ADMIN_ADDRESS` is set), so no signature can be verified. This is a server setup error. |

Application and NGO owner routes also return these codes:

| Status | Body                                         | When it is returned                                                                        |
| ------ | -------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `403`  | `{ "error": "ngo_not_verified" }`            | An NGO owner calls an owner route before the NGO has been verified.                        |
| `409`  | `{ "error": "already_approved" }`            | An NGO submits an application while its owner address already belongs to a verified NGO.   |
| `409`  | `{ "error": "application_already_pending" }` | An NGO submits an application while another application for that owner address is pending. |
| `409`  | `{ "error": "already_reviewed" }`            | An admin tries to approve or reject an application that has already been reviewed.         |
| `409`  | `{ "error": "contact_email_unverified" }`    | An admin tries to approve or reject an application before its contact email is verified.   |
| `409`  | `{ "error": "not_pending" }`                 | An admin tries to remove an application that is no longer pending.                         |

The NGO application challenge and submit routes (`POST /v1/ngo-applications/challenge`, then `POST /v1/ngo-applications`) also return these codes. Both are returned by the submit route:

| Status | Body                                          | When it is returned                                                                                                                                                                     |
| ------ | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `{ "error": "invalid_or_expired_challenge" }` | The submitted `challenge` does not exist, was issued for a different `ownerAddress`, has expired, or was already used by another submission. Request a new challenge and sign it again. |
| `401`  | `{ "error": "invalid_signature" }`            | The `signature` is not a valid SEP-53 signature by `ownerAddress` over the challenge `message`. The challenge is not consumed, so it can be retried until it expires.                   |

The time series route (`GET /v1/impact/{ngoId}/timeseries`) also returns these codes. Both bodies include `maxDays` (currently `90`):

| Status | Body                                            | When it is returned                                                      |
| ------ | ----------------------------------------------- | ------------------------------------------------------------------------ |
| `400`  | `{ "error": "invalid_range", "maxDays": 90 }`   | The resolved range is empty because `from` is after `to`.                |
| `400`  | `{ "error": "range_too_large", "maxDays": 90 }` | The resolved range spans more than `maxDays` days (both ends inclusive). |

The admin dead letter routes (`GET /v1/admin/dead-letters/{id}` and `POST /v1/admin/dead-letters/{id}/resolve`) also return these codes:

| Status | Body                                                                                              | When it is returned                                                     |
| ------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `404`  | `{ "error": "dead_letter_not_found" }`                                                            | No dead letter exists for `id`. Returned by both routes.                |
| `409`  | `{ "error": "dead_letter_already_resolved", "message": "Dead letter has already been resolved" }` | The resolve route is called for a dead letter that is already resolved. |

---

## Donors

### `GET /v1/donors/{address}/ngos`

Lists the distinct NGOs supported by a donor, including stream counts and
committed and withdrawn totals grouped by token. This endpoint is **Public**.

#### Path Parameters

| Parameter | Type     | Description                          |
| --------- | -------- | ------------------------------------ |
| `address` | `string` | Donor's Stellar G... public address. |

#### Sample Response (`200 OK`)

```json
{
  "ngos": [
    {
      "ngoId": "615297bf-55ff-48ef-a9fe-04ebde4ef80e",
      "name": "Clean Water Initiative",
      "displayName": null,
      "ownerAddress": "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR",
      "verified": true,
      "streamCount": 1,
      "activeStreamCount": 1,
      "totalsByToken": [
        {
          "tokenAddress": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
          "committed": "5500000000",
          "withdrawn": "500000000"
        }
      ]
    }
  ]
}
```

#### Errors

| Status | Body                             | When                                      |
| ------ | -------------------------------- | ----------------------------------------- |
| `400`  | `{ "error": "invalid_request" }` | `address` is not a valid Stellar address. |
| `404`  | `{ "error": "not_found" }`       | No donor exists for `address`.            |

### `GET /v1/donors/{address}/activity`

Lists the stored events for all of a donor's streams, newest first. This
endpoint is **Public**.

#### Path Parameters

| Parameter | Type     | Description                          |
| --------- | -------- | ------------------------------------ |
| `address` | `string` | Donor's Stellar G... public address. |

#### Query Parameters

| Parameter | Type      | Default | Description                                       |
| --------- | --------- | ------- | ------------------------------------------------- |
| `limit`   | `integer` | `100`   | Page size from `1` to `100`.                      |
| `cursor`  | `string`  | —       | Event UUID from the previous page's `nextCursor`. |

#### Sample Response (`200 OK`)

```json
{
  "events": [
    {
      "id": "8d1f6c0e-3b2a-4f5e-9c7d-1a2b3c4d5e6f",
      "type": "created",
      "streamId": "1234",
      "ledger": 123450,
      "txHash": "<TRANSACTION_HASH>",
      "payload": {
        "donor": "GDFJHLAXAUMHA4OWPOB4P7YO72AQR2HMIUYFOXLXE2DZGM633K7HZDQP",
        "ngo": "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR"
      },
      "createdAt": "2026-12-17T13:00:00.000Z"
    }
  ],
  "hasMore": false,
  "nextCursor": null
}
```

The `streamId` is returned as a string, or `null` for events without a stream.
When `hasMore` is true, pass `nextCursor` unchanged to request the next page.

#### Errors

| Status | Body                             | When                                                          |
| ------ | -------------------------------- | ------------------------------------------------------------- |
| `400`  | `{ "error": "invalid_request" }` | Invalid `address`, `limit`, `cursor`, or unknown cursor UUID. |
| `404`  | `{ "error": "not_found" }`       | No donor exists for `address`.                                |

---

## Donor email alerts

### `POST /v1/donors/{address}/email-alerts`

Registers an email address for stream alerts and sends a confirmation link.
Alerts are not sent until the email is confirmed.

#### Authentication

Requires an **Owner signature** using `x-owner-address`, `x-owner-timestamp`,
and `x-owner-signature`. The signer must be the same Stellar address as
`address`. See [shared signing rules](#shared-signing-rules-sep-53).

#### Path Parameters

| Parameter | Type     | Description                          |
| --------- | -------- | ------------------------------------ |
| `address` | `string` | Donor's Stellar G... public address. |

#### Request Body

| Field   | Type     | Constraints / Description                  |
| ------- | -------- | ------------------------------------------ |
| `email` | `string` | Valid email address, up to 254 characters. |

Unknown body fields are rejected.

```json
{ "email": "donor@example.org" }
```

#### Sample Responses

`202 Accepted` when a confirmation email is sent:

```json
{ "status": "verification_sent" }
```

`200 OK` when this email is already verified for the donor:

```json
{ "status": "already_verified" }
```

#### Errors

| Status | Body                                     | When                                                          |
| ------ | ---------------------------------------- | ------------------------------------------------------------- |
| `400`  | `{ "error": "invalid_request" }`         | Invalid address or email, or an unexpected body field.        |
| `401`  | `{ "error": "unauthorized" }`            | Missing or invalid owner signature headers.                   |
| `401`  | `{ "error": "invalid_owner_address" }`   | `x-owner-address` is not a valid Stellar address.             |
| `401`  | `{ "error": "stale_signature" }`         | Signature timestamp is invalid or outside the allowed window. |
| `401`  | `{ "error": "timestamp_unit_mismatch" }` | Timestamp is supplied in seconds instead of milliseconds.     |
| `401`  | `{ "error": "replayed_signature" }`      | The same signature was already used.                          |
| `403`  | `{ "error": "forbidden" }`               | Signer address does not match the path `address`.             |
| `502`  | `{ "error": "email_send_failed" }`       | The confirmation email could not be sent.                     |
| `503`  | `{ "error": "email_not_configured" }`    | Email delivery is not configured.                             |

### `GET /v1/donor-email-alerts/verify`

Displays a confirmation form for the emailed token. This endpoint is
**Public** and requires no signature; possession of the confirmation token is
required. Loading the form does not consume the token, which prevents mail
scanners and link previews from confirming the address.

#### Query Parameters

| Parameter | Type     | Description                                                      |
| --------- | -------- | ---------------------------------------------------------------- |
| `token`   | `string` | One-time URL-safe token from the email link (16–128 characters). |

#### Sample Response (`200 OK`)

Returns `text/html; charset=utf-8` containing a confirmation form. The form
submits the token to `POST /v1/donor-email-alerts/verify`.

```html
<!doctype html>
<html lang="en">
  <meta charset="utf-8" />
  <title>Confirm email alerts</title>
  <p>Confirm email alerts for your StreamGive streams.</p>
  <form method="post" action="/v1/donor-email-alerts/verify?token=...">
    <button type="submit">Confirm</button>
  </form>
</html>
```

#### Errors

| Status | Body                                      | When                |
| ------ | ----------------------------------------- | ------------------- |
| `400`  | `{ "error": "invalid_or_expired_token" }` | Token is malformed. |

### `POST /v1/donor-email-alerts/verify`

Confirms the email alert subscription. This endpoint is **Public** and
requires no signature; possession of the one-time confirmation token is
required.

#### Query Parameters

| Parameter | Type     | Description                                                      |
| --------- | -------- | ---------------------------------------------------------------- |
| `token`   | `string` | One-time URL-safe token from the email link (16–128 characters). |

#### Sample Response (`200 OK`)

```json
{ "verified": true }
```

#### Errors

| Status | Body                                      | When                                          |
| ------ | ----------------------------------------- | --------------------------------------------- |
| `400`  | `{ "error": "invalid_or_expired_token" }` | Token is malformed, expired, or already used. |

### `GET /v1/donor-email-alerts/unsubscribe`

Allows an email link recipient to unsubscribe from donor stream alerts. This
endpoint is **Public** and does not require a signature.

#### Query Parameters

| Parameter | Type     | Description                                     |
| --------- | -------- | ----------------------------------------------- |
| `token`   | `string` | URL-safe unsubscribe token (16–128 characters). |

#### Sample Response (`200 OK`)

Returns `text/html; charset=utf-8` with a confirmation that the subscription
has been removed.

```html
<!doctype html>
<html lang="en">
  <title>Unsubscribed</title>
  <p>You will no longer get StreamGive stream alerts at this address.</p>
</html>
```

#### Errors

| Status | Body                           | When                |
| ------ | ------------------------------ | ------------------- |
| `400`  | `{ "error": "invalid_token" }` | Token is malformed. |

### `POST /v1/donor-email-alerts/unsubscribe`

Provides RFC 8058 one-click unsubscribe support for mail clients. This endpoint
is **Public** and does not require a signature.

#### Query Parameters

| Parameter | Type     | Description                                     |
| --------- | -------- | ----------------------------------------------- |
| `token`   | `string` | URL-safe unsubscribe token (16–128 characters). |

#### Sample Response (`200 OK`)

```json
{ "unsubscribed": true }
```

Repeating an unsubscribe is harmless.

#### Errors

| Status | Body                           | When                |
| ------ | ------------------------------ | ------------------- |
| `400`  | `{ "error": "invalid_token" }` | Token is malformed. |

---

## NGOs

### `GET /v1/ngos/:id/streams`

Lists the streams paying one NGO, newest first, with an optional status filter.

#### Authentication

Public endpoint.

#### Path Parameters

| Parameter | Type            | Description |
| --------- | --------------- | ----------- |
| `id`      | `string` (UUID) | NGO UUID.   |

#### Query Parameters

| Parameter | Type                    | Description                                                      |
| --------- | ----------------------- | ---------------------------------------------------------------- |
| `status`  | `ACTIVE` or `CANCELLED` | Optional filter by stream status.                                |
| `limit`   | `number`                | Results per page, 1–100 (default 100).                           |
| `cursor`  | `string` (UUID)         | Stream UUID from previous `nextCursor`. Omit for the first page. |

#### Sample Response (`200 OK`)

```json
{
  "streams": [
    {
      "id": "a1b2c3d4-e5f6-4789-8abc-def012345678",
      "status": "ACTIVE",
      "balance": "1234567890",
      "withdrawn": "0"
    }
  ],
  "hasMore": false,
  "nextCursor": null
}
```

#### Errors

| Status | Body                             | When                                       |
| ------ | -------------------------------- | ------------------------------------------ |
| `400`  | `{ "error": "invalid_request" }` | Invalid `id`, query parameters, or cursor. |
| `404`  | `{ "error": "not_found" }`       | NGO does not exist.                        |

### `GET /v1/ngos/:id/withdrawals.csv`

Exports an NGO's withdrawals as a CSV file, streamed in batches.

#### Authentication

Requires **Owner signature** headers (`x-owner-address`, `x-owner-signature`, `x-owner-timestamp`).

#### Path Parameters

| Parameter | Type            | Description |
| --------- | --------------- | ----------- |
| `id`      | `string` (UUID) | NGO UUID.   |

#### Response (`200 OK`)

Returns a CSV file with `Content-Type: text/csv; charset=utf-8` and
`Content-Disposition: attachment; filename="ngo-{id}-withdrawals.csv"`.

CSV columns: `eventId`, `streamId`, `tokenAddress`, `amount`, `ledger`, `txHash`, `createdAt`.

#### Errors

| Status | Body                             | When                                                  |
| ------ | -------------------------------- | ----------------------------------------------------- |
| `400`  | `{ "error": "invalid_request" }` | Invalid UUID in `id`.                                 |
| `401`  | `{ "error": "unauthorized" }`    | Missing, expired, or invalid owner signature headers. |
| `403`  | `{ "error": "forbidden" }`       | The signer is not the owner of this NGO.              |
| `404`  | `{ "error": "not_found" }`       | NGO does not exist.                                   |

---

## Admin

### `GET /v1/admin/overview`

Returns queue counts and the oldest item in each watched queue. This endpoint
requires **Admin signature** authentication.

#### Authentication

Requires `x-admin-address`, `x-admin-signature`, and `x-admin-timestamp`.

#### Sample Response (`200 OK`)

```json
{
  "pendingApplications": {
    "count": 3,
    "oldest": {
      "id": "e1a2b3c4-5678-49ab-8cde-0987654321ab",
      "name": "Clean Water Initiative",
      "createdAt": "2026-12-17T13:00:00.000Z"
    }
  },
  "unresolvedDeadLetters": {
    "count": 1,
    "oldest": {
      "id": "de4f5a67-89bc-40de-a123-456789abcdef",
      "eventId": "stream.created-123",
      "createdAt": "2026-12-17T12:00:00.000Z"
    }
  },
  "failedWebhookDeliveries": {
    "count": 2,
    "oldest": {
      "id": "aa1111bb-2222-4333-8444-555555555555",
      "channel": "notification",
      "eventType": "stream.created",
      "createdAt": "2026-12-17T11:00:00.000Z"
    }
  }
}
```

When a queue is empty, `oldest` is `null`.

#### Errors

| Status | Body                                 | When                                                  |
| ------ | ------------------------------------ | ----------------------------------------------------- |
| `401`  | `{ "error": "unauthorized" }`        | Missing, expired, or invalid admin signature headers. |
| `503`  | `{ "error": "service_unavailable" }` | Database or admin verifier unavailable.               |

### `GET /v1/admin/notification-endpoints`

Lists configured notification endpoints. Secret values are not returned.

#### Authentication

Requires **Admin signature** headers.

#### Sample Response (`200 OK`)

```json
[
  {
    "id": "e1a2b3c4-5678-49ab-8cde-0987654321ab",
    "url": "https://hooks.example.org/streamgive",
    "eventTypes": ["stream.created", "stream.withdrawn"],
    "enabled": true,
    "createdAt": "2026-12-01T10:00:00.000Z",
    "updatedAt": "2026-12-17T13:00:00.000Z",
    "previousSecretExpiresAt": null
  }
]
```

#### Errors

| Status | Body                                 | When                                                  |
| ------ | ------------------------------------ | ----------------------------------------------------- |
| `401`  | `{ "error": "unauthorized" }`        | Missing, expired, or invalid admin signature headers. |
| `503`  | `{ "error": "service_unavailable" }` | Database or admin verifier unavailable.               |

### `POST /v1/admin/notification-endpoints`

Creates a webhook notification endpoint.

#### Authentication

Requires **Admin signature** headers.

#### Request Body

| Field        | Type       | Constraints / Description                          |
| ------------ | ---------- | -------------------------------------------------- |
| `url`        | `string`   | Safe HTTP(S) webhook URL, maximum 2048 characters. |
| `secret`     | `string`   | Signing secret, 1–4096 characters.                 |
| `eventTypes` | `string[]` | Subscribed notification event types.               |
| `enabled`    | `boolean`  | Optional; defaults to `true`.                      |

Unknown fields are rejected.

```json
{
  "url": "https://hooks.example.org/streamgive",
  "secret": "replace-with-a-long-random-secret",
  "eventTypes": ["stream.created", "stream.withdrawn"],
  "enabled": true
}
```

#### Sample Response (`201 Created`)

Returns the public endpoint shape, including `id`, `url`, `eventTypes`,
`enabled`, timestamps, and `previousSecretExpiresAt`. The secret is never returned.

#### Errors

| Status | Body                                 | When                                                  |
| ------ | ------------------------------------ | ----------------------------------------------------- |
| `400`  | `{ "error": "invalid_request" }`     | Invalid body or unsafe webhook URL.                   |
| `401`  | `{ "error": "unauthorized" }`        | Missing, expired, or invalid admin signature headers. |
| `503`  | `{ "error": "service_unavailable" }` | Database or admin verifier unavailable.               |

### `POST /v1/admin/notification-endpoints/:id/test`

Sends a signed `ping` event to one endpoint. The ping is not retried and is not
recorded as a normal delivery.

#### Authentication

Requires **Admin signature** headers.

#### Path Parameters

| Parameter | Type            | Description               |
| --------- | --------------- | ------------------------- |
| `id`      | `string` (UUID) | Notification endpoint ID. |

#### Sample Response (`200 OK`)

```json
{
  "ok": true,
  "statusCode": 204,
  "latencyMs": 42,
  "deliveryId": "f1e2d3c4-b5a6-4789-8abc-def012345678"
}
```

On failure, `ok` is `false` and an `error` string may be included.

#### Errors

| Status | Body                                 | When                                                  |
| ------ | ------------------------------------ | ----------------------------------------------------- |
| `400`  | `{ "error": "invalid_request" }`     | Invalid endpoint UUID.                                |
| `401`  | `{ "error": "unauthorized" }`        | Missing, expired, or invalid admin signature headers. |
| `404`  | `{ "error": "not_found" }`           | Notification endpoint does not exist.                 |
| `503`  | `{ "error": "service_unavailable" }` | Database or admin verifier unavailable.               |

### `PATCH /v1/admin/notification-endpoints/:id`

Updates an existing webhook notification endpoint. Rotating `secret` preserves the previous secret for the overlap window (`previousSecretExpiresAt`) so receivers can verify both signatures during rollout.

#### Authentication

Requires **Admin signature** headers (`x-admin-address`, `x-admin-signature`, `x-admin-timestamp`).

#### Path Parameters

| Parameter | Type            | Description               |
| --------- | --------------- | ------------------------- |
| `id`      | `string` (UUID) | Notification endpoint ID. |

#### Request Body

At least one field must be provided (unknown fields are rejected):

| Field        | Type       | Constraints / Description                                                         |
| ------------ | ---------- | --------------------------------------------------------------------------------- |
| `url`        | `string`   | Valid safe webhook `http(s)` URL (max `2048` chars).                              |
| `secret`     | `string`   | Signing secret (`1`–`4096` chars). Triggers secret rotation overlap when changed. |
| `eventTypes` | `string[]` | Array of subscribed notification event types.                                     |
| `enabled`    | `boolean`  | Enable or pause deliveries to this endpoint.                                      |

#### Sample Response (`200 OK`)

```json
{
  "id": "e1a2b3c4-5678-49ab-8cde-0987654321ab",
  "url": "https://hooks.example.org/streamgive",
  "eventTypes": ["stream.created", "stream.withdrawn"],
  "enabled": true,
  "createdAt": "2026-12-01T10:00:00.000Z",
  "updatedAt": "2026-12-17T13:00:00.000Z",
  "previousSecretExpiresAt": "2026-12-18T13:00:00.000Z"
}
```

#### Errors

| Status | Body                                 | When                                                     |
| ------ | ------------------------------------ | -------------------------------------------------------- |
| `400`  | `{ "error": "invalid_request" }`     | Invalid UUID, empty/invalid body, or unsafe webhook URL. |
| `401`  | `{ "error": "unauthorized" }`        | Missing, expired, or invalid admin signature headers.    |
| `404`  | `{ "error": "not_found" }`           | Notification endpoint does not exist.                    |
| `503`  | `{ "error": "service_unavailable" }` | Database or admin verifier unavailable.                  |

### `DELETE /v1/admin/notification-endpoints/:id`

Deletes a webhook notification endpoint and records an admin audit log entry.

#### Authentication

Requires **Admin signature** headers (`x-admin-address`, `x-admin-signature`, `x-admin-timestamp`).

#### Path Parameters

| Parameter | Type            | Description               |
| --------- | --------------- | ------------------------- |
| `id`      | `string` (UUID) | Notification endpoint ID. |

#### Response (`204 No Content`)

Returns an empty body with HTTP status `204`.

#### Errors

| Status | Body                                 | When                                                  |
| ------ | ------------------------------------ | ----------------------------------------------------- |
| `400`  | `{ "error": "invalid_request" }`     | Invalid UUID in `id`.                                 |
| `401`  | `{ "error": "unauthorized" }`        | Missing, expired, or invalid admin signature headers. |
| `404`  | `{ "error": "not_found" }`           | Notification endpoint does not exist.                 |
| `503`  | `{ "error": "service_unavailable" }` | Database or admin verifier unavailable.               |
