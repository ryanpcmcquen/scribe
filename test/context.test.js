"use strict";

const assert = require("node:assert/strict");
const { join } = require("node:path");
const test = require("node:test");

const { KnowledgeBase } = require("../dist/storage/index.js");
const { buildContextPack } = require("../dist/search/index.js");
const { parseJson, runCli, tempDir } = require("./helpers");

test("buildContextPack includes relative source references", (t) => {
  const dir = tempDir(t);
  const workspace = join(dir, "journal");
  const storage = new KnowledgeBase(workspace);
  storage.appendKnowledgeEntry({
    date: "2026-11-17",
    title: "Budget context output",
    workspace: "~/code/app",
    agent: "OpenCode",
    category: "decision",
    body: "Keep Markdown canonical and retrieve only relevant notes.",
    source: "https://acme.slack.com/archives/C123/p1760000000000000",
    sourceType: "slack",
  });
  storage.appendReminder({
    date: "2026-11-17",
    title: "Review context budget",
    priority: "p1",
    context: "Keep prompts bounded.",
    action: "Set a safe context limit.",
  });

  const pack = buildContextPack(storage, { workspace: "~/code/app" });
  assert.equal(pack.references.length, 2);
  assert.ok(
    pack.references.some(
      (reference) =>
        reference.kind === "knowledge" &&
        reference.path === "knowledge/2026-11/2026-11-knowledge.md" &&
        reference.heading === "### 2026-11-17 — Budget context output" &&
        reference.origin === "https://acme.slack.com/archives/C123/p1760000000000000" &&
        reference.sourceType === "slack",
    ),
  );
  assert.ok(
    pack.references.some(
      (reference) =>
        reference.kind === "reminder" &&
        reference.path === "reminders/2026-11/2026-11-reminders.md",
    ),
  );
  assert.match(pack.markdown, /Source: knowledge\/2026-11/);
  assert.match(pack.markdown, /origin \(slack\): https:\/\/acme\.slack\.com/);
});

test("maxTokens bounds compact context and JSON output includes source references", (t) => {
  const dir = tempDir(t);
  const workspace = join(dir, "journal");
  const env = {
    SCRIBE_CONFIG: join(dir, "config.json"),
    SCRIBE_WORKSPACE: workspace,
    SCRIBE_AUTO_COMMIT: "false",
    SCRIBE_AUTO_PUSH: "false",
  };
  const init = runCli(
    ["init", "--workspace", workspace, "--no-git", "--json"],
    { env },
  );
  assert.equal(init.status, 0, init.stderr);

  for (let index = 0; index < 12; index++) {
    const capture = runCli(
      [
        "capture",
        "--date",
        "2026-11-17",
        "--title",
        `Context note ${index}`,
        "--category",
        index % 3 === 0 ? "decision" : "work-log",
        "--repo",
        `${dir}/app`,
        "--body",
        `Important context ${index}. ${"Long detail about local retrieval and markdown indexing. ".repeat(20)}`,
        "--no-commit",
        "--no-push",
        "--json",
      ],
      { env },
    );
    assert.equal(capture.status, 0, capture.stderr);
  }

  const result = runCli(
    [
      "context",
      "--repo",
      `${dir}/app`,
      "--max-tokens",
      "512",
      "--json",
    ],
    { env },
  );
  assert.equal(result.status, 0, result.stderr);
  const pack = parseJson(result);
  assert.ok(pack.estimatedTokens <= 512, `${pack.estimatedTokens} exceeds budget`);
  assert.ok(pack.references.length > 0);
  assert.ok(pack.references.every((reference) => !reference.path.startsWith("/")));
  assert.ok(
    JSON.stringify(pack).length < 512 * 5,
    "serialized context should remain compact",
  );

  const markdown = runCli(
    [
      "context",
      "--repo",
      `${dir}/app`,
      "--max-tokens",
      "512",
    ],
    { env },
  );
  assert.equal(markdown.status, 0, markdown.stderr);
  assert.match(markdown.stdout, /Source: knowledge\//);
});

test("context maxTokens rejects values outside the supported range", (t) => {
  const dir = tempDir(t);
  const env = {
    SCRIBE_CONFIG: join(dir, "config.json"),
    SCRIBE_WORKSPACE: join(dir, "journal"),
  };
  const invalid = runCli(
    ["context", "--max-tokens", "64", "--json"],
    { env },
  );
  assert.equal(invalid.status, 1);
  assert.match(parseJson(invalid).error, /expected 128-100000/);
});
