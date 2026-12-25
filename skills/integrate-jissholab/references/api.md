# Code check API

Source of truth: `https://jissholab.com/api/v1/openapi.json`. Human-readable page:
`https://jissholab.com/developers/api`. This file describes version `2026-12-23`.

- Base URL: `https://jissholab.com/api/v1`
- Server to server only. Browsers cannot call it.
- Headers: `Authorization: Bearer <key>`, `Content-Type: application/json`,
  optional `Jissholab-API-Version: 2026-12-23`
- Keys: `jsl_test_...` with codes `JSL-TEST-...`, `jsl_live_...` with codes
  `JSL-LIVE-...`. A mismatch gives the status `invalid`.
- Every response has an `X-Request-Id` header. Log that, not the code.

## `POST /codes/verify`

Changes nothing. Use it to show the terms.

| Field | Required | Value |
| --- | --- | --- |
| `code` | yes | What the user typed, 16 to 64 characters. Case does not matter. |
| `externalAccountRef` | no | 64 hex characters, see below |
| `test` | no | If given, it must match the key. It is simplest to leave it out. |

Unknown fields are rejected.

A normal answer is HTTP 200, also for a bad code:

```json
{ "test": true, "requestId": "req_...", "code": { "status": "invalid", "redeemable": false } }
```

For `valid`, `conditions` and `display` are added:

- `conditions.benefits` and `conditions.voiceBonuses`: lists of benefits
- `conditions.voiceBonusTiming`: `on_approval` (give the bonus now) or
  `after_voice` (give it after the user's feedback arrives)
- `conditions.userRef`: an opaque ID of the user, different for each listing
- `conditions.expiresAt`
- `display.headline` and `display.terms`: text to show as it is

| `code.status` | Meaning |
| --- | --- |
| `valid` | Can be redeemed |
| `invalid` | Unknown, another listing's code, or a mode mismatch. The API does not say which. |
| `expired` | Past its date |
| `revoked` | Withdrawn |
| `already_redeemed` | Used |

## `POST /codes/redeem`

Records the use, once per code and once per account.

- `code` and `externalAccountRef` are required. `test` is optional.
- The header `Idempotency-Key` is required: a random value such as a UUID, up to
  255 characters. No personal data.

Success:

```json
{
  "test": false,
  "requestId": "req_...",
  "redeemed": true,
  "alreadyRedeemed": false,
  "redemption": { "id": "...", "redeemedAt": "...", "userRef": "..." },
  "conditions": {},
  "display": {}
}
```

`conditions` and `display` have the same form as in `verify`.

Failure is also HTTP 200: `{ "redeemed": false, "code": { "status": "..." }, "message": "..." }`.

The same code with the same account returns the first result with
`alreadyRedeemed: true`. With another account it is `already_redeemed`.

## `externalAccountRef`

An HMAC-SHA-256 of your internal account ID, keyed with a secret that only your
server knows, as 64 hex characters. Do not use an email address or a name. Keep
the secret unchanged: with a new secret the same person looks like a new account.

## Benefits

| `kind` | Main fields |
| --- | --- |
| `free_period` | `days` or `months`, `afterAmount`, `autoRenew`, `cancelDeadlineDays`, `cardRequired` |
| `percent_off` | `rate`, `duration`, optional `minAmount`, `maxDiscountAmount`, `firstTransactionOnly`, `stackable` |
| `amount_off` | `amount`, `currency`, `duration`, optional `minAmount`, `firstTransactionOnly`, `stackable` |
| `credit_grant` | `amount`, `unit`, `unitName`, optional `expiresDays`, `grantTiming` |
| `feature_add` | `featureCode`, `featureName`, optional `duration`, `limits` |

All have `id`, `title`, and `plan` (a plan code or `all`). `duration` is
`{"type":"once"}`, `{"type":"repeating","months":3}`, or `{"type":"forever"}`.

## Errors

`{ "error": { "code", "message", "requestId", "docsUrl" } }`

| HTTP | `error.code` | What to do |
| --- | --- | --- |
| 400 | `invalid_request` | Fix the input |
| 400 | `idempotency_key_required` | Add the header |
| 401 | `invalid_key`, `key_revoked` | Check the key. Alert the developer, not the user. |
| 403 | `listing_not_active` | Hide the field |
| 409 | `idempotency_conflict` | The same key was used with other content |
| 429 | `rate_limited` | Wait for `Retry-After` seconds |
| 500 | `internal_error` | Retry with the same `Idempotency-Key` |
| 503 | `service_unavailable` | Wait for `Retry-After`, then retry |

Use a timeout of about 5 seconds. After a timeout of `redeem`, retry with the same
`Idempotency-Key`; the result may already be recorded. A key is remembered for 24
hours. After that, the same code and account still return the first result.
