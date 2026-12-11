import { resolvePath, tildifyPath } from "../config";
import { localDate } from "../date";
import {
  effectiveReminderStatus,
  isReminderActive,
  KnowledgeBase,
  KnowledgeEntry,
  ReminderEntry,
  ReminderStatus,
} from "../storage";

export interface SearchOptions {
  query?: string;
  workspace?: string;
  category?: KnowledgeEntry["category"];
  status?: ReminderStatus | "all";
  month?: string;
  kind?: "all" | "knowledge" | "reminders";
  limit?: number;
  asOfDate?: string;
}

export interface SearchResultItem {
  kind: "knowledge" | "reminder";
  score: number;
  date: string;
  title: string;
  workspace?: string;
  category?: KnowledgeEntry["category"];
  priority?: ReminderEntry["priority"];
  status?: ReminderStatus;
  snippet: string;
  knowledge?: KnowledgeEntry;
  reminder?: ReminderEntry;
}

export interface ContextOptions {
  workspace?: string;
  query?: string;
  limit?: number;
  asOfDate?: string;
  maxTokens?: number;
}

export interface ContextReference {
  kind: "knowledge" | "reminder";
  date: string;
  title: string;
  path: string;
  heading: string;
  origin?: string;
  sourceType?: string;
}

export interface ContextPack {
  workspace: string | null;
  query: string | null;
  decisions: KnowledgeEntry[];
  findings: KnowledgeEntry[];
  recentWork: KnowledgeEntry[];
  activeReminders: ReminderEntry[];
  references: ContextReference[];
  markdown: string;
  maxTokens?: number;
  estimatedTokens: number;
}

const CATEGORY_BASE_SCORE: Record<KnowledgeEntry["category"], number> = {
  decision: 3,
  finding: 2,
  "work-log": 1,
};

const PRIORITY_BASE_SCORE: Record<ReminderEntry["priority"], number> = {
  p1: 4,
  p2: 3,
  p3: 2,
};

function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9_-]+/i)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

function normalizeWorkspaceFilter(workspace?: string): string | undefined {
  if (!workspace || !workspace.trim()) return undefined;
  return tildifyPath(resolvePath(workspace.trim()));
}

function matchesWorkspace(entryWorkspace: string, filter: string): boolean {
  if (!entryWorkspace) return false;
  if (entryWorkspace === filter) return true;
  const entryBase = entryWorkspace.split("/").filter(Boolean).pop() ?? "";
  const filterBase = filter.split("/").filter(Boolean).pop() ?? "";
  return Boolean(entryBase && entryBase === filterBase && !filter.includes("/"));
}

