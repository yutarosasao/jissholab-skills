#!/usr/bin/env node
/**
 * リポジトリの点検（機械で決まる項目だけ）。Node 22 以上、依存なし。外へ通信せず、何も書き込まない。
 *   node scan.mjs [対象のフォルダ]
 * 結果は候補で、安全の証明ではない。秘密の値は出力しない（ファイル・行・種類だけ）。
 */
import {
  collect, isClientFile, isComment, isEnvFile, isIgnored, isMain, isSource, isTestPath, loadRepo, PUBLIC_SECRET_ENV, readPackages,
  reportItems, secretKinds, targetFromArgs, trackedFiles,
} from "./repo-files.mjs";

export const SKILL_VERSION = "1.0.0";
export const RULES_VERSION = "2026-12-25";

const item = (id, status, found, note) => ({ id, status, count: found?.count ?? 0, findings: found?.list ?? [], note });

function* sourceLines(repo, { tests = false } = {}) {
  for (const [rel, lines] of repo.texts) {
    if (!isSource(rel) || (!tests && isTestPath(rel))) continue;
    for (let i = 0; i < lines.length; i += 1) if (!isComment(lines[i])) yield [rel, i + 1, lines[i]];
  }
}
const hasSource = (repo) => [...repo.texts.keys()].some((rel) => isSource(rel) && !isTestPath(rel));

function secretsInFiles(repo) {
  if (repo.texts.size === 0) return item("secrets_in_files", "not_checked", null, "No readable files.");
  const sure = collect();
  const all = collect();
  for (const [rel, lines] of repo.texts) {
    lines.forEach((line, i) => {
      for (const { kind, review } of secretKinds(line, lines[i + 1])) {
        all.add(rel, i + 1, kind);
        if (!review && !isTestPath(rel)) sure.add(rel, i + 1, kind);
      }
    });
  }
  const status = sure.count ? "fail" : all.count ? "warn" : "pass";
  return item("secrets_in_files", status, all, "Current files only. Git history and .env files are not read.");
}

function envIgnored(repo) {
  if (!repo.gitRepo) return item("env_ignored", "not_checked", null, "Not a git working tree.");
  const found = collect();
  const tracked = new Set(trackedFiles(repo.root));
  let fail = false;
  for (const rel of repo.all.filter(isEnvFile)) {
    found.add(rel, 0, tracked.has(rel) ? "env_file_tracked" : "env_file_not_ignored");
    if (!/\.(development|dev|test)$/i.test(rel)) fail = true;
  }
  for (const name of [".env", ".env.local"]) {
    if (isIgnored(repo.root, name) === false) found.add(name, 0, "ignore_rule_missing");
  }
  return item("env_ignored", fail ? "fail" : found.count ? "warn" : "pass", found, "File names only. Contents are not read. Line 0 means the file itself.");
}

function secretInClient(repo, packages) {
  const sure = collect();
  const all = collect();
  let clients = 0;
  let publicEnv = false;
  for (const [rel, lines] of repo.texts) {
    const client = isClientFile(repo, packages, rel);
    if (client) clients += 1;
    if (isTestPath(rel) || /\.(md|mdx|txt)$/i.test(rel)) continue;
    lines.forEach((line, i) => {
      if (isComment(line) && !client) return;
      if (PUBLIC_SECRET_ENV.test(line)) {
        publicEnv = true;
        sure.add(rel, i + 1, "public_env_secret_name");
        all.add(rel, i + 1, "public_env_secret_name");
      }
      if (!client) return;
      for (const { kind, review } of secretKinds(line, lines[i + 1])) {
        all.add(rel, i + 1, kind);
        if (!review) sure.add(rel, i + 1, kind);
      }
      if (/process\.env\.(?!NEXT_PUBLIC_|EXPO_PUBLIC_|REACT_APP_|GATSBY_)[A-Z0-9_]*(SECRET|PRIVATE_KEY|PASSWORD|API_KEY)/.test(line)) all.add(rel, i + 1, "server_env_in_client");
    });
  }
  if (clients === 0 && !publicEnv) return item("secret_in_client", "not_checked", null, "No client-side files were recognized.");
  const status = sure.count ? "fail" : all.count ? "warn" : "pass";
  return item("secret_in_client", status, all, "Files imported by client files are not followed.");
}

