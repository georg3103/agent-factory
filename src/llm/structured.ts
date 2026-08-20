import type { output, ZodTypeAny } from 'zod';

/**
 * Structured LLM output — a provider-agnostic contract: a model from any
 * vendor is instructed to end its response with a single fenced ```json
 * block, which is validated against a zod schema.
 * */

/**
 * Extracts the LAST fenced ```json block from the response text.
 * */
export const extractJsonBlock = (text: string): string | undefined => {
  const matches = [...text.matchAll(/```json\s*\n([\s\S]*?)```/g)];

  return matches.length ? matches[matches.length - 1][1].trim() : undefined;
};

export type ParsedStructured<T> = { ok: true; data: T } | { ok: false; error: string };

/**
 * Generic over the SCHEMA, not over its type: `ZodSchema<T>` plugs T into both
 * the input and the output, so for a schema with `.transform()` inference was
 * glued to the input side — and the normalized `null` leaked into the result
 * type. `output<S>` takes exactly what the schema produces after transforms.
 * */
export const parseStructured = <S extends ZodTypeAny>(
  schema: S,
  text: string
): ParsedStructured<output<S>> => {
  const block = extractJsonBlock(text);

  if (!block) {
    return { ok: false, error: 'No fenced ```json block found in the response' };
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(block);
  } catch (error) {
    return { ok: false, error: `JSON.parse failed: ${(error as Error).message}` };
  }

  const validation = schema.safeParse(parsed);

  if (!validation.success) {
    return { ok: false, error: `Schema validation failed: ${validation.error.message}` };
  }

  return { ok: true, data: validation.data };
};
