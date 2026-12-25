import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { SKILL_VERSION as securityVersion } from "../skills/check-security/scripts/scan.mjs";
import { SKILL_VERSION as codeVersion } from "../skills/check-code-setup/scripts/find-code-entry.mjs";
import { ROOT } from "./helpers.mjs";

const read = (...p) => readFileSync(path.join(ROOT, ...p), "utf8");
const names = readdirSync(path.join(ROOT, "skills"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
const files = (dir) => readdirSync(path.join(ROOT, dir), { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));

const TOOLS = new Set([
  "get_started", "get_listing_guide", "get_check_rules", "search_products", "list_listings", "get_listing", "create_draft_listing",
  "update_draft_listing", "validate_listing", "run_site_security_check", "report_security_check", "get_code_setup_status",
  "report_code_setup", "issue_test_code", "get_test_redemptions",
]);

test("SKILL.md の形（agentskills.io の仕様）", () => {
  assert.deepEqual(names.sort(), ["check-code-setup", "check-security", "integrate-jissholab", "register-product"]);
  for (const name of names) {
    const body = read("skills", name, "SKILL.md");
    const front = /^---\n([\s\S]*?)\n---\n/.exec(body)[1];
    const field = (key) => new RegExp(`^${key}: (.+)$`, "m").exec(front)?.[1];
    assert.equal(field("name"), name);
    assert.ok(field("description").length <= 1024);
    // YAML の素の値に「: 」があると読めない。
    assert.ok(!field("description").includes(": "), name);
    assert.ok(field("compatibility").length <= 500);
    assert.ok(body.split("\n").length < 500);
    for (const [, ref] of body.matchAll(/`((?:references|scripts)\/[\w./-]+)`/g)) assert.ok(existsSync(path.join(ROOT, "skills", name, ref)), ref);
  }
});

test("書いてある MCP の道具は、決めた名前だけ", () => {
  for (const file of files("skills").filter((f) => f.endsWith(".md"))) {
    for (const [, name] of readFileSync(file, "utf8").matchAll(/`((?:get|list|create|update|validate|run|report|issue|search)_[a-z_]+)`/g)) assert.ok(TOOLS.has(name), `${file}: ${name}`);
  }
});

test("版がそろっている", () => {
  const { version } = JSON.parse(read(".claude-plugin/plugin.json"));
  assert.equal(securityVersion, version);
  assert.equal(codeVersion, version);
  for (const name of names) assert.match(read("skills", name, "SKILL.md"), new RegExp(`version: "${version}"`));
});

test("共通の部分が 2 本で同じ", () => {
  assert.equal(read("skills/check-security/scripts/repo-files.mjs"), read("skills/check-code-setup/scripts/repo-files.mjs"));
});

test("スクリプトは通信も書き込みもしない（依存も無い）", () => {
  for (const file of files("skills").filter((f) => f.endsWith(".mjs"))) {
    for (const [, from] of readFileSync(file, "utf8").matchAll(/^(?:import|\}) .*from "([^"]+)"/gm)) {
      assert.ok(["node:child_process", "node:fs", "node:path", "node:url", "./repo-files.mjs"].includes(from), `${file}: ${from}`);
    }
    assert.doesNotMatch(readFileSync(file, "utf8"), /writeFile|appendFile|createWriteStream|\bawait fetch\(|WebSocket/);
  }
});

test("MCP の接続に値を書かない", () => {
  const server = JSON.parse(read(".mcp.json")).mcpServers.jissholab;
  assert.equal(server.url, "https://jissholab.com/mcp");
  assert.equal(server.headers.Authorization, "Bearer ${JISSHOLAB_MCP_TOKEN:-}");
});
