import { z } from 'zod';

import type { StepRunner } from './step.js';

import type { RepairFailureBase, RunContextCore } from '../fsm/types.js';

/**
 * Node outcome. The happy path (`ok`) carries Prov — the only thing that flows
 * through the pipeline's type-level contracts. Errors are routed by compile's edges:
 * - retry      — re-run the same node within the opts.retries budget; detail is
 *                passed into the next run as opts.retryHint;
 * - repair     — a classified failure → the gate's repair node (budget); after
 *                the fix the loop returns to the start of the gate;
 * - stop       — clean pipeline completion (DONE without an error);
 * - needsHuman — escalation to a human with a reason;
 * - fatal      — a crash, the run goes to FAILED.
 * */
export type NodeOutcome<Prov extends object> =
  | { ok: true; provides: Prov; note?: string }
  | { ok: false; reason: 'retry'; detail: string }
  | { ok: false; reason: 'repair'; failure: RepairFailureBase }
  | { ok: false; reason: 'stop'; detail: string }
  | { ok: false; reason: 'needsHuman'; detail: string }
  | { ok: false; reason: 'fatal'; detail: string };

/**
 * Resolved by the engine before the node runs — nodes never reach into config,
 * CLI flags or counters themselves.
 * */
export interface ResolvedNodeOpts<Set extends object = object> {
  /**
   * 1-based attempt number for this node (grows on retry; for a repair node — per repair attempt).
   * */
  attempt: number;
  /**
   * detail from this node's previous retry — spliced into the prompt.
   * */
  retryHint?: string;
  /**
   * Repair-loop budget (repair nodes only).
   * */
  repairBudget?: number;
  /**
   * Node behavior settings, resolved by priority:
   * CLI flag → node opts in the pipeline → config defaults. A key set nowhere
   * stays undefined — the node applies its own built-in default
   * (it lives with the setting's consumer).
   * */
  settings: Set;
  /**
   * Durable steps of this attempt (see StepRunner): the engine provides a
   * file-backed runner scoped to state+attempt. Absent outside the engine
   * (node unit tests) — the node uses `opts.step ?? directStepRunner`.
   * */
  step?: StepRunner;
}

/**
 * A node's contract is twofold: type-level (Req/Prov/Set are checked by the
 * compiler when the pipeline is assembled) and zod (requires validates the
 * context at runtime — rejects a corrupted resume; provides validates the
 * node's output before it is folded into the context; settings validates the
 * node's opts at build()).
 * Ctx — the application's run context: the node sees it in full, with the Req
 * fields guaranteed to be present (the intersection removes optional).
 * */
export interface NodeDef<
  Req extends object = object,
  Prov extends object = object,
  Set extends object = object,
  Ctx extends RunContextCore = RunContextCore
> {
  name: string;
  requires: z.ZodType<Req>;
  provides: z.ZodType<Prov>;
  /**
   * Schema of the node's behavior settings (a strict partial object: an unknown
   * key in pipeline opts is a build error). A node without a schema accepts no settings.
   * */
  settings?: z.ZodType<Set>;
  /**
   * Label of the node's LLM instance ('claude:sonnet') — the node factory takes
   * it from the injected instance; the ok-transition fold writes it to usedModels (summary).
   * Absent on deterministic nodes.
   * */
  llmLabel?: string;
  run(ctx: Ctx & Req, opts: ResolvedNodeOpts<Set>): Promise<NodeOutcome<Prov>>;
}

/**
 * Node declaration helper: a single declaration yields both the compile-time
 * contract (Req/Prov/Set inferred from the zod schemas) and runtime validation.
 * An application usually wraps it in its own define with a fixed Ctx.
 * */
export const defineNode = <
  Req extends object,
  Prov extends object,
  Set extends object = object,
  Ctx extends RunContextCore = RunContextCore
>(
  def: NodeDef<Req, Prov, Set, Ctx>
): NodeDef<Req, Prov, Set, Ctx> => def;

/**
 * Keys of a contract's object zod schema (requires/provides/settings).
 * Non-object schemas yield no keys — the contract is considered empty.
 * */
export const zodObjectKeys = (schema?: z.ZodType): string[] =>
  schema instanceof z.ZodObject ? Object.keys(schema.shape as Record<string, unknown>) : [];
