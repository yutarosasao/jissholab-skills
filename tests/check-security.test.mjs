import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fake, makeRepo, run, script } from "./helpers.mjs";

const SCAN = script("check-security", "scan.mjs");
const PKG = JSON.stringify({ dependencies: { next: "0.0.0", react: "0.0.0", "react-dom": "0.0.0" } });

test("鍵がクライアントにあると fail になり、値は出力しない", (t) => {
  const dir = makeRepo(t, {
    "package.json": PKG,
    "app/pay.tsx": `"use client";\nconst key = "${fake.stripeLive}";\nexport default function Pay() { return key; }\n`,
    "lib/repo.ts": `export const token = "${fake.github}";\n`,
  });
  const { stdout, item, kinds } = run(SCAN, dir);
  assert.equal(item("secret_in_client").status, "fail");
  assert.equal(item("secrets_in_files").status, "fail");
  assert.deepEqual(kinds("secrets_in_files").sort(), ["github_token", "stripe_live_secret"]);
  assert.deepEqual(item("secret_in_client").findings, [{ file: "app/pay.tsx", line: 2, kind: "stripe_live_secret" }]);
  for (const value of [fake.stripeLive, fake.github]) {
    assert.ok(!stdout.includes(value));
    assert.ok(!stdout.includes(value.slice(8, 24)));
  }
});

test("公開される接頭辞の環境変数に秘密の名前があると fail", (t) => {
  const dir = makeRepo(t, { "package.json": PKG, "lib/a.ts": "export const k = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY;\n" });
  assert.equal(run(SCAN, dir).item("secret_in_client").status, "fail");
});

test(".env がコミットの対象だと fail で、中身は読まない", (t) => {
  const files = { "package.json": PKG, ".env": `STRIPE_SECRET_KEY=${fake.stripeLive}\n` };
  const { stdout, item, kinds } = run(SCAN, makeRepo(t, files, { gitignore: "node_modules/\n" }));
  assert.equal(item("env_ignored").status, "fail");
  assert.ok(kinds("env_ignored").includes("env_file_tracked"));
  assert.equal(item("secrets_in_files").status, "pass");
  assert.ok(!stdout.includes(fake.stripeLive));
});

test(".env が無視されていれば pass。git の外では not_checked", (t) => {
  const files = { "package.json": PKG, ".env": "A=1\n", ".env.example": "A=\n" };
  assert.equal(run(SCAN, makeRepo(t, files)).item("env_ignored").status, "pass");
  assert.equal(run(SCAN, makeRepo(t, files, { git: false })).item("env_ignored").status, "not_checked");
});

test("node_modules・.local は、無視の設定が無くても読まない", (t) => {
  const body = `const a = "${fake.stripeLive}";\n`;
  const files = { "package.json": PKG, "node_modules/x/index.js": body, ".local/x.js": body, "src/a.ts": "export const a = 1;\n" };
  for (const git of [true, false]) {
    assert.equal(run(SCAN, makeRepo(t, files, { git, gitignore: null })).item("secrets_in_files").status, "pass");
  }
});

test("リポジトリの外を指すシンボリックリンクは読まない", (t) => {
  const outside = makeRepo(t, { "secret.ts": `const a = "${fake.stripeLive}";\n` }, { git: false });
  const dir = makeRepo(t, { "package.json": PKG }, { git: false });
  symlinkSync(path.join(outside, "secret.ts"), path.join(dir, "link.ts"));
  assert.equal(run(SCAN, dir).item("secrets_in_files").status, "pass");
});

test("Webhook の署名の検証の有無", (t) => {
  const route = (body) => ({ "package.json": PKG, "app/api/stripe/webhook/route.ts": `export async function POST(req: Request) {\n${body}\n}\n` });
  assert.equal(run(SCAN, makeRepo(t, route("return Response.json(await req.json());"))).item("webhook_signature").status, "warn");
  assert.equal(run(SCAN, makeRepo(t, route("stripe.webhooks.constructEvent(await req.text(), sig, secret);"))).item("webhook_signature").status, "pass");
  assert.equal(run(SCAN, makeRepo(t, { "package.json": PKG, "a.ts": "export {};\n" })).item("webhook_signature").status, "not_checked");
});

test("デバッグ・規約・窓口・回数の制限", (t) => {
  const bad = run(SCAN, makeRepo(t, { "shop/settings.py": "DEBUG = True\n", "shop/urls.py": "urlpatterns = []\n" }));
  assert.equal(bad.item("debug_disabled").status, "fail");
  assert.equal(bad.item("rate_limit_present").status, "warn");
  assert.equal(bad.item("privacy_and_terms").status, "warn");
  assert.equal(bad.item("security_contact").status, "warn");
  const good = run(SCAN, makeRepo(t, {
    "package.json": PKG,
    "app/privacy/page.tsx": "export default () => null;\n",
    "app/terms/page.tsx": "export default () => null;\n",
    "SECURITY.md": "# Security\n",
    "app/api/x/route.ts": 'import { rateLimit } from "@/lib/limit";\nexport async function POST() { await rateLimit(); }\n',
  }));
  for (const id of ["debug_disabled", "rate_limit_present", "privacy_and_terms", "security_contact"]) assert.equal(good.item(id).status, "pass", id);
});

test("空のフォルダは合格にしない。送る形は id・status・count だけ", (t) => {
  const { result } = run(SCAN, makeRepo(t, {}, { git: false, gitignore: null }));
  assert.ok(result.items.every((i) => i.status !== "pass" && i.status !== "fail"));
  for (const i of result.reportItems) assert.ok(Object.keys(i).every((k) => ["id", "status", "count"].includes(k)));
});

test("シンボリックリンクで入れた Skill からも動く", (t) => {
  const dir = makeRepo(t, { "a.ts": "export {};\n" });
  const bin = makeRepo(t, {}, { git: false, gitignore: null });
  mkdirSync(path.join(bin, "skills"));
  symlinkSync(path.dirname(path.dirname(SCAN)), path.join(bin, "skills", "check-security"));
  writeFileSync(path.join(bin, "x"), "");
  assert.equal(run(path.join(bin, "skills/check-security/scripts/scan.mjs"), dir).result.skill, "check-security");
});
