"use strict";

const assert = require("node:assert/strict");
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const {
  createOpenCodePlugin,
  SCRIBE_SYSTEM_DIRECTIVE,
} = require("../dist/plugins/opencode.js");
const {
  ALL_SKILL_AGENTS,
  agentSkillPathForAgent,
  agentSkillStatuses,
  installAgentSkills,
  parseAgentSkillTarget,
} = require("../dist/hooks/index.js");
const { parseJson, runCli, tempDir } = require("./helpers");

const hasGit =
  spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;

function initGitProject(dir) {
  mkdirSync(dir, { recursive: true });
  spawnSync("git", ["init", "-b", "main"], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["config", "user.email", "test@example.com"], {
    cwd: dir,
    encoding: "utf8",
  });
  spawnSync("git", ["config", "user.name", "Test User"], {
    cwd: dir,
    encoding: "utf8",
  });
}

test("scribe hook post-commit captures commits and deduplicates reruns", (t) => {
  if (!hasGit) return t.skip("git is not installed");
  const dir = tempDir(t);
  const journal = `${dir}/journal`;
  const repo = `${dir}/app`;
  const env = {
    SCRIBE_CONFIG: `${dir}/config.json`,
    SCRIBE_WORKSPACE: journal,
  };

  runCli(["init", "--workspace", journal, "--json"], { env });
  initGitProject(repo);
  writeFileSync(`${repo}/index.js`, "console.log('ok');\n");
  spawnSync("git", ["add", "index.js"], { cwd: repo, encoding: "utf8" });
  spawnSync(
    "git",
    ["commit", "-m", "fix: resolve startup race condition"],
    { cwd: repo, encoding: "utf8" },
  );

  const first = runCli(
    ["hook", "post-commit", "--repo", repo, "--agent", "OpenCode", "--json"],
    { env },
  );
  assert.equal(first.status, 0, first.stderr);
  const firstOut = parseJson(first);
  assert.equal(firstOut.ok, true);
  assert.equal(firstOut.skipped, false);
  assert.equal(firstOut.entry.category, "finding");
  assert.equal(firstOut.entry.title, "fix: resolve startup race condition");
  assert.match(firstOut.entry.body, /Commit `[0-9a-f]+` — Files: `index\.js`\./);

  const second = runCli(
    ["hook", "post-commit", "--repo", repo, "--agent", "OpenCode", "--json"],
    { env },
  );
  assert.equal(second.status, 0, second.stderr);
  const secondOut = parseJson(second);
  assert.equal(secondOut.skipped, true);
  assert.equal(secondOut.reason, "commit already captured");
});

test("scribe hook post-commit skips the Scribe journal repo itself", (t) => {
  if (!hasGit) return t.skip("git is not installed");
  const dir = tempDir(t);
  const journal = `${dir}/journal`;
  const env = {
    SCRIBE_CONFIG: `${dir}/config.json`,
    SCRIBE_WORKSPACE: journal,
  };

  runCli(["init", "--workspace", journal, "--json"], { env });

  const result = runCli(
    ["hook", "post-commit", "--repo", journal, "--json"],
    { env },
  );
  assert.equal(result.status, 0, result.stderr);
  const out = parseJson(result);
  assert.equal(out.skipped, true);
  assert.match(out.reason, /Scribe journal itself/);
});

test("scribe hook agent-stop captures stdin payload and deduplicates", (t) => {
  const dir = tempDir(t);
  const journal = `${dir}/journal`;
  const env = {
    SCRIBE_CONFIG: `${dir}/config.json`,
    SCRIBE_WORKSPACE: journal,
    SCRIBE_AUTO_COMMIT: "false",
    SCRIBE_AUTO_PUSH: "false",
  };

  const payload = JSON.stringify({
    title: "Decided to expose stdio MCP server",
    summary: "Added zero-dependency JSON-RPC 2.0 MCP server for all five CLI agents.",
    workspace: `${dir}/app`,
    agent: "Claude Code",
  });

  const first = runCli(["hook", "agent-stop", "--stdin", "--json"], {
    env,
    input: payload,
  });
  assert.equal(first.status, 0, first.stderr);
  const firstOut = parseJson(first);
  assert.equal(firstOut.skipped, false);
  assert.equal(firstOut.entry.category, "decision");

  const second = runCli(["hook", "agent-stop", "--stdin", "--json"], {
    env,
    input: payload,
  });
  assert.equal(second.status, 0, second.stderr);
  const secondOut = parseJson(second);
  assert.equal(secondOut.skipped, true);
});