const DEBUG_RULES = [
  { kind: "django_debug_true", files: /(^|\/)settings[^/]*(\/[^/]+)?\.py$/, pattern: /^\s*DEBUG\s*=\s*True\b/ },
  { kind: "flask_debug_true", files: /\.py$/, pattern: /\.run\([^)]*debug\s*=\s*True|\.debug\s*=\s*True\b/ },
  { kind: "laravel_debug_default_true", files: /(^|\/)config\/app\.php$/, pattern: /['"]debug['"]\s*=>\s*(true|.*APP_DEBUG['"]\s*,\s*true)/i },
  { kind: "php_display_errors", files: /\.php$/, pattern: /ini_set\(\s*['"]display_errors['"]\s*,\s*['"]?(1|on|true)/i },
  { kind: "rails_local_errors_in_production", files: /(^|\/)environments\/production\.rb$/, pattern: /consider_all_requests_local\s*=\s*true/ },
  { kind: "android_debuggable", files: /AndroidManifest\.xml$/, pattern: /android:debuggable\s*=\s*"true"/ },
  { kind: "production_source_maps", files: /(^|\/)next\.config\.[cm]?[jt]s$/, pattern: /productionBrowserSourceMaps\s*:\s*true/, review: true },
];

function debugDisabled(repo) {
  if (!hasSource(repo)) return item("debug_disabled", "not_checked", null, "No source files were recognized.");
  const all = collect();
  let fail = false;
  for (const [rel, n, line] of sourceLines(repo)) {
    for (const { kind, files, pattern, review } of DEBUG_RULES) {
      if (!files.test(rel) || !pattern.test(line)) continue;
      all.add(rel, n, kind);
      if (!review && !/(^|[/_.-])(dev|development|local|debug)([/_.-]|$)/i.test(rel)) fail = true;
    }
  }
  return item("debug_disabled", fail ? "fail" : all.count ? "warn" : "pass", all, "Known settings only. The deployed configuration is not read.");
}

