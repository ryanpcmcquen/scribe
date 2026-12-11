"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const test = require("node:test");

const { prepareSourceReference } = require("../dist/source.js");
const { parseJson, runCli, tempDir } = require("./helpers");

test("source references infer types and fingerprint files without copying them", async (t) => {
  const dir = tempDir(t);
  const imagePath = `${dir}/architecture.png`;
  const imageBytes = Buffer.from("illustrative image bytes");
  writeFileSync(imagePath, imageBytes);

  const image = await prepareSourceReference(imagePath);
  const expectedHash = createHash("sha256").update(imageBytes).digest("hex");
  assert.equal(image.source, imagePath);
  assert.equal(image.sourceType, "image");
  assert.equal(image.sourceHash, expectedHash);
  assert.equal(image.sourceId, `sha256:${expectedHash}`);

  const slackUrl =
    "https://acme.slack.com/archives/C123/p1760000000000000";
  const slack = await prepareSourceReference(slackUrl);
  assert.equal(slack.source, slackUrl);
  assert.equal(slack.sourceType, "slack");
  assert.equal(slack.sourceId, slackUrl);
  assert.equal(slack.sourceHash, undefined);
});

test("capture records source summaries and file fingerprints in Markdown, not binaries", async (t) => {
  const dir = tempDir(t);
  const workspace = `${dir}/journal`;
  const project = `${dir}/project`;
  const filePath = `${project}/review.pdf`;
  const fileBytes = Buffer.from("private pdf binary placeholder");
  mkdirSync(project, { recursive: true });
  writeFileSync(filePath, fileBytes);
  const expectedHash = createHash("sha256").update(fileBytes).digest("hex");
  const env = {
    SCRIBE_CONFIG: `${dir}/config.json`,
    SCRIBE_WORKSPACE: workspace,
    SCRIBE_AUTO_COMMIT: "false",
    SCRIBE_AUTO_PUSH: "false",
  };
  const captured = runCli(
    [
      "capture",
      "--title",
      "Import review PDF",
      "--repo",
      project,
      "--source",
      filePath,
      "--summary",
      "Internal attachment reference REF-7392.",
      "--body",
      "Pages 4–5 describe retry behavior and idempotent imports.",
      "--json",
    ],
    { env },
  );
  assert.equal(captured.status, 0, captured.stderr);
  const payload = parseJson(captured);
  assert.equal(payload.entry.source, filePath);
  assert.equal(payload.entry.sourceType, "pdf");
  assert.equal(payload.entry.sourceId, `sha256:${expectedHash}`);
  assert.equal(payload.entry.sourceHash, expectedHash);

  const month = payload.entry.date.slice(0, 7);
  const markdown = readFileSync(
    `${workspace}/knowledge/${month}/${month}-knowledge.md`,
    "utf8",
  );
  assert.match(markdown, /\*\*Source Type:\*\* pdf/);
  assert.match(markdown, new RegExp(`\\*\\*Source Hash:\\*\\* ${expectedHash}`));
  assert.match(markdown, /Internal attachment reference REF-7392/);
  assert.doesNotMatch(markdown, /private pdf binary placeholder/);
  const search = runCli(["search", "REF-7392", "--json"], { env });
  assert.equal(search.status, 0, search.stderr);
  assert.equal(parseJson(search).results[0].title, "Import review PDF");

  const duplicate = runCli(
    [
      "capture",
      "--title",
      "Import review PDF",
      "--repo",
      project,
      "--source",
      filePath,
      "--summary",
      "Internal attachment reference REF-7392.",
      "--body",
      "Pages 4–5 describe retry behavior and idempotent imports.",
      "--json",
    ],
    { env },
  );
  assert.equal(duplicate.status, 0, duplicate.stderr);
  assert.equal(parseJson(duplicate).deduplicated, true);
});

test("capture requires a summary or body for a source record", (t) => {
  const dir = tempDir(t);
  const result = runCli(
    ["capture", "--title", "Unexplained image", "--source", `${dir}/image.png`],
    {
      env: {
        SCRIBE_CONFIG: `${dir}/config.json`,
        SCRIBE_WORKSPACE: `${dir}/journal`,
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /require a body or summary/);
});