function makeSnippet(text: string, maxLen = 180): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 3)}...`;
}

function scoreTextMatch(
  phrase: string,
  tokens: string[],
  title: string,
  secondary: string,
  body: string,
): number {
  if (!phrase && tokens.length === 0) return 1;

  const lowerTitle = title.toLowerCase();
  const lowerSecondary = secondary.toLowerCase();
  const lowerBody = body.toLowerCase();

  let score = 0;
  if (phrase) {
    if (lowerTitle.includes(phrase)) score += 10;
    if (lowerSecondary.includes(phrase)) score += 4;
    if (lowerBody.includes(phrase)) score += 5;
  }

  let matchedTokens = 0;
  for (const token of tokens) {
    let tokenMatched = false;
    if (lowerTitle.includes(token)) {
      score += 4;
      tokenMatched = true;
    }
    if (lowerSecondary.includes(token)) {
      score += 2;
      tokenMatched = true;
    }
    if (lowerBody.includes(token)) {
      score += 2;
      tokenMatched = true;
    }
    if (tokenMatched) matchedTokens++;
  }

  if (tokens.length > 0 && matchedTokens === 0) {
    return 0;
  }
  if (tokens.length > 1 && matchedTokens === tokens.length) {
    score += 4;
  }
  return score;
}

export function searchKnowledgeBase(
  storage: KnowledgeBase,
  options: SearchOptions = {},
): SearchResultItem[] {
  const phrase = (options.query ?? "").trim().toLowerCase();
  const tokens = tokenizeQuery(phrase);
  const workspaceFilter = normalizeWorkspaceFilter(options.workspace);
  const kind = options.kind ?? "all";
  const limit = options.limit && options.limit > 0 ? options.limit : 20;
  const asOfDate = options.asOfDate ?? localDate();

  const results: SearchResultItem[] = [];

  if (kind === "all" || kind === "knowledge") {
    const entries = options.month
      ? storage.readKnowledge(options.month)
      : storage.readAllKnowledge();

    for (const entry of entries) {
      if (options.category && entry.category !== options.category) continue;
      if (workspaceFilter && !matchesWorkspace(entry.workspace, workspaceFilter)) {
        continue;
      }

      const matchScore = scoreTextMatch(
        phrase,
        tokens,
        entry.title,
        [
          entry.workspace,
          entry.category,
          entry.agent,
          entry.sourceType ?? "",
          entry.source ?? "",
          entry.sourceId ?? "",
          entry.summary ?? "",
        ].join(" "),
        entry.body,
      );
      if (matchScore === 0) continue;

      const score = matchScore + (CATEGORY_BASE_SCORE[entry.category] ?? 1);
      results.push({
        kind: "knowledge",
        score,
        date: entry.date,
        title: entry.title,
        workspace: entry.workspace,
        category: entry.category,
        snippet: makeSnippet(entry.body || entry.title),
        knowledge: entry,
      });
    }
  }

  if (
    (kind === "all" || kind === "reminders") &&
    !options.category &&
    (!workspaceFilter || kind === "reminders")
  ) {
    const reminders = options.month
      ? storage.readReminders(options.month)
      : storage.readAllReminders();

    for (const reminder of reminders) {
      const status = effectiveReminderStatus(reminder, asOfDate);
      if (
        options.status &&
        options.status !== "all" &&
        status !== options.status
      ) {
        continue;
      }

      const matchScore = scoreTextMatch(
        phrase,
        tokens,
        reminder.title,
        `${reminder.priority} ${status} ${reminder.context}`,
        `${reminder.context}\n${reminder.action}`,
      );
      if (matchScore === 0) continue;

      const score = matchScore + (PRIORITY_BASE_SCORE[reminder.priority] ?? 1);
      results.push({
        kind: "reminder",
        score,
        date: reminder.date,
        title: reminder.title,
        priority: reminder.priority,
        status,
        snippet: makeSnippet(reminder.action || reminder.context || reminder.title),
        reminder,
      });
    }
  }

  return results
    .sort((a, b) => b.score - a.score || b.date.localeCompare(a.date))
    .slice(0, limit);
}

export function buildContextPack(
  storage: KnowledgeBase,
  options: ContextOptions = {},
): ContextPack {
  const workspaceFilter = normalizeWorkspaceFilter(options.workspace);
  const query = options.query?.trim() || null;
  const perSectionLimit = options.limit && options.limit > 0 ? options.limit : 5;
  const asOfDate = options.asOfDate ?? localDate();

  let knowledge = storage.readAllKnowledge();
  if (workspaceFilter) {
    knowledge = knowledge.filter((entry) =>
      matchesWorkspace(entry.workspace, workspaceFilter),
    );
  }

  if (query) {
    const matched = searchKnowledgeBase(storage, {
      query,
      workspace: options.workspace,
      kind: "knowledge",
      limit: perSectionLimit * 4,
      asOfDate,
    });
    knowledge = matched
      .map((item) => item.knowledge)
      .filter((entry): entry is KnowledgeEntry => Boolean(entry));
  } else {
    knowledge = [...knowledge].sort((a, b) => b.date.localeCompare(a.date));
  }

  const rawDecisions = knowledge
    .filter((entry) => entry.category === "decision")
    .slice(0, perSectionLimit);
  const rawFindings = knowledge
    .filter((entry) => entry.category === "finding")
    .slice(0, perSectionLimit);
  const rawRecentWork = knowledge
    .filter((entry) => entry.category === "work-log")
    .slice(0, perSectionLimit);

  const rawActiveReminders = storage
    .readAllReminders()
    .filter((entry) => isReminderActive(entry, asOfDate))
    .sort(
      (a, b) =>
        (PRIORITY_BASE_SCORE[b.priority] ?? 0) -
          (PRIORITY_BASE_SCORE[a.priority] ?? 0) ||
        b.date.localeCompare(a.date),
    )
    .slice(0, perSectionLimit);

  const maxTokens = options.maxTokens;
  if (
    maxTokens !== undefined &&
    (!Number.isInteger(maxTokens) || maxTokens < 128 || maxTokens > 100_000)
  ) {
    throw new Error("maxTokens must be an integer between 128 and 100000");
  }

  let decisions = rawDecisions;
  let findings = rawFindings;
  let recentWork = rawRecentWork;
  let activeReminders = rawActiveReminders;
  let compactChars = maxTokens === undefined ? undefined : 180;
  let result = assembleContextPack({
    storage,
    workspace: workspaceFilter,
    query,
    decisions,
    findings,
    recentWork,
    activeReminders,
    maxTokens,
    compactChars,
  });

  if (maxTokens !== undefined) {
    while (result.estimatedTokens > maxTokens && (compactChars ?? 0) > 40) {
      compactChars = Math.max(40, Math.floor((compactChars ?? 180) * 0.7));
      result = assembleContextPack({
        storage,
        workspace: workspaceFilter,
        query,
        decisions,
        findings,
        recentWork,
        activeReminders,
        maxTokens,
        compactChars,
      });
    }

    while (result.estimatedTokens > maxTokens) {
      if (recentWork.length > 0) recentWork = recentWork.slice(0, -1);
      else if (findings.length > 0) findings = findings.slice(0, -1);
      else if (decisions.length > 0) decisions = decisions.slice(0, -1);
      else if (activeReminders.length > 0) {
        activeReminders = activeReminders.slice(0, -1);
      } else {
        break;
      }
      result = assembleContextPack({
        storage,
        workspace: workspaceFilter,
        query,
        decisions,
        findings,
        recentWork,
        activeReminders,
        maxTokens,
        compactChars,
      });
    }

    if (result.estimatedTokens > maxTokens) {
      result = assembleContextPack({
        storage,
        workspace: workspaceFilter
          ? makeSnippet(workspaceFilter, 80)
          : undefined,
        query: query ? makeSnippet(query, 80) : null,
        decisions: [],
        findings: [],
        recentWork: [],
        activeReminders: [],
        maxTokens,
        compactChars: 40,
      });
    }
  }

  return result;
}

function compactKnowledge(
  entry: KnowledgeEntry,
  chars: number,
): KnowledgeEntry {
  return {
    ...entry,
    title: makeSnippet(entry.title, Math.min(100, chars)),
    workspace: makeSnippet(entry.workspace, Math.min(80, chars)),
    agent: makeSnippet(entry.agent, 40),
    body: makeSnippet(entry.body, chars),
    ...(entry.source ? { source: makeSnippet(entry.source, 80) } : {}),
    ...(entry.summary ? { summary: makeSnippet(entry.summary, chars) } : {}),
    ...(entry.tags ? { tags: entry.tags.slice(0, 5) } : {}),
  };
}

function compactReminder(entry: ReminderEntry, chars: number): ReminderEntry {
  return {
    ...entry,
    title: makeSnippet(entry.title, Math.min(100, chars)),
    context: makeSnippet(entry.context, Math.min(100, chars)),
    action: makeSnippet(entry.action, chars),
  };
}

function assembleContextPack(input: {
  storage: KnowledgeBase;
  workspace?: string;
  query: string | null;
  decisions: KnowledgeEntry[];
  findings: KnowledgeEntry[];
  recentWork: KnowledgeEntry[];
  activeReminders: ReminderEntry[];
  maxTokens?: number;
  compactChars?: number;
}): ContextPack {
  const knowledge = [
    ...input.decisions,
    ...input.findings,
    ...input.recentWork,
  ];
  const references: ContextReference[] = [
    ...knowledge.map((entry) => ({
      kind: "knowledge" as const,
      date: entry.date,
      title: entry.title,
      path: input.storage.relativePath(
        input.storage.knowledgeFileFor(entry.date),
      ),
      heading: `### ${entry.date} — ${entry.title}`,
      ...(entry.source ? { origin: entry.source } : {}),
      ...(entry.sourceType ? { sourceType: entry.sourceType } : {}),
    })),
    ...input.activeReminders.map((entry) => ({
      kind: "reminder" as const,
      date: entry.date,
      title: entry.title,
      path: input.storage.relativePath(
        input.storage.reminderFileFor(entry.date),
      ),
      heading: `### ${entry.date} — ${entry.title}`,
    })),
  ];

  const compactChars = input.compactChars;
  const decisions = input.decisions.map((entry) =>
    compactChars ? compactKnowledge(entry, compactChars) : entry,
  );
  const findings = input.findings.map((entry) =>
    compactChars ? compactKnowledge(entry, compactChars) : entry,
  );
  const recentWork = input.recentWork.map((entry) =>
    compactChars ? compactKnowledge(entry, compactChars) : entry,
  );
  const activeReminders = input.activeReminders.map((entry) =>
    compactChars ? compactReminder(entry, compactChars) : entry,
  );

  const lines = [
    `## Scribe Context${input.workspace ? ` (${input.workspace})` : ""}`,
  ];
  const sourceLine = (reference: ContextReference) =>
    `  Source: ${reference.path} — ${reference.heading}${
      reference.origin
        ? `; origin${reference.sourceType ? ` (${reference.sourceType})` : ""}: ${reference.origin}`
        : ""
    }`;

  if (activeReminders.length > 0) {
    lines.push("\n### Pending Reminders");
    for (let index = 0; index < activeReminders.length; index++) {
      const reminder = activeReminders[index];
      lines.push(
        `- **[${reminder.priority.toUpperCase()}] ${reminder.title}** (${reminder.date}): ${makeSnippet(reminder.action || reminder.context, 140)}`,
      );
      lines.push(sourceLine(references[knowledge.length + index]));
    }
  }

  const addKnowledgeSection = (
    title: string,
    entries: KnowledgeEntry[],
    referenceOffset: number,
  ) => {
    if (entries.length === 0) return;
    lines.push(`\n### ${title}`);
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index];
      lines.push(
        `- **${entry.title}** (${entry.date}): ${makeSnippet(entry.body, 140)}`,
      );
      lines.push(sourceLine(references[referenceOffset + index]));
    }
  };

  addKnowledgeSection("Key Decisions", decisions, 0);
  addKnowledgeSection("Findings", findings, decisions.length);
  addKnowledgeSection(
    "Recent Work",
    recentWork,
    decisions.length + findings.length,
  );

  if (
    activeReminders.length === 0 &&
    decisions.length === 0 &&
    findings.length === 0 &&
    recentWork.length === 0
  ) {
    lines.push("\nNo matching knowledge entries or pending reminders.");
  }

  const markdown = `${lines.join("\n")}\n`;
  const pack = {
    workspace: input.workspace ?? null,
    query: input.query,
    decisions,
    findings,
    recentWork,
    activeReminders,
    references,
    markdown,
    ...(input.maxTokens ? { maxTokens: input.maxTokens } : {}),
  };
  const estimateText = JSON.stringify(pack, null, 2);
  const estimatedTokens = Math.ceil(estimateText.length / 3) + 8;

  return {
    ...pack,
    estimatedTokens,
  };
}
