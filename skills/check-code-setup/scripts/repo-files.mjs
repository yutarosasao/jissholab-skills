/**
 * リポジトリのファイルを集めて読む共通の部分。check-security と check-code-setup に同じ内容で置く
 * （Skill は 1 本だけでも入れられるので、互いのファイルを参照しない。一致は tests/ で確かめる）。
 *
 * 外へ通信しない。書き込まない。見つけた値は返さず、ファイル・行・種類だけを返す。
 */
import { execFileSync } from "node:child_process";
import { closeSync, lstatSync, openSync, readFileSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_FINDINGS = 50;

/** 中身を見ないフォルダ（依存、ビルドの出力、ローカル専用）。 */
const SKIP_DIRS = new Set([
  ".git", ".hg", ".svn", ".local", "node_modules", "bower_components", "vendor", "Pods", "Carthage", "DerivedData",
  ".next", ".nuxt", ".output", ".svelte-kit", ".turbo", ".vercel", ".cache", ".gradle", ".dart_tool", ".venv", "venv",
  "__pycache__", "dist", "build", "out", "target", "coverage", "playwright-report", "test-results",
]);
const BINARY_EXT = /\.(png|jpe?g|gif|webp|avif|ico|icns|bmp|tiff?|psd|mp[34]|mov|webm|wav|ogg|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|aar|apk|aab|ipa|exe|dll|so|dylib|a|o|class|wasm|bin|db|sqlite3?|glb|fbx|blend|uasset|unity3d)$/i;
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|composer\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|Podfile\.lock|pubspec\.lock)$/;
const MINIFIED = /(\.min\.(js|css)|\.map)$/i;

const ENV_BASENAME = /^\.env(\..+|rc)?$/i;
const ENV_EXAMPLE = /\.(example|sample|template|dist|defaults?)$/i;

/** 値が入り得る環境変数のファイル（.env.example などの見本は除く）。中身は読まない。 */
export function isEnvFile(rel) {
  const base = path.posix.basename(rel);
  return ENV_BASENAME.test(base) && !ENV_EXAMPLE.test(base);
}

export function isTestPath(rel) {
  return /(^|\/)(tests?|__tests__|__mocks__|spec|specs|e2e[^/]*|cypress|fixtures?|mocks?|testdata)\//i.test(rel) || /[._-](test|spec|stories)\.[a-z]+$/i.test(rel);
}

export const isSource = (rel) => /\.(m?[jt]sx?|cjs|cts|mts|vue|svelte|astro|html?|erb|haml|ejs|hbs|liquid|py|rb|php|go|rs|java|kts?|cs|swift|mm?|dart|ex|exs|gd|xml|plist)$/i.test(rel);

function git(root, args) {
  // fsmonitor などの設定から、対象のリポジトリが決めたコマンドを動かさない。
  return execFileSync("git", ["-c", "core.fsmonitor=false", "-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

export function isGitRepo(root) {
  try {
    return git(root, ["rev-parse", "--is-inside-work-tree"]).trim() === "true";
  } catch {
    return false;
  }
}

/** .gitignore で外れるか。git の外では null。 */
export function isIgnored(root, rel) {
  try {
    git(root, ["check-ignore", "-q", "--no-index", "--", rel]);
    return true;
  } catch (error) {
    return error?.status === 1 ? false : null;
  }
}

export function trackedFiles(root) {
  return git(root, ["ls-files", "-z"]).split("\0").filter(Boolean);
}

function walk(root) {
  const out = [];
  const visit = (rel) => {
    let entries;
    try {
      entries = readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(child);
      } else if (entry.isFile()) out.push(child);
    }
  };
  visit("");
  return out;
}

/**
 * 対象のファイルの一覧。git の中では、管理中のファイルと、これから管理され得るファイル（無視されていないもの）。
 * 無視されているファイル（.env.local など）は一覧に入らない。
 */
export function listFiles(root) {
  const gitRepo = isGitRepo(root);
  const all = gitRepo ? [...new Set(git(root, ["ls-files", "-co", "--exclude-standard", "-z"]).split("\0").filter(Boolean))] : walk(root);
  const files = all.filter((rel) => !rel.split("/").slice(0, -1).some((dir) => SKIP_DIRS.has(dir))).sort();
  return { gitRepo, all, files };
}

/** 読めるテキストだけを行の配列で返す。env・バイナリ・大きいファイル・シンボリックリンクは読まない（reason を返す）。 */
export function readLines(root, rel) {
  if (isEnvFile(rel)) return { reason: "env" };
  if (BINARY_EXT.test(rel)) return { reason: "binary" };
  if (LOCKFILE.test(rel) || MINIFIED.test(rel)) return { reason: "generated" };
  const file = path.join(root, rel);
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) return { reason: "not_regular" };
    if (stat.size > MAX_FILE_BYTES) return { reason: "too_large" };
    const fd = openSync(file, "r");
    try {
      const head = Buffer.alloc(Math.min(stat.size, 4096));
      readSync(fd, head, 0, head.length, 0);
      if (head.includes(0)) return { reason: "binary" };
    } finally {
      closeSync(fd);
    }
    return { lines: readFileSync(file, "utf8").split(/\r?\n/) };
  } catch {
    return { reason: "unreadable" };
  }
}