function privacyAndTerms(repo) {
  const names = {
    privacy_page: /(^|\/)(privacy|privacy[-_]?policy|プライバシー[^/]*|個人情報[^/]*)(\/|\.[a-z.]+$|$)/i,
    terms_page: /(^|\/)(terms|tos|terms[-_]?of[-_]?(service|use)|利用規約[^/]*)(\/|\.[a-z.]+$|$)/i,
  };
  const links = {
    privacy_page: /(?:href|to|url)["']?\s*[=:]\s*\{?["'`][^"'`]*\/(?:privacy|legal\/privacy)/i,
    terms_page: /(?:href|to|url)["']?\s*[=:]\s*\{?["'`][^"'`]*\/(?:terms|tos|legal\/terms)/i,
  };
  const found = collect();
  for (const rel of repo.files) {
    if (isTestPath(rel)) continue;
    for (const [kind, pattern] of Object.entries(names)) if (pattern.test(rel)) found.add(rel, 0, kind);
  }
  for (const [rel, n, line] of sourceLines(repo)) {
    for (const [kind, pattern] of Object.entries(links)) if (!found.has(kind) && pattern.test(line)) found.add(rel, n, kind);
  }
  const both = found.has("privacy_page") && found.has("terms_page");
  return { ...item("privacy_and_terms", both ? "pass" : "warn", found, both ? "Presence only. The text is not reviewed." : "One or both were not found here. They may be hosted elsewhere; ask the developer."), count: 0 };
}

function securityContact(repo) {
  const found = collect();
  for (const rel of repo.files) if (/(^|\/)(security\.txt|SECURITY(\.[a-z]+)?\.md)$/i.test(rel) || /(^|\/)security\.txt\/route\.[jt]s$/.test(rel)) found.add(rel, 0, "security_file");
  for (const [rel, lines] of repo.texts) {
    if (isTestPath(rel)) continue;
    lines.forEach((line, i) => {
      if (/\bsecurity@[a-z0-9-]+\.[a-z]/i.test(line) && !/@example\./i.test(line)) found.add(rel, i + 1, "security_address");
    });
  }
  return { ...item("security_contact", found.count ? "pass" : "warn", found, found.count ? "Presence only. Whether someone answers is not checked." : "No security.txt, SECURITY.md, or security address was found."), count: 0 };
}

const WEBHOOK_VERIFY = /constructEvent(Async)?\b|construct_event|stripe-signature|HTTP_STRIPE_SIGNATURE|verify_?webhook|verify_?signature|webhook-signature|svix|x-hub-signature|timingSafeEqual|compare_digest|secure_compare|hash_equals|hmac\.Equal/i;

function webhookSignature(repo) {
  const receivers = collect();
  const unverified = collect();
  for (const [rel, lines] of repo.texts) {
    if (!isSource(rel) || isTestPath(rel)) continue;
    let at = 0;
    const byPath = /webhook/i.test(rel) && /(^|\/)(route|\+server|index|webhooks?)\.[cm]?[jt]s$|(^|\/)(api|routes|controllers|functions)\//i.test(rel);
    lines.forEach((line, i) => {
      if (at || isComment(line)) return;
      const route = /(?:\.(?:post|all|route)|@\w*(?:post|route|PostMapping))\s*\(\s*["'`][^"'`]*webhook/i.test(line) || /^\s*post\s+["'][^"']*webhook/i.test(line);
      const handler = byPath && /export\s+(?:async\s+)?(?:const\s+|function\s+)?(?:POST|default|handler)\b|def\s+(?:create|post|webhook|receive)\b|\.post\(/i.test(line);
      if (route || handler) at = i + 1;
    });
    if (!at) continue;
    receivers.add(rel, at, "webhook_receiver");
    if (!lines.some((line) => !isComment(line) && WEBHOOK_VERIFY.test(line))) unverified.add(rel, at, "receiver_without_visible_verification");
  }
  if (receivers.count === 0) return item("webhook_signature", "not_checked", null, "No webhook receiver was recognized. If there is none, this item does not apply.");
  if (unverified.count) return item("webhook_signature", "warn", unverified, "Verification may live in another module. Read each handler.");
  return { ...item("webhook_signature", "pass", receivers, "A verification call is present in each receiver. Whether it runs before the body is used is not checked."), count: 0 };
}

const RATE_LIMIT = /rate[-_ ]?limit(?!ed)|@nestjs\/throttler|ThrottlerGuard|ThrottleRequests|throttle:\w|UserRateThrottle|AnonRateThrottle|rack[-_:]+attack|slowapi|bucket4j|tollbooth|too_many_requests/i;
const SERVER_CODE = /export\s+(?:async\s+)?(?:const|function)\s+(?:POST|GET|PUT|PATCH|DELETE)\b|\b(?:app|router|fastify|server)\.(?:post|get|put|delete|patch)\s*\(|@(?:app|router|bp)\.(?:route|post|get)|@(?:Post|Get|RestController|Controller)\b|["']use server["']|urlpatterns\s*=|Route::(?:get|post)|http\.HandleFunc/;

function rateLimitPresent(repo, packages) {
  const found = collect();
  let server = false;
  for (const [rel, n, line] of sourceLines(repo)) {
    if (SERVER_CODE.test(line)) server = true;
    if (RATE_LIMIT.test(line) && !isClientFile(repo, packages, rel) && !/(^|\/)(i18n|locales?|messages|components)\//.test(rel)) found.add(rel, n, "rate_limit_reference");
  }
  if (found.count) return { ...item("rate_limit_present", "pass", found, "A reference exists. Which routes it covers is not checked."), count: 0 };
  if (!server) return item("rate_limit_present", "not_checked", null, "No server routes were recognized.");
  return item("rate_limit_present", "warn", found, "Not found in code. A gateway or WAF may do it; ask the developer.");
}

export function scan(root) {
  const repo = loadRepo(root);
  const packages = readPackages(repo);
  const items = [
    secretsInFiles(repo),
    envIgnored(repo),
    secretInClient(repo, packages),
    item("dependency_audit", "not_checked", null, "Run the package manager's audit (see SKILL.md). This script does not use the network."),
    item("authz_reviewed", "not_checked", null, "Needs reading the code (see SKILL.md)."),
    rateLimitPresent(repo, packages),
    webhookSignature(repo),
    debugDisabled(repo),
    privacyAndTerms(repo),
    securityContact(repo),
  ];
  return {
    skill: "check-security",
    skillVersion: SKILL_VERSION,
    rulesVersion: RULES_VERSION,
    checkedAt: new Date().toISOString(),
    gitRepository: repo.gitRepo,
    filesRead: repo.texts.size,
    filesSkipped: repo.skipped,
    items,
    /** 当サイトへ送る場合の items。これ以外（ファイル名・行・種類）は送らない。 */
    reportItems: reportItems(items),
    disclaimer: "Candidates found by pattern matching at checkedAt. This is not proof of security.",
  };
}

if (isMain(import.meta.url)) {
  console.log(JSON.stringify(scan(targetFromArgs(process.argv.slice(2), "Usage: node scan.mjs [directory]")), null, 2));
}