test("Claude Code Stop payload captures last assistant message and skips continuation hooks", (t) => {
  const dir = tempDir(t);
  const env = {
    SCRIBE_CONFIG: `${dir}/config.json`,
    SCRIBE_WORKSPACE: `${dir}/journal`,
    SCRIBE_AUTO_COMMIT: "false",
    SCRIBE_AUTO_PUSH: "false",
  };
  const payload = {
    hook_event_name: "Stop",
    stop_hook_active: false,
    cwd: `${dir}/app`,
    last_assistant_message: "Implemented the importer.\n\nAdded safe retries.",
  };

  const captured = runCli(["hook", "agent-stop", "--stdin", "--json"], {
    env,
    input: JSON.stringify(payload),
  });
  assert.equal(captured.status, 0, captured.stderr);
  assert.equal(parseJson(captured).entry.title, "Implemented the importer.");
  assert.equal(parseJson(captured).entry.workspace, `${dir}/app`);

  const continued = runCli(["hook", "agent-stop", "--stdin", "--json"], {
    env,
    input: JSON.stringify({
      ...payload,
      stop_hook_active: true,
      last_assistant_message: "Do not capture this continuation.",
    }),
  });
  assert.equal(continued.status, 0, continued.stderr);
  assert.equal(parseJson(continued).skipped, true);
  assert.match(parseJson(continued).reason, /already triggered a continuation/);
});

test("Claude Code Stop hook install, status, and uninstall preserve settings", (t) => {
  const dir = tempDir(t);
  const homeDir = `${dir}/home`;
  const settingsPath = `${homeDir}/.claude/settings.json`;
  const settings = {
    model: "sonnet",
    customSetting: { keep: true },
    hooks: {
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [{ type: "command", command: "echo existing" }],
        },
      ],
      Stop: [
        {
          matcher: "",
          hooks: [{ type: "command", command: "echo existing stop hook" }],
        },
      ],
    },
  };
  mkdirSync(`${homeDir}/.claude`, { recursive: true });
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  const env = {
    HOME: homeDir,
    SCRIBE_CONFIG: `${dir}/config.json`,
    SCRIBE_WORKSPACE: `${dir}/journal`,
  };

  const first = runCli(
    ["hooks", "install", "--claude-stop", "--json"],
    { env },
  );
  assert.equal(first.status, 0, first.stderr);
  assert.equal(parseJson(first).claudeStopHook.installed, true);
  const installedSettings = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.deepEqual(installedSettings.model, settings.model);
  assert.deepEqual(installedSettings.customSetting, settings.customSetting);
  assert.deepEqual(installedSettings.hooks.PreToolUse, settings.hooks.PreToolUse);
  assert.equal(installedSettings.hooks.Stop.length, 2);
  assert.equal(
    installedSettings.hooks.Stop.flatMap((group) => group.hooks).filter(
      (hook) => hook.command === "scribe hook agent-stop --stdin",
    ).length,
    1,
  );

  const again = runCli(
    ["hooks", "install", "--claude-stop", "--json"],
    { env },
  );
  assert.equal(again.status, 0, again.stderr);
  assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).hooks.Stop.length, 2);
  const status = parseJson(
    runCli(["hooks", "status", "--claude-stop", "--json"], { env }),
  );
  assert.equal(status.claudeStopHook.installed, true);

  const uninstall = runCli(
    ["hooks", "uninstall", "--claude-stop", "--json"],
    { env },
  );
  assert.equal(uninstall.status, 0, uninstall.stderr);
  assert.equal(parseJson(uninstall).claudeStopHook.removed, true);
  const finalSettings = JSON.parse(readFileSync(settingsPath, "utf8"));
  assert.deepEqual(finalSettings, settings);
});