/** 一度に全部を読む。skipped は理由ごとの件数。 */
export function loadRepo(root) {
  const { gitRepo, all, files } = listFiles(root);
  const texts = new Map();
  const skipped = {};
  for (const rel of files) {
    const { lines, reason } = readLines(root, rel);
    if (lines) texts.set(rel, lines);
    else skipped[reason] = (skipped[reason] ?? 0) + 1;
  }
  return { root, gitRepo, all, files, texts, skipped };
}

// ---- 秘密の形 ----

const rule = (kind, pattern, extra = {}) => ({ kind, pattern, ...extra });

/** 値の形で分かる秘密。kind だけを出力し、一致した文字列は出力しない。review は人が見て決めるもの。 */
export const SECRET_RULES = [
  rule("private_key", /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----(?:\\n|\s)*[A-Za-z0-9+/=]{40,}/),
  rule("aws_access_key_id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/),
  rule("stripe_live_secret", /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/),
  rule("stripe_test_secret", /\b(?:sk|rk)_test_[A-Za-z0-9]{16,}/, { review: true }),
  rule("webhook_signing_secret", /\bwhsec_[A-Za-z0-9+/=]{24,}/),
  rule("github_token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/),
  rule("anthropic_key", /\bsk-ant-[A-Za-z0-9_-]{24,}/),
  rule("openai_key", /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/),
  rule("slack_token", /\bxox[abeoprs]-[A-Za-z0-9-]{20,}/),
  rule("npm_token", /\bnpm_[A-Za-z0-9]{36}\b/),
  rule("sendgrid_key", /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{32,}/),
  rule("jissholab_live_key", /\bjsl_live_[A-Za-z0-9]{24,}/),
  rule("jissholab_test_key", /\bjsl_test_[A-Za-z0-9]{24,}/, { review: true }),
  // Firebase などの Web 用の鍵は公開される前提のものがあるので、人が見て決める。
  rule("google_api_key", /\bAIza[0-9A-Za-z_-]{35}/, { review: true }),
  rule("url_with_password", /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s:/@"'`$<{]+:(?!\$|<|\{)[^\s@"'`]{6,}@(?!localhost|127\.0\.0\.1|\[::1\]|db[:/]|postgres[:/]|host[:/])[^\s"'`]+/),
];

const ASSIGNMENT = /(?:secret|passw(?:or)?d|token|api_?key|private_?key|access_?key)[A-Za-z0-9_]*["']?\s*[:=]\s*["'`]([A-Za-z0-9+/=_.-]{24,})["'`]/i;

function entropy(text) {
  const counts = new Map();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) bits -= (n / text.length) * Math.log2(n / text.length);
  return bits;
}

const PLACEHOLDER = /(x{6,}|\*{4,}|0{10,}|1234567890|your[_-]|example|sample|dummy|placeholder|changeme|replace[_-]?me|<[^>]*>|\.\.\.)/i;

/** 1 行の中の秘密の候補の種類。値は返さない。 */
export function secretKinds(line, next = "") {
  const kinds = [];
  for (const { kind, pattern, review } of SECRET_RULES) {
    const match = pattern.exec(kind === "private_key" ? `${line}\n${next}` : line);
    if (!match || !line || (kind === "private_key" && !line.includes("PRIVATE KEY"))) continue;
    if (PLACEHOLDER.test(match[0]) || entropy(match[0]) < 2.5) continue;
    kinds.push({ kind, review: Boolean(review) });
  }
  if (kinds.length === 0) {
    const value = ASSIGNMENT.exec(line)?.[1];
    if (value && /[0-9]/.test(value) && /[A-Za-z]/.test(value) && entropy(value) >= 4 && !PLACEHOLDER.test(value)) {
      kinds.push({ kind: "high_entropy_assignment", review: true });
    }
  }
  return kinds;
}

/** ファイル名に秘密が入っている場合に備え、出力する文字列から秘密の形を消す。 */
export function redact(text) {
  let out = text;
  for (const { pattern } of SECRET_RULES) out = out.replace(new RegExp(pattern.source, "g"), "[redacted]");
  return out.replace(/JSL-(LIVE|TEST)-[0-9A-Z-]{8,}/gi, "JSL-$1-[redacted]");
}

// ---- 名前と、画面側のファイル ----

/** ブラウザやアプリに埋め込まれる接頭辞の環境変数に、秘密らしい名前が付いているもの。 */
export const PUBLIC_SECRET_ENV =
  /\b(?:NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|GATSBY|PUBLIC|VUE_APP)_[A-Z0-9_]*(?:SECRET|PRIVATE|PASSWORD|PASSWD|SERVICE_ROLE|JISSHOLAB_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|STRIPE_API_KEY)[A-Z0-9_]*\b/;
const SERVER_DEPS = ["next", "express", "hono", "fastify", "koa", "@nestjs/core", "nuxt", "@sveltejs/kit", "astro", "@remix-run/node", "@react-router/node", "@tanstack/react-start"];
const SPA_DEPS = ["vite", "react-scripts", "@vue/cli-service", "expo", "react-native"];

export function readPackages(repo) {
  const packages = [];
  for (const [rel, lines] of repo.texts) {
    if (path.posix.basename(rel) !== "package.json") continue;
    try {
      const json = JSON.parse(lines.join("\n"));
      const deps = Object.keys({ ...json.dependencies, ...json.devDependencies, ...json.optionalDependencies });
      const dir = path.posix.dirname(rel);
      packages.push({ dir: dir === "." ? "" : `${dir}/`, deps: new Set(deps) });
    } catch {
      // 読めない package.json は無いものとして扱う。
    }
  }
  return packages.sort((a, b) => b.dir.length - a.dir.length);
}

/**
 * 端末やブラウザに届くファイルか。分かるものだけ true にする
 * （"use client" から読み込まれる側のファイルまでは追わない。SKILL.md の手順で人とエージェントが確かめる）。
 */
export function isClientFile(repo, packages, rel) {
  if (isTestPath(rel)) return false;
  if (/(^|\/)(public|static|www)\//.test(rel) || /\.html?$/i.test(rel)) return true;
  if (/\.(swift|mm?|plist|dart|kts?|gd)$/i.test(rel) && !/(^|\/)(server|backend|api|functions)\//i.test(rel)) return true;
  if (/(^|\/)src\/main\/res\//.test(rel)) return true;
  if (/\.server\.[a-z]+$/i.test(rel) || /(^|\/)(server|api|backend|functions)\//i.test(rel)) return false;
  if (/\.client\.[a-z]+$/i.test(rel)) return true;
  const lines = repo.texts.get(rel);
  if (!lines || !/\.(m?[jt]sx?|vue|svelte)$/i.test(rel)) return false;
  if (lines.slice(0, 20).some((line) => /^\s*["']use client["']/.test(line))) return true;
  if (/\.(vue|svelte)$/i.test(rel)) return true;
  const pkg = packages.find((p) => rel.startsWith(p.dir));
  if (!pkg) return false;
  const spa = SPA_DEPS.some((d) => pkg.deps.has(d)) && !SERVER_DEPS.some((d) => pkg.deps.has(d));
  return spa && /^(src|app|components|screens|pages)\//.test(rel.slice(pkg.dir.length));
}

export const isComment = (line) => /^\s*(\/\/|\/\*|\*|#(?!\[)|<!--|\{\/\*)/.test(line);

/** 候補をまとめる。同じ場所・種類は 1 件。出力は上限までで、件数は全部を数える。 */
export function collect() {
  const seen = new Set();
  const findings = [];
  return {
    add(file, line, kind) {
      const key = `${file}:${line}:${kind}`;
      if (seen.has(key)) return;
      seen.add(key);
      findings.push({ file: redact(file), line, kind });
    },
    get count() {
      return findings.length;
    },
    get list() {
      return findings.slice(0, MAX_FINDINGS);
    },
    has: (kind) => findings.some((f) => f.kind === kind),
    every: (test) => findings.every(test),
    all: findings,
  };
}

/** 直接動かされたか。Skill はシンボリックリンクで入ることがあるので、実体の場所で比べる。 */
export function isMain(moduleUrl) {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

/** 引数の 1 つ目を対象のフォルダとして読む。 */
export function targetFromArgs(argv, usage) {
  const args = argv.filter((a) => a !== "--");
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    process.exit(0);
  }
  const target = path.resolve(args[0] ?? ".");
  if (args.length > 1 || args[0]?.startsWith("-") || !statSync(target, { throwIfNoEntry: false })?.isDirectory()) {
    console.error(usage);
    process.exit(2);
  }
  return target;
}

/** 送ってよい形（項目の id・合否・件数だけ）。ファイル名・行・種類は入れない。 */
export const reportItems = (items) => items.map(({ id, status, count }) => (count > 0 ? { id, status, count } : { id, status }));
