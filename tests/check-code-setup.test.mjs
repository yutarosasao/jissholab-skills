import assert from "node:assert/strict";
import test from "node:test";
import { fake, makeRepo, run, script } from "./helpers.mjs";

const FIND = script("check-code-setup", "find-code-entry.mjs");
const PKG = JSON.stringify({ dependencies: { next: "0.0.0", react: "0.0.0", "react-dom": "0.0.0" } });
const INPUT = '"use client";\nexport function CodeForm() {\n  return (\n    <label>\n      参加コード\n      <input name="couponCode" />\n    </label>\n  );\n}\n';
const SERVER = [
  'const BASE = "https://jissholab.com/api/v1";',
  "export async function redeem(code: string) {",
  "  const res = await fetch(`${BASE}/codes/redeem`, { headers: { Authorization: `Bearer ${process.env.JISSHOLAB_API_KEY}` } });",
  "  const body = await res.json();",
  '  if (body.code.status === "invalid" || body.code.status === "expired") return null;',
  '  if (body.code.status === "revoked" || body.code.status === "already_redeemed") return null;',
  "  return body;",
  "}",
  "",
].join("\n");

test("入力欄とサーバーの経路がある", (t) => {
  const { result, item, kinds } = run(FIND, makeRepo(t, { "package.json": PKG, "app/form.tsx": INPUT, "lib/server/codes.ts": SERVER }));
  assert.deepEqual(result.platforms, ["web"]);
  assert.deepEqual(kinds("code_entry_found"), ["own_input"]);
  for (const id of ["code_entry_found", "discount_applied_server_side", "api_key_server_only", "no_hardcoded_codes", "error_states"]) assert.equal(item(id).status, "pass", id);
  assert.equal(item("store_rules").status, "not_checked");
  assert.equal(item("test_code_accepted").status, "not_checked");
});

test("入力欄が無い", (t) => {
  const { item } = run(FIND, makeRepo(t, { "package.json": PKG, "app/form.tsx": '"use client";\nexport const A = () => <input name="email" />;\n' }));
  assert.equal(item("code_entry_found").status, "fail");
  assert.equal(item("discount_applied_server_side").status, "not_checked");
});

test("入力欄だけでサーバーが使わない", (t) => {
  assert.equal(run(FIND, makeRepo(t, { "package.json": PKG, "app/form.tsx": INPUT })).item("discount_applied_server_side").status, "fail");
});

test("Stripe のコード欄と割引", (t) => {
  const file = (line) => ({ "package.json": PKG, "app/api/checkout/route.ts": `import Stripe from "stripe";\nstripe.checkout.sessions.create({\n  ${line}\n});\n` });
  const field = run(FIND, makeRepo(t, file("allow_promotion_codes: true,")));
  assert.equal(field.item("code_entry_found").status, "pass");
  assert.equal(field.item("discount_applied_server_side").status, "pass");
  assert.equal(run(FIND, makeRepo(t, file("allow_promotion_codes: false,"))).item("code_entry_found").status, "fail");
  const discounts = run(FIND, makeRepo(t, { ...file("discounts: [{ promotion_code: id }],"), "app/form.tsx": INPUT }));
  assert.deepEqual(discounts.kinds("discount_applied_server_side").sort(), ["stripe_discounts", "stripe_promotion_code"]);
});

test("文書に書いた URL は呼び出しと数えない", (t) => {
  const docs = "export const Docs = () => <pre>{`curl https://jissholab.com/api/v1/codes/redeem`}</pre>;\n";
  assert.notEqual(run(FIND, makeRepo(t, { "package.json": PKG, "app/docs.tsx": docs, "app/form.tsx": INPUT })).item("discount_applied_server_side").status, "pass");
});

test("鍵がクライアントにある。値は出力しない", (t) => {
  const { stdout, item } = run(FIND, makeRepo(t, {
    "package.json": PKG,
    "app/form.tsx": `${INPUT}const key = "${fake.jissholabLive}";\nfetch("https://jissholab.com/api/v1/codes/verify");\n`,
  }));
  assert.equal(item("api_key_server_only").status, "fail");
  assert.equal(item("discount_applied_server_side").status, "fail");
  assert.ok(!stdout.includes(fake.jissholabLive));
});

test("コードの直書き。値は出力しない", (t) => {
  const { stdout, item, kinds } = run(FIND, makeRepo(t, {
    "package.json": PKG,
    "lib/a.ts": `export const x = "${fake.code}";\nif (couponCode === "SPRING30") apply();\nif (couponCode === "EXPIRED") stop();\n`,
  }));
  assert.equal(item("no_hardcoded_codes").status, "fail");
  assert.deepEqual(kinds("no_hardcoded_codes").sort(), ["code_compared_with_literal", "literal_participation_code"]);
  for (const value of [fake.code, "SPRING30"]) assert.ok(!stdout.includes(value));
});

test("ストアのアプリ", (t) => {
  const project = { "App.xcodeproj/project.pbxproj": "// !$*UTF8*$!\n" };
  const own = run(FIND, makeRepo(t, { ...project, "App/Code.swift": 'TextField("クーポン", text: $couponCode)\n' }));
  assert.deepEqual(own.result.platforms, ["ios"]);
  assert.equal(own.item("store_rules").status, "fail");
  const offer = run(FIND, makeRepo(t, { ...project, "App/Code.swift": "try await AppStore.presentOfferCodeRedeemSheet(in: scene)\n" }));
  assert.deepEqual(offer.kinds("code_entry_found"), ["apple_offer_code"]);
  assert.equal(offer.item("discount_applied_server_side").status, "not_checked");
  const android = run(FIND, makeRepo(t, { "app/src/main/AndroidManifest.xml": "<manifest />\n", "app/src/main/java/A.kt": 'open("https://play.google.com/redeem")\n' }));
  assert.deepEqual(android.kinds("code_entry_found"), ["google_play_redeem"]);
  assert.deepEqual(run(FIND, makeRepo(t, { "steam_appid.txt": "0\n" })).result.platforms, ["pc_game"]);
});