test("Claude Code Stop hook refuses malformed settings without overwriting them", (t) => {
  const dir = tempDir(t);
  const homeDir = `${dir}/home`;
  const settingsPath = `${homeDir}/.claude/settings.json`;
  const original = "{ invalid json";
  mkdirSync(`${homeDir}/.claude`, { recursive: true });
  writeFileSync(settingsPath, original);
  const result = runCli(
    ["hooks", "install", "--claude-stop", "--json"],
    {
      env: {
        HOME: homeDir,
        SCRIBE_CONFIG: `${dir}/config.json`,
        SCRIBE_WORKSPACE: `${dir}/journal`,
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(parseJson(result).error, /cannot parse Claude Code settings/);
  assert.equal(readFileSync(settingsPath, "utf8"), original);
});

test("scribe hooks install, status, and uninstall preserve existing post-commit hooks", (t) => {
  if (!hasGit) return t.skip("git is not installed");
  const dir = tempDir(t);
  const repo = `${dir}/app`;
  initGitProject(repo);

  const hookFile = `${repo}/.git/hooks/post-commit`;
  writeFileSync(hookFile, "#!/bin/sh\necho 'custom hook'\n");

  const install = parseJson(
    runCli(["hooks", "install", "--git", "--repo", repo, "--json"]),
  );
  assert.equal(install.gitHook.installed, true);
  assert.match(readFileSync(hookFile, "utf8"), /echo 'custom hook'/);
  assert.match(readFileSync(hookFile, "utf8"), /scribe hook post-commit/);

  const status = parseJson(
    runCli(["hooks", "status", "--repo", repo, "--json"]),
  );
  assert.equal(status.gitHook.installed, true);

  const uninstall = parseJson(
    runCli(["hooks", "uninstall", "--repo", repo, "--json"]),
  );
  assert.equal(uninstall.gitHook.removed, true);
  assert.ok(existsSync(hookFile));
  assert.match(readFileSync(hookFile, "utf8"), /echo 'custom hook'/);
  assert.doesNotMatch(readFileSync(hookFile, "utf8"), /scribe hook post-commit/);
});

test("scribe hooks --scan installs, checks, and uninstalls across multiple repos while skipping journal", (t) => {
  if (!hasGit) return t.skip("git is not installed");
  const dir = tempDir(t);
  const journal = `${dir}/scribe-journal`;
  const repoOne = `${dir}/repo-one`;
  const repoTwo = `${dir}/repo-two`;
  initGitProject(journal);
  initGitProject(repoOne);
  initGitProject(repoTwo);

  const env = {
    SCRIBE_CONFIG: `${dir}/config.json`,
    SCRIBE_WORKSPACE: journal,
  };

  const install = parseJson(
    runCli(["hooks", "install", "--scan", dir, "--json"], { env }),
  );
  assert.equal(install.ok, true);
  assert.equal(install.gitHooks.length, 2);
  assert.ok(install.gitHooks.every((item) => item.installed === true));
  assert.equal(existsSync(`${journal}/.git/hooks/post-commit`), false);

  const status = parseJson(
    runCli(["hooks", "status", "--scan", dir, "--json"], { env }),
  );
  assert.equal(status.gitHooks.length, 2);
  assert.ok(status.gitHooks.every((item) => item.installed === true));

  const uninstall = parseJson(
    runCli(["hooks", "uninstall", "--scan", dir, "--json"], { env }),
  );
  assert.equal(uninstall.gitHooks.length, 2);
  assert.ok(uninstall.gitHooks.every((item) => item.removed === true));
});

test("installAgentSkills installs skill templates for all five supported agents", (t) => {
  const dir = tempDir(t);
  const homeDir = `${dir}/home`;
  const configHome = `${dir}/config`;

  assert.equal(
    agentSkillPathForAgent("opencode", homeDir, configHome),
    `${configHome}/opencode/skills/scribe-capture/SKILL.md`,
  );
  assert.equal(
    agentSkillPathForAgent("claude-code", homeDir, configHome),
    `${homeDir}/.claude/skills/scribe-capture/SKILL.md`,
  );
  assert.equal(
    agentSkillPathForAgent("codex", homeDir, configHome),
    `${homeDir}/.agents/skills/scribe-capture/SKILL.md`,
  );
  assert.equal(
    agentSkillPathForAgent("cline", homeDir, configHome),
    `${homeDir}/.cline/skills/scribe-capture/SKILL.md`,
  );
  assert.equal(
    agentSkillPathForAgent("antigravity", homeDir, configHome),
    `${homeDir}/.gemini/config/skills/scribe-capture/SKILL.md`,
  );

  const beforeInstall = agentSkillStatuses({ homeDir, configHome });
  assert.ok(beforeInstall.every((item) => item.installed === false));

  const results = installAgentSkills({ homeDir, configHome });
  assert.equal(results.length, ALL_SKILL_AGENTS.length);
  for (const item of results) {
    assert.equal(item.installed, true);
    assert.ok(existsSync(item.skillPath));
    assert.match(readFileSync(item.skillPath, "utf8"), /scribe capture/);
  }
  assert.ok(
    agentSkillStatuses({ homeDir, configHome }).every(
      (item) => item.installed === true,
    ),
  );

  const status = parseJson(
    runCli(["hooks", "status", "--skills", "--json"], {
      env: { XDG_CONFIG_HOME: configHome },
    }),
  );
  assert.deepEqual(
    status.agentSkills.map((item) => item.agent),
    ["opencode"],
  );
  assert.ok(status.agentSkills.every((item) => item.installed === true));
});

test("Claude Code agent selection installs only the Claude skill even with a spaced name", (t) => {
  const dir = tempDir(t);
  const homeDir = `${dir}/home`;
  const configHome = `${dir}/config`;
  const env = {
    HOME: homeDir,
    XDG_CONFIG_HOME: configHome,
    SCRIBE_CONFIG: `${dir}/scribe-config.json`,
    SCRIBE_WORKSPACE: `${dir}/journal`,
  };

  assert.equal(parseAgentSkillTarget("Claude Code"), "claude-code");
  assert.equal(parseAgentSkillTarget("codex"), "codex");

  const install = runCli(
    ["hooks", "install", "--skills", "--agent", "Claude", "Code", "--json"],
    { env },
  );
  assert.equal(install.status, 0, install.stderr);
  const result = parseJson(install);
  assert.equal(result.agentSkills.length, 1);
  assert.equal(result.agentSkills[0].agent, "claude-code");
  assert.ok(
    existsSync(
      `${homeDir}/.claude/skills/scribe-capture/SKILL.md`,
    ),
  );
  assert.equal(
    existsSync(
      `${configHome}/opencode/skills/scribe-capture/SKILL.md`,
    ),
    false,
  );

  const conflict = runCli(
    [
      "hooks",
      "install",
      "--skills",
      "--all-agents",
      "--agent",
      "codex",
      "--json",
    ],
    { env },
  );
  assert.equal(conflict.status, 1);
  assert.match(parseJson(conflict).error, /either --all-agents or --agent/);
});

test("createOpenCodePlugin registers tools and injects context directive", async (t) => {
  const dir = tempDir(t);
  const plugin = createOpenCodePlugin({
    workspace: `${dir}/journal`,
    autoCommit: false,
    autoPush: false,
  });

  const registeredTools = [];
  const sessionHooks = {};

  const cleanup = await plugin.setup({
    location: { directory: `${dir}/project` },
    tool: {
      async transform(cb) {
        cb({
          add(tool) {
            registeredTools.push(tool);
          },
        });
        return { async dispose() {} };
      },
    },
    session: {
      async hook(name, cb) {
        sessionHooks[name] = cb;
        return { async dispose() {} };
      },
    },
  });

  assert.equal(registeredTools.length, 6);
  const system = [{ type: "text", text: "Base instructions." }];
  await sessionHooks.context({ sessionID: "ses_1", system });
  await sessionHooks.context({ sessionID: "ses_1", system });
  assert.equal(system.length, 2);
  assert.equal(system[1].text, SCRIBE_SYSTEM_DIRECTIVE);

  const captureTool = registeredTools.find((tool) => tool.name === "scribe_capture");
  const res = await captureTool.execute({
    title: "Plugin tool capture",
    category: "work-log",
    body: "Recorded from OpenCode plugin tool.",
  });
  const parsed = JSON.parse(res.content);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.entry.title, "Plugin tool capture");

  cleanup();
});
