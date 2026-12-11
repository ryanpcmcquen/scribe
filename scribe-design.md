# Scribe — Design Document

> Status: implemented core, capture reliability, reminder lifecycle, search/context,
> Flint merge, sync/rebase, redaction, stats, packaging checks, concurrency locking,
> multi-source import, local BM25 catalog, and automatic journal README index.
> Updated on 2026-11-25.

## Purpose

**Scribe** is a standalone tool (own repository, independent of Flint) that maintains a
markdown knowledge base for AI-assisted software work.

- Keeps a markdown record of important findings.
- Organizes what was worked on.
- Remembers things that agents can check later.
- Helps reduce context for agents by surfacing accumulated tribal knowledge useful for
  day-to-day decisions.
- Serves as a record of what was done and decisions made (and why).

Scribe is a *companion*: it should feel like a faithful, dependable companion that just
works, without asking the user anything or requiring manual recording.

## Design principles

1. **Standalone.** Scribe has no dependency on Flint. Flint may consume Scribe's output,
   but Scribe's capture/storage functionality must not be coupled to Flint.
2. **Automatic, prompt-driven capture.** Capture happens during sessions via agent-side
   skills/prompts. No user prompts or consent are required.
3. **Markdown-native storage.** Knowledge lives in a markdown repository that is
   version-controlled with git and optionally pushed to a remote.

## Capture

- Trigger: agent-side skills/prompts for the "top" CLI tools (Claude Code, Cline, OpenCode,
  Codex, Antigravity, etc.).
- Action: agents call `scribe capture`; they do not hand-edit markdown or run git in the
  journal.
- Behavior: during sessions, always automatic — just take notes, commit to the repo, and
  push if it has a remote. No user prompts or consent.
- CLI scope: support the same CLI tools as Flint; capture skills now exist for Claude Code,
  Cline, OpenCode, Codex, and Antigravity under `skills/<cli>/scribe-capture.md`.

## CLI + configuration

Scribe ships a dependency-free Node CLI (`src/cli.ts`):

    scribe init
    scribe capture --title <title> --category <category> --body <markdown> [--source <URL|path>] [--summary <text>]
    # JSON entry from stdin
    scribe capture --stdin
    scribe import <path-or-url> [--format <format>] [--dry-run] [--json]
    scribe read [--month YYYY-MM] [--all] [--repo <path>] [--json]
    scribe reminders [done|snooze|reopen <query>] [--status pending|done|snoozed|all] [--pending] [--json]
    scribe focus [--month YYYY-MM] [--all] [--repo <path>] [--limit <N>] [--stdin] [--bullets] [--json]
    scribe search [<query>] [--repo <path>] [--category <cat>] [--status <status>] [--limit <N>] [--json]
    scribe context [--repo <path>] [--query <text>] [--limit <N>] [--json]
    scribe stats [--month YYYY-MM] [--all] [--repo <path>] [--json]
    scribe verify [--history] [--json]
    scribe catalog <build|search> [<query>] [--limit <N>] [--json]
    scribe sync [--message <msg>] [--no-commit] [--no-push] [--json]
    scribe mcp
    scribe hook <post-commit|agent-stop> [--repo <path>] [--stdin] [--json]
    scribe hooks <install|uninstall|status> [--git] [--repo <path>] [--scan <dir>] [--skills] [--agent <name>] [--all-agents] [--claude-stop] [--json]
    scribe doctor [--json]
    scribe config [--json]

- Capture validates local dates, writes the monthly file, commits, and pushes when a remote
  exists. `--dry-run` validates without writing.
- Source capture stores Markdown references, summaries, and local-file hashes; it never copies
  binary assets or fetches Slack content.
- Capture, reminder updates, and sync are serialized by a per-journal process lock on the
  current machine. Git rebase handles remote changes from other machines; conflicts fail
  visibly without an automatic conflict resolution.
- `npm pack` includes all capture-skill templates. The package test extracts the archive,
  runs the CLI, and verifies that the all-agent skill installer can load the bundled files.
- Storage sanitization redacts home-directory paths and common credential formats. Secret
  detection is heuristic and is not a substitute for avoiding credentials in captured text.
- Configurable `redactionLiterals` apply exact, case-sensitive custom strings to new captures
  and verification without evaluating user-supplied regular expressions.
- `scribe verify` performs a read-only audit of monthly files for malformed records and
  likely secrets. `--history` also checks journal files in commits reachable from local Git
  refs. It does not expose matched secret values or rewrite files or history.
- `scribe import` normalizes Markdown/Obsidian, JSON/JSONL, text, HTML, Git history, and
  HTTP(S) sources locally. It retains provenance, deduplicates unchanged source records, and
  batches writes into a single commit/push.
- The local AI catalog is generated without model/API calls. It uses extractive summaries and
  automatically derived, rarity-weighted keyword tags, refreshes changed months incrementally
  after captures, and returns compact BM25-ranked search results with links to canonical Markdown.
- Config defaults to `~/.config/scribe/config.json` (XDG-aware) with `workspace`, `remote`,
  `agent`, `autoCommit`, and `autoPush` keys. Precedence is flags → environment → config →
  defaults.
- Environment overrides: `SCRIBE_CONFIG`, `SCRIBE_WORKSPACE`, `SCRIBE_REMOTE`,
  `SCRIBE_AGENT`, `SCRIBE_AUTO_COMMIT`, `SCRIBE_AUTO_PUSH`, and
  `SCRIBE_REDACTION_LITERALS`.
