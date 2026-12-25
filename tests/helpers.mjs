import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const script = (skill, name) => path.join(ROOT, "skills", skill, "scripts", name);

/** 見本の小さいリポジトリを一時フォルダに作る。git: true なら管理中のファイルにする（コミットはしない）。 */
export function makeRepo(t, files, { git = true, gitignore = ".env\n.env.*\n!.env.example\nnode_modules/\n" } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "jissholab-skills-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const all = gitignore === null ? files : { ".gitignore": gitignore, ...files };
  for (const [rel, body] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), body);
  }
  if (git) {
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("git", ["-C", dir, "add", "-A"]);
  }
  return dir;
}

export function run(file, dir) {
  const stdout = execFileSync(process.execPath, [file, dir], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const result = JSON.parse(stdout);
  return { stdout, result, item: (id) => result.items.find((i) => i.id === id), kinds: (id) => result.items.find((i) => i.id === id).findings.map((f) => f.kind) };
}

/** 本物らしい鍵の文字列をファイルに置かないため、実行のときに組み立てる。 */
const BODY = ["q7Rk2Vw9", "Zt4Bn6Ym", "Xc3Lp8Hs", "Jd5Gf1Qa", "Ue0TiOo7"].join("");
export const fake = {
  stripeLive: ["sk", "live", BODY.slice(0, 32)].join("_"),
  jissholabLive: ["jsl", "live", BODY.slice(0, 31)].join("_"),
  github: ["ghp", BODY.slice(0, 36)].join("_"),
  code: ["JSL", "LIVE", "7K2M", "9PQR", "4TVW", "8XYZ"].join("-"),
};
