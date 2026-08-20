import type { Pipeline, PipelineEntry } from './builder.js';
import type { NodeDef, NodeOutcome } from './node.js';
import { zodObjectKeys } from './node.js';
import { createStepRunner } from './step.js';

import type {
  Executor,
  PipelineEvent,
  RepairFailureBase,
  RunContextCore,
  RunOptionsCore,
  Transition,
} from '../fsm/types.js';

export interface CompiledPipeline<Ctx extends RunContextCore = RunContextCore> {
  pipeline: Pipeline;
  startState: string;
  executors: Partial<Record<string, Executor<Ctx>>>;
  transitions: Transition<Ctx>[];
  nodeNames: string[];
}

export interface CompileOptions<Ctx extends RunContextCore = RunContextCore> {
  /**
   * Executors for the terminal states (DONE/FAILED/NEEDS_HUMAN) — the
   * application's extension point: summaries, run indexes. Without them noop
   * stubs are installed (the engine requires an executor for every terminal state).
   * */
  terminalExecutors?: Executor<Ctx>[];
}

const TERMINAL_STATES = ['DONE', 'FAILED', 'NEEDS_HUMAN'];

const noopTerminalExecutors = <Ctx extends RunContextCore>(): Executor<Ctx>[] =>
  TERMINAL_STATES.map((state) => ({
    state,
    execute: () => Promise.resolve({ type: 'ok' as const }),
  }));