- URL imports can read optional request headers from `SCRIBE_IMPORT_HEADERS`; those credentials
  are never written to the journal or catalog.
- `scribe doctor` checks workspace existence, repository root, remotes, and config presence.
- The test suite covers date validation, config precedence, storage round-trips, CLI
  init/capture/read/reminders/focus/doctor, JSON stdin, dry-run, and commit behavior.

## Storage format

- Split by month into folders; applies to both knowledge and reminders.
- Folders & filenames include the month & year (e.g., `2026-11`).

Example layout:

    <scribe workspace>/
      knowledge/
        2026-11/
          2026-11-knowledge.md
      reminders/
        2026-11/
          2026-11-reminders.md

- Reminders: separate lifecycle (pending) from historical knowledge entries.

## Storage / git

- Scribe keeps a git repo in a configurable workspace directory (default:
  `~/notes/scribe-journal`). The knowledge base lives in that separate Scribe
  journal repo — it does not live in Scribe's source repository, which holds
  Scribe's source/design only.
- Notes are committed automatically; pushed to the configured remote when one exists (no push
  when offline or unconfigured).

## Entry schema

Draft format for entries, now tightened into a concrete schema proposal:

### Knowledge — `knowledge/<YYYY-MM>/<YYYY-MM>-knowledge.md`

    ## YYYY-MM

    ### YYYY-MM-DD — <title>

    - **Workspace:** <path>
    - **Agent:** <capturing CLI>
    - **Category:** <finding | decision | work-log>

    <free-form markdown body>

### Reminders — `reminders/<YYYY-MM>/<YYYY-MM>-reminders.md`

    ## YYYY-MM

    ### YYYY-MM-DD — <title>

    - **Priority:** <p1 | p2 | p3>
    - **Context:** <why it is pending>

    <actionable pending item>

Reminders keep a distinct lifecycle (pending) from historical knowledge entries.

### Concrete schema proposal

Field sets per category — plain markdown lists rather than frontmatter, so entries stay
plain, greppable, and git-friendly:

**Knowledge entry**

- `title` — from the heading (`### YYYY-MM-DD — <title>`).
- `date` — implied by the heading + filename; no separate field needed.
- `workspace` — repo or path the insight applies to.
- `agent` — capturing CLI (claude | codex | cline | opencode | antigravity, etc.).
- `category` — `finding` | `decision` | `work-log`.
- Body — free-form markdown: context, decision, rationale, follow-ups.

**Reminders entry**

- `priority` — `p1` | `p2` | `p3`.
- `context` — why it is pending.
- Body — actionable pending item.

### Worked example

Knowledge (`knowledge/2026-11/2026-11-knowledge.md`):

    ## 2026-11

    ### 2026-11-03 — Split Scribe storage into per-month knowledge files

    - **Workspace:** ~/notes/scribe-journal
    - **Agent:** opencode
    - **Category:** decision

    Moved from a single KNOWLEDGE.md with month headers to per-month files under
    `knowledge/<YYYY-MM>/<YYYY-MM>-knowledge.md`. A bot reads exactly one file per period;
    no header parsing; chronological order falls out of the filename; reads stay small as
    the knowledge base accumulates.

Reminders (`reminders/2026-11/2026-11-reminders.md`):

    ## 2026-11

    ### 2026-11-03 — Configure Scribe git remote before first push

    - **Priority:** p2
    - **Context:** Auto-commit works; push needs a configured remote and auth.

    Add the remote to the Scribe workspace repo and verify push before relying on it.

## Read path / Flint's merge

Flint's morning brief / "Focus for today" synthesis merges multiple inputs:

1. Scribe knowledge entries (accumulated).
2. Flint-discovered sessions (recent work).
3. Git state (uncommitted changes / suggested focus).
4. MCP / messaging-derived priorities.

Flint produces a ranked focus list and overview from this merged input.

## Implemented capabilities

- Cross-month search and compact context retrieval.
- Approximate token-budgeted context packs with relative Markdown source paths and original
  entry headings.
- Reminder lifecycle (`done`, `snooze`, `reopen`) and active-reminder focus integration.
- Multi-source focus composition consumed by Flint's morning brief.
- Multi-machine Git synchronization with rebase retry, plus local process locking to
  serialize capture and journal updates.
- Capture hooks, stdio MCP server, OpenCode plugin, all-agent skill installation, and
  multi-repository hook scanning, with verified global paths for the five supported agents.
- Monthly summary statistics and age-based focus score decay.
- Read-only journal verification for malformed markdown records and likely secrets.
- Reachable Git history scanning and configurable exact-literal redaction.
- Multi-format knowledge import and a local, incrementally refreshed AI retrieval catalog.
- Automatic README monthly index maintenance in the journal, preserving content outside its
  managed table-of-contents section.
- Verified global skill destinations for OpenCode, Claude Code, Codex, Cline, and Antigravity.
- GitHub Actions CI, repository privacy/style checks, and npm package archive smoke tests.

## Open design questions

- How should automatic local tags balance precision and recall while staying useful across
  different workspaces and writing styles?

## Next steps

- Observe the package install and sync flows in regular use before adding more features.
- Tune automatic tag relevance based on real catalog searches and context-pack results.
- Expand import adapters only when actual source formats require more than the current generic
  Markdown, structured-data, HTML, Git, and URL readers.
- Periodically recheck agent skill destination paths against upstream conventions.
