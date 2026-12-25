#!/usr/bin/env node
/**
 * 参加コード・クーポン・割引を入れる場所と、サーバーで割引が当たる形跡を探す。
 * Node 22 以上、依存なし。外へ通信せず、何も書き込まない。
 *   node find-code-entry.mjs [対象のフォルダ]
 * 結果は候補。コードや鍵の値は出力しない（ファイル・行・種類だけ）。
 */
import {
  collect, isClientFile, isComment, isMain, isSource, isTestPath, loadRepo, PUBLIC_SECRET_ENV, readPackages, reportItems,
  secretKinds, targetFromArgs,
} from "./repo-files.mjs";

export const SKILL_VERSION = "1.0.0";
export const RULES_VERSION = "2026-12-25";

const item = (id, status, found, note) => ({ id, status, count: found?.count ?? 0, findings: found?.list ?? [], note });
/** pass のときの findings は根拠なので、問題の件数としては数えない。 */
const evidence = (id, found, note) => ({ ...item(id, "pass", found, note), count: 0 });

const TERM = /coupon|voucher|promo(?:tion)?(?:[ _-]?code|\b)|discount[ _-]?code|redeem[ _-]?code|(?:participation|access)[ _-]?code|クーポン|参加コード|割引|プロモ(?:ーション)?コード|優待コード/i;
const UI_FILE = /\.(m?[jt]sx?|vue|svelte|astro|html?|erb|haml|ejs|hbs|liquid|php|swift|mm?|dart|kts?|xml|gd|cs|py)$/i;
const INPUT = /<(?:input|textarea)\b|<[A-Z][A-Za-z.]*(?:Input|Field|TextBox)\b|\bTextField\s*\(|\bTextFormField\s*\(|<(?:[\w.]+\.)?EditText\b|\bUITextField\b|\bBasicTextField\s*\(|\bLineEdit\b|\bTMP_InputField\b|\btext_field\b|\bf\.text_field|(?:Char|String)Field\s*\(/;
const NATIVE = { ios: /\.(swift|mm?)$/i, android: /\.kts?$|(^|\/)src\/main\/res\/.*\.xml$/i };
const API_CALL = /(?:codes\/(verify|redeem))\b/;
/** 文書や見本に書かれた URL を呼び出しと数えないための、通信の書き方。 */
const HTTP_CLIENT = /\bfetch\s*\(|\baxios\b|\bgot(?:\.|\()|\bky(?:\.|\()|\brequests\.|\bhttpx\b|Net::HTTP|Faraday|HttpClient|RestTemplate|Guzzle|curl_|http\.(?:Post|NewRequest)|Http::/;

function detectPlatforms(repo, packages) {
  const found = new Set();
  const deps = (name) => packages.some((p) => p.deps.has(name));
  const file = (pattern) => repo.files.some((rel) => !isTestPath(rel) && pattern.test(rel));
  if (["react-native", "expo", "@capacitor/core"].some(deps) || file(/(^|\/)pubspec\.yaml$/)) {
    found.add("ios");
    found.add("android");
  }
  if (file(/\.xcodeproj\/|\.xcworkspace\//)) found.add("ios");
  if (file(/(^|\/)AndroidManifest\.xml$/)) found.add("android");
  if (file(/(^|\/)(steam_appid\.txt|ProjectSettings\/ProjectVersion\.txt|project\.godot)$|\.uproject$|(^|\/)steam_api[^/]*$/i)) found.add("pc_game");
  const webDeps = ["next", "react-dom", "vue", "svelte", "nuxt", "astro", "express", "hono", "fastify", "koa", "@nestjs/core", "@angular/core", "vite"];
  if (webDeps.some(deps) || file(/(^|\/)(index\.html|manage\.py|artisan|config\/routes\.rb|wsgi\.py)$/)) found.add("web");
  return found.size ? [...found].sort() : ["other"];
}

function nearby(lines, index, pattern, before, after) {
  for (let i = Math.max(0, index - before); i <= Math.min(lines.length - 1, index + after); i += 1) {
    if (!isComment(lines[i]) && pattern.test(lines[i])) return true;
  }
  return false;
}

/** 名前がコードを表す変数との比較、または決め打ちの代入。値は出力しない。 */
const CODE_NAME = "[\\w.]*(?:coupon|promo|promotion|voucher|discount|participation)_?(?:codes?)?";
const HARD_COMPARE = new RegExp(`\\b${CODE_NAME}(?:\\.(?:trim|toUpperCase|toLowerCase|upper|lower|strip)\\(\\))*\\s*(?:={2,3}|\\.equals\\()\\s*["'\`]([A-Za-z0-9_-]{4,})["'\`]`, "i");
const HARD_ASSIGN = new RegExp(`\\b${CODE_NAME}["']?\\s*(?::\\s*string\\s*)?[:=]\\s*\\[?\\s*["'\`]([A-Z0-9][A-Z0-9_-]{3,})["'\`]`, "i");
const LITERAL_CODE = /\bJSL-(?:LIVE|TEST)-(?:[0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}\b/i;
const STATUS_WORD = /^(?:INVALID|EXPIRED|REVOKED|VALID|ACTIVE|INACTIVE|USED|NONE|NULL|EMPTY|ERROR|PENDING|PERCENT|FIXED|AMOUNT)$/;
const comparedToCode = (line, value) => looksLikeCode(value.toUpperCase()) || (/codes?(?:\.\w+\(\))*\s*={2,3}/i.test(line) && /^[A-Z_-]{4,}$/.test(value) && !STATUS_WORD.test(value));
const looksLikeCode = (value) => /^[A-Z0-9_-]+$/.test(value) && /[A-Z]/.test(value) && /[0-9]/.test(value) && !/X{4}/.test(value);

export function findCodeEntry(root) {
  const repo = loadRepo(root);
  const packages = readPackages(repo);
  const platforms = detectPlatforms(repo, packages);

  const entry = collect();
  const applied = collect();
  const touched = collect();
  const keys = collect();
  const keyReview = collect();
  const hard = collect();
  const hardReview = collect();
  const nativeInput = collect();
  const handled = new Set();
  let sources = 0;
  let clientSideApply = false;
  let keyFail = false;

  for (const [rel, lines] of repo.texts) {
    const source = isSource(rel);
    const test = isTestPath(rel);
    const client = isClientFile(repo, packages, rel);
    if (source && !test) sources += 1;
    const code = source ? lines.filter((l) => !isComment(l)).join("\n") : "";
    const stripe = /stripe/i.test(code);
    const usesCodes = TERM.test(code) || API_CALL.test(code);

    lines.forEach((line, i) => {
      const n = i + 1;
      // 鍵とコードの直書きは、ソース以外（設定・文書）も見る。
      const literal = LITERAL_CODE.exec(line)?.[0];
      if (literal && !/(X{4}|0{4}-0{4})/i.test(literal)) {
        hardReview.add(rel, n, "literal_participation_code");
        if (!test && /LIVE/i.test(literal)) hard.add(rel, n, "literal_participation_code");
      }
      for (const { kind } of secretKinds(line)) {
        if (!/^(jissholab|stripe)_/.test(kind)) continue;
        keyReview.add(rel, n, kind);
        if (!test) keyFail = true;
      }
      if (!source || test || isComment(line)) return;

      if (PUBLIC_SECRET_ENV.test(line)) {
        keyReview.add(rel, n, "public_env_secret_name");
        keyFail = true;
      }
      if (/JISSHOLAB_API_KEY|STRIPE_SECRET/.test(line)) {
        keys.add(rel, n, "server_key_reference");
        if (client) {
          keyReview.add(rel, n, "server_key_in_client_file");
          keyFail = true;
        }
      }

      if (/allow_promotion_codes["']?\s*(?::|=>|=)\s*(?:true|True)\b/.test(line)) {
        entry.add(rel, n, "stripe_allow_promotion_codes");
        applied.add(rel, n, "stripe_allow_promotion_codes");
      }
      if (stripe && !client && /\bdiscounts["']?\s*(?::|=>|=(?!=))/.test(line)) applied.add(rel, n, "stripe_discounts");
      if (stripe && !client && /\bpromotion_code["']?\s*(?::|=>|=(?!=))|promotionCodes\.(?:list|create|retrieve)|PromotionCode\.(?:list|create|retrieve)/.test(line)) applied.add(rel, n, "stripe_promotion_code");

      const call = API_CALL.exec(line)?.[1];
      if (call && /jissholab/i.test(code) && HTTP_CLIENT.test(code)) {
        if (client) {
          clientSideApply = true;
          keyReview.add(rel, n, "check_api_called_from_client");
          keyFail = true;
        } else applied.add(rel, n, `check_api_${call}`);
      }

      if (/presentOfferCodeRedeemSheet|presentCodeRedemptionSheet|offerCodeRedemption\s*\(|apps\.apple\.com\/redeem/.test(line)) entry.add(rel, n, "apple_offer_code");
      if (/play\.google\.com\/redeem/.test(line)) entry.add(rel, n, "google_play_redeem");
      if (/ActivateProduct|activateproduct|製品の有効化|store\.steampowered\.com\/account\/registerkey/.test(line)) entry.add(rel, n, "steam_activation");

      if (UI_FILE.test(rel) && INPUT.test(line) && nearby(lines, i, TERM, 4, 6)) {
        entry.add(rel, n, "own_input");
        for (const [platform, pattern] of Object.entries(NATIVE)) if (pattern.test(rel)) nativeInput.add(rel, n, `own_input_${platform}`);
      }
      if (!client && TERM.test(line)) touched.add(rel, n, "server_side_reference");

      const compared = HARD_COMPARE.exec(line)?.[1];
      if (compared && comparedToCode(line, compared)) {
        hard.add(rel, n, "code_compared_with_literal");
        hardReview.add(rel, n, "code_compared_with_literal");
      }
      const assigned = HARD_ASSIGN.exec(line)?.[1];
      if (!compared && assigned && looksLikeCode(assigned)) hardReview.add(rel, n, "code_assigned_from_literal");

      if (usesCodes) {
        if (/already_redeemed/.test(line)) handled.add("already_redeemed");
        if (/\bexpired\b|期限/i.test(line)) handled.add("expired");
        if (/\brevoked\b|利用できなく/i.test(line)) handled.add("revoked");
        if (/\binvalid\b|not[_ ]found|無効|確認できません|正しくありません/i.test(line)) handled.add("invalid");
      }
    });
  }

  const none = (id) => item(id, "not_checked", null, "No source files were recognized.");
  const ownInput = entry.has("own_input");
  const stripeField = entry.has("stripe_allow_promotion_codes");
  const store = ["apple_offer_code", "google_play_redeem", "steam_activation"].some((kind) => entry.has(kind));
  const strong = applied.all.filter((f) => f.kind !== "check_api_verify");

  const items = [];
  if (sources === 0) items.push(none("code_entry_found"));
  else if (entry.count) items.push(evidence("code_entry_found", entry, "Open each place and confirm users can reach it."));
  else items.push(item("code_entry_found", "fail", null, "No input field or redemption link was recognized. It may be in another repository; ask the developer."));

  if (sources === 0) items.push(none("discount_applied_server_side"));
  else if (clientSideApply && strong.length === 0) items.push(item("discount_applied_server_side", "fail", null, "The check API is called from a client file. Move it to the server."));
  else if (strong.length) items.push(evidence("discount_applied_server_side", applied, "A server-side path exists. Confirm it is reached from the entry point and applies the listed benefit."));
  else if (applied.count) items.push(item("discount_applied_server_side", "warn", applied, "The code is verified but no redeem call or Stripe discount was found."));
  else if (store && !ownInput) items.push(item("discount_applied_server_side", "not_checked", null, "The store applies the code. Confirm that the app reads the resulting entitlement."));
  else if (!entry.count) items.push(item("discount_applied_server_side", "not_checked", null, "No entry point was found."));
  else if (touched.count) items.push(item("discount_applied_server_side", "warn", touched, "Code-related server files exist, but no known way of applying a discount was recognized. Read them."));
  else items.push(item("discount_applied_server_side", "fail", null, "An input exists but nothing on the server uses the code."));

  if (sources === 0) items.push(none("api_key_server_only"));
  else if (keyReview.count) items.push(item("api_key_server_only", keyFail ? "fail" : "warn", keyReview, "Keys must be read from the server environment."));
  else items.push(evidence("api_key_server_only", keys, "No key was found in client files or source. Files imported by client files are not followed."));

  if (sources === 0) items.push(none("no_hardcoded_codes"));
  else if (hardReview.count) items.push(item("no_hardcoded_codes", hard.count ? "fail" : "warn", hardReview, "Values are not shown. Open each line."));
  else items.push(evidence("no_hardcoded_codes", null, "No literal codes were recognized."));

  const usesApi = applied.has("check_api_verify") || applied.has("check_api_redeem");
  const missing = ["invalid", "expired", "revoked", "already_redeemed"].filter((s) => !handled.has(s));
  if (!entry.count || (!ownInput && !usesApi)) items.push(item("error_states", "not_checked", null, stripeField || store ? "The payment page or store shows the errors." : "No entry point was found."));
  else if (usesApi ? missing.length === 0 : handled.size > 0) items.push(evidence("error_states", null, "Error states are mentioned. Confirm what the user sees."));
  else items.push(item("error_states", "warn", null, usesApi ? `Not recognized: ${missing.join(", ")}.` : "No handling for a wrong or expired code was recognized."));

  const storePlatform = platforms.some((p) => p === "ios" || p === "android" || p === "pc_game");
  if (nativeInput.count) items.push(item("store_rules", "fail", nativeInput, "An own code field inside a store app must not unlock paid features. Confirm what it grants."));
  else if (!storePlatform) items.push(item("store_rules", "not_checked", null, "Not a store app. This item does not apply."));
  else if (ownInput) items.push(item("store_rules", "warn", null, "The repository has a store app and an own code field. Confirm the field is not shown inside the app."));
  else items.push(item("store_rules", "not_checked", null, "No own code field was recognized in the app. Confirm the current store rules by reading them."));

  items.push(item("test_code_accepted", "not_checked", null, "Needs a person to enter a test code."));

  return {
    skill: "check-code-setup",
    skillVersion: SKILL_VERSION,
    rulesVersion: RULES_VERSION,
    checkedAt: new Date().toISOString(),
    platforms,
    filesRead: repo.texts.size,
    filesSkipped: repo.skipped,
    items,
    /** 当サイトへ送る場合の items。これ以外（ファイル名・行・種類）は送らない。 */
    reportItems: reportItems(items),
    disclaimer: "Candidates found by pattern matching at checkedAt. A person must confirm them.",
  };
}

if (isMain(import.meta.url)) {
  console.log(JSON.stringify(findCodeEntry(targetFromArgs(process.argv.slice(2), "Usage: node find-code-entry.mjs [directory]")), null, 2));
}