const zodIssues = (error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string =>
  error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ');

/**
 * Resolves the node's settings against its settings schema: CLI flag (actually
 * passed) → node opts in the pipeline → config defaults. A key set nowhere
 * stays undefined — the node applies its own built-in default.
 * */
const resolveNodeSettings = (
  node: NodeDef,
  entrySettings: Record<string, unknown>,
  options: RunOptionsCore
): Record<string, unknown> => {
  const overrides = options.settingOverrides;
  const defaults = options.settingDefaults;

  return Object.fromEntries(
    zodObjectKeys(node.settings).map((key) => [
      key,
      overrides[key] ?? entrySettings[key] ?? defaults[key],
    ])
  );
};

/**
 * Wraps a node into an engine executor: the runtime half of the contract.
 * requires validates the context BEFORE the run (rejects a corrupted resume),
 * provides validates the node's output BEFORE it is folded into the context.
 * */
const toExecutor = <Ctx extends RunContextCore>(entry: PipelineEntry): Executor<Ctx> => {
  const { node, opts } = entry;

  return {
    state: node.name,
    async execute(ctx) {
      const contract = node.requires.safeParse(ctx);

      if (!contract.success) {
        return {
          type: 'fatal',
          error: `Node ${node.name} contract violated (requires): ${zodIssues(contract.error)}`,
        };
      }

      const attempt =
        entry.kind === 'repair' ? ctx.repairAttempts : (ctx.nodeRetries[node.name] ?? 0) + 1;

      const outcome = (await node.run(ctx as never, {
        attempt,
        retryHint: ctx.retryHints[node.name],
        repairBudget: opts.budget,
        settings: resolveNodeSettings(node, opts.settings, ctx.options),
        // Durable-step scope: attempt AND retries — a repair node's attempt
        // (repairAttempts) does not grow on retry, the retry counter tells them apart.
        step: createStepRunner(
          ctx.runsDir,
          `${node.name}-a${attempt}-r${ctx.nodeRetries[node.name] ?? 0}`
        ),
      })) as NodeOutcome<object>;

      if (!outcome.ok) {
        switch (outcome.reason) {
          case 'retry':
            return { type: 'retry', detail: outcome.detail };
          case 'repair':
            return { type: 'repair', failure: outcome.failure };
          case 'stop':
            return { type: 'stop', detail: outcome.detail };
          case 'needsHuman':
            return { type: 'needsHuman', detail: outcome.detail };
          case 'fatal':
            return { type: 'fatal', error: outcome.detail };
        }
      }

      const provided = node.provides.safeParse(outcome.provides);

      if (!provided.success) {
        return {
          type: 'fatal',
          error: `Node ${node.name} contract violated (provides): ${zodIssues(provided.error)}`,
        };
      }

      return {
        type: 'ok',
        provides: outcome.provides as Record<string, unknown>,
        note: outcome.note,
      };
    },
  };
};

const foldFailure = (ctx: RunContextCore, event: PipelineEvent): void => {
  const failure = (event as { failure?: RepairFailureBase }).failure;

  if (failure) {
    ctx.lastFailure = { ...failure, priorAttemptSummaries: [...ctx.priorAttemptSummaries] };
  }
};

/**
 * Folds provides into the context. For a repair node, attemptSummary is not a
 * context field but an entry in the attempt journal (a guard against going in
 * circles). Also records the model the node actually used (for the summary).
 * */
const foldProvides =
  (entry: PipelineEntry) =>
  (ctx: RunContextCore, event: PipelineEvent): void => {
    // llmLabel exists only on LLM nodes (the factory takes it from the injected
    // instance) — deterministic nodes never end up in the mix.
    if (entry.node.llmLabel) {
      ctx.usedModels = {
        ...ctx.usedModels,
        [entry.node.name]: entry.node.llmLabel,
      };
    }

    const provides = (event as { provides?: Record<string, unknown> }).provides ?? {};

    if (entry.kind === 'repair') {
      const { attemptSummary, ...rest } = provides;

      Object.assign(ctx, rest);

      if (typeof attemptSummary === 'string') {
        ctx.priorAttemptSummaries.push(attemptSummary);
      }

      return;
    }

    Object.assign(ctx, provides);
  };

/**
 * Unrolls the pipeline into executors + a declarative transition table for the
 * StateMachine. All loop and budget semantics live here, in the guard edges;
 * nodes know nothing about the pipeline structure.
 * */
export const compilePipeline = <Ctx extends RunContextCore = RunContextCore>(
  pipeline: Pipeline,
  options: CompileOptions<Ctx> = {}
): CompiledPipeline<Ctx> => {
  const { entries } = pipeline;
  const transitions: Transition<Ctx>[] = [];

  // The main chain: every node except repair (those live in their gate's loop).
  const chain = entries.filter((entry) => entry.kind !== 'repair');

  /**
   * First repair node after the given position: both gate checks and regular
   * nodes may emit repair — it is fixed by the nearest repair node further
   * down the pipeline.
   * */
  const repairAfter = (index: number): PipelineEntry | undefined =>
    entries.slice(index + 1).find((candidate) => candidate.kind === 'repair');

  entries.forEach((entry, index) => {
    const name = entry.node.name;

    // ok: repair returns to the start of its gate, everything else moves on down the chain.
    const okTarget =
      entry.kind === 'repair'
        ? entry.gateStart ?? 'NEEDS_HUMAN'
        : chain[chain.indexOf(entry) + 1]?.node.name ?? 'DONE';

    transitions.push({ from: name, event: 'ok', to: okTarget, onTransition: foldProvides(entry) });

    // retry: the same node within the opts.retries budget, then escalation.
    transitions.push({
      from: name,
      event: 'retry',
      guard: (ctx) => (ctx.nodeRetries[name] ?? 0) < entry.opts.retries,
      to: name,
      onTransition: (ctx, event) => {
        ctx.nodeRetries[name] = (ctx.nodeRetries[name] ?? 0) + 1;
        ctx.retryHints[name] = (event as { detail: string }).detail;
      },
    });
    transitions.push({
      from: name,
      event: 'retry',
      to: 'NEEDS_HUMAN',
      onTransition: (ctx, event) => {
        ctx.error = `${name}: retry budget exhausted (${entry.opts.retries}): ${
          (event as { detail: string }).detail
        }`;
      },
    });

    // repair: to the nearest repair node within the budget, then escalation.
    const repairEntry = repairAfter(index);

    if (repairEntry) {
      transitions.push({
        from: name,
        event: 'repair',
        guard: (ctx) => ctx.repairAttempts < (repairEntry.opts.budget ?? 0),
        to: repairEntry.node.name,
        onTransition: (ctx, event) => {
          ctx.repairAttempts += 1;
          foldFailure(ctx, event);
        },
      });
    }

    transitions.push({
      from: name,
      event: 'repair',
      to: 'NEEDS_HUMAN',
      onTransition: (ctx, event) => {
        foldFailure(ctx, event);
        ctx.error = repairEntry
          ? `Repair attempts exhausted (${ctx.repairAttempts}/${repairEntry.opts.budget ?? 0})`
          : `${name}: failure with no repair node further down the pipeline`;
      },
    });

    transitions.push({ from: name, event: 'stop', to: 'DONE' });
    transitions.push({
      from: name,
      event: 'needsHuman',
      to: 'NEEDS_HUMAN',
      onTransition: (ctx, event) => {
        ctx.error = (event as { detail: string }).detail;
      },
    });
    transitions.push({
      from: name,
      event: 'fatal',
      to: 'FAILED',
      onTransition: (ctx, event) => {
        ctx.error = (event as { error: string }).error;
      },
    });
  });

  const executors = Object.fromEntries([
    ...entries.map((entry) => [entry.node.name, toExecutor<Ctx>(entry)]),
    ...(options.terminalExecutors ?? noopTerminalExecutors<Ctx>()).map((executor) => [
      executor.state,
      executor,
    ]),
  ]) as Partial<Record<string, Executor<Ctx>>>;

  return {
    pipeline,
    startState: entries[0].node.name,
    executors,
    transitions,
    nodeNames: entries.map((entry) => entry.node.name),
  };
};
