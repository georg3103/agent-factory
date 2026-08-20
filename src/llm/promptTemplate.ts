import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Prompt template from a markdown file: `{{var}}` substitutions. Template
 * names are not typed here — each agent wraps the call with its own union of
 * names over its own prompt catalog (see the agents' prompts.ts).
 * */
export const renderTemplate = async (
  promptsRoot: string,
  name: string,
  vars: Record<string, string>
): Promise<string> => {
  let template = await readFile(join(promptsRoot, `${name}.md`), 'utf-8');

  for (const [key, value] of Object.entries(vars)) {
    // Replacement function: a replacement string interprets special sequences
    // ($`, $&, $1), so a value containing `$` used to splice its own
    // beginning into the prompt.
    template = template.replaceAll(`{{${key}}}`, () => value);
  }

  return template;
};
