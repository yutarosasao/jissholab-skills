# Server examples

Examples to adapt, not files to copy. `getSessionUser`, `limitAttempts`, and `db`
stand for what the project already has.

## Client (TypeScript, Node.js)

```ts
// lib/server/jissholab.ts - import this from server code only
import { createHmac } from "node:crypto";

const BASE_URL = "https://jissholab.com/api/v1";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

function apiKey(): string {
  const key = env("JISSHOLAB_API_KEY");
  if (process.env.NODE_ENV === "production" && key.startsWith("jsl_test_")) {
    throw new Error("A Jissho Lab test key is set in production");
  }
  return key;
}

/** The secret must stay the same, or one person can redeem twice. */
export function accountRef(accountId: string): string {
  return createHmac("sha256", env("JISSHOLAB_ACCOUNT_REF_SECRET")).update(accountId).digest("hex");
}

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey()}`, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) {
    // Never put the code or the key in the message.
    throw new Error(`Jissho Lab API: ${res.status} ${json?.error?.code ?? "unknown"} ${res.headers.get("x-request-id") ?? ""}`);
  }
  return json;
}

export const verifyCode = (code: string, accountId: string) =>
  post("/codes/verify", { code, externalAccountRef: accountRef(accountId) });

export const redeemCode = (code: string, accountId: string, idempotencyKey: string) =>
  post("/codes/redeem", { code, externalAccountRef: accountRef(accountId) }, { "Idempotency-Key": idempotencyKey });
```

If the staging server also runs with `NODE_ENV=production`, use the project's own
setting for "this is the live site" instead.

## Route that shows the terms (Next.js)

```ts
// app/api/codes/verify/route.ts
import { verifyCode } from "@/lib/server/jissholab";

export async function POST(request: Request) {
  const user = await getSessionUser(request);
  if (!user) return Response.json({ error: "sign_in_required" }, { status: 401 });
  if (!(await limitAttempts(user.id))) return Response.json({ error: "try_later" }, { status: 429 });

  const { code } = await request.json().catch(() => ({}));
  if (typeof code !== "string" || code.trim().length < 16 || code.trim().length > 64) {
    return Response.json({ status: "invalid" });
  }
  try {
    const result = await verifyCode(code.trim(), user.id);
    return Response.json({ status: result.code.status, display: result.display ?? null });
  } catch (error) {
    console.error(error);
    return Response.json({ error: "try_later" }, { status: 503 });
  }
}
```

Return only what the screen needs. In Express, Hono, and others the order is the
same: session, limit, validation, call.

## Commit without a payment

1. Create a row for the operation with the user, the encrypted code, and a new
   UUID as the `Idempotency-Key`. A retry reads this row.
2. Call `redeemCode`.
3. If `redeemed` is `false`, show the message for `code.status`.
4. If `test` is `true`, save a test record and stop.
5. In one transaction, insert `redemption.id` (unique) and grant the benefits. If
   the row exists, the grant is already done.
6. Delete the stored code.

## Stripe Checkout

Confirm the parameters in Stripe's current documentation before writing them.

1. `verifyCode`, and continue only for `code.status === "valid"`. When `test` is
   `true`, use Stripe test mode only.
2. Pick the benefits whose `plan` is the chosen plan or `all`.
   - `percent_off`, `amount_off`: a coupon the developer created in Stripe, with
     the same amount and duration, in `discounts: [{ coupon: "<coupon id>" }]`. A
     session takes one discount and cannot have `allow_promotion_codes` as well.
   - `free_period`: `subscription_data.trial_period_days`. Months have different
     lengths, so agree on the number of days with the developer.
   - `credit_grant`, `feature_add`: Stripe does not do these. Grant them yourself
     in step 4.
   - `minAmount`, `maxDiscountAmount`, `firstTransactionOnly`, `stackable`: check
     them yourself. Tell the developer about any you cannot honor.
3. Create the operation row as above and put its ID in the session's `metadata`.
   Do not put the code there.
4. In the payment webhook, check the Stripe signature on the raw body, confirm
   that the session is paid (or that the trial started), and call `redeemCode`
   with the stored `Idempotency-Key`. Then grant the remaining benefits once.
5. If `redeem` fails after the payment, keep the row, retry, and alert the
   developer. The user has already paid with the discount.

A user who leaves Checkout keeps the code, because `verify` uses nothing up. Allow
one open operation per account, so that two sessions cannot use the same code.
