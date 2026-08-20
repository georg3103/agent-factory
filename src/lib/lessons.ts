import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Knowledge base of lessons learned from past runs (the root is set by the
 * application — e.g. knowledge/lessons/: committed, curated by hand, candidates
 * arrive in an inbox). It is spliced into the GENERATE/FIX prompts so the agent
 * does not step on rakes that have already cost whole runs.
 * Lessons are split by subject area, one file per area. A flat list did not
 * scale: a shared character cap would start evicting the relevant lines as soon
 * as there were more than one or two areas. Now the prompt receives the common
 * section plus only the areas relevant to the current case.
 * The area file format is a selection directive on the first line:
 * <!-- when: portfolio, feed, news -->
 * A match is any key occurring (case-insensitively) in the run's "topic": the
 * case name, precondition, feature folder. A file without a directive is always included.
 * */

// 16k characters ≈ 4k tokens: a single common.md already outgrew the old 8k cap
// (which would have cut off the domain files entirely); the headroom covers a couple of new areas.
const MAX_CHARS = 16_000;
const ALWAYS_FIRST = 'common.md';
const DIRECTIVE = /^<!--\s*when:\s*(.+?)\s*-->\s*/i;

interface LessonsFile {
  name: string;
  keywords: string[];
  body: string;
}

const parseFile = (name: string, content: string): LessonsFile => {
  const match = DIRECTIVE.exec(content);

  return {
    name,
    keywords: match ? match[1].split(',').map((keyword) => keyword.trim().toLowerCase()) : [],
    body: (match ? content.slice(match[0].length) : content).trim(),
  };
};

const isRelevant = (file: LessonsFile, topic: string): boolean =>
  file.keywords.length === 0 || file.keywords.some((keyword) => topic.includes(keyword));

/**
 * Lessons relevant to the run's topic. An empty topic yields only the
 * always-included sections (general rules), which makes a context-free call safe.
 * Overflow beyond the cap is trimmed at the last whole line — the prompt cannot grow unboundedly.
 * */
export const loadLessons = async (topic: string, root: string): Promise<string> => {
  let names: string[];

  try {
    names = (await readdir(root)).filter((name) => name.endsWith('.md'));
  } catch {
    return '';
  }

  // common.md first — these are rules that apply to every case.
  const ordered = [
    ...names.filter((name) => name === ALWAYS_FIRST),
    ...names.filter((name) => name !== ALWAYS_FIRST).sort(),
  ];

  const haystack = topic.toLowerCase();

  const files = await Promise.all(
    ordered.map(async (name) => parseFile(name, await readFile(join(root, name), 'utf-8')))
  );

  const content = files
    .filter((file) => file.body && isRelevant(file, haystack))
    .map((file) => file.body)
    .join('\n')
    .trim();

  if (content.length <= MAX_CHARS) {
    return content;
  }

  const cut = content.slice(0, MAX_CHARS);

  return cut.slice(0, cut.lastIndexOf('\n')).trimEnd();
};

/**
 * Prompt section: the heading is added only when the knowledge base is non-empty.
 * */
export const renderLessonsSection = (lessons: string): string =>
  lessons
    ? `## Lessons from past runs (earned through real failures — do not repeat them)\n\n${lessons}`
    : '';
