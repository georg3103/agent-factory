# llm-agent-factory

A typed framework for building **durable LLM agents**: a pipeline builder with compile-time contracts, an FSM engine, durable checkpoints, and adapters for headless CLI LLM providers (Claude Code, Codex CLI). There is no domain logic here — your application supplies it.

The architecture is **"state machine, not prompt chain"**: you assemble a pipeline from typed nodes (`definePipeline()`), it compiles into a finite state machine that owns all control flow. The LLM only reasons inside LLM nodes and never chooses transitions.

```bash
npm install llm-agent-factory zod
```

Requires Node.js >= 22. Pure ESM.

## What's inside

- `src/pipeline/` — the builder: `node.ts` (NodeDef/NodeOutcome/defineNode), `builder.ts` (definePipeline + typed connection contracts), `compile.ts` (pipeline → executors + declarative transition table).
- `src/fsm/` — the state machine engine: a checkpoint before every node, a context clone for each executor, an outcome journal (`outcomes.jsonl` — an ok outcome is recorded before it is folded into the context, so resume replays it without re-executing the node), a transition audit log (`transitions.jsonl`), and bounded retries for failed durable writes.
- `src/pipeline/step.ts` — durable steps inside a node's run() (`opts.step.do(name, fn)`): a step's result is written to an artifact, and restarting the same attempt after a crash returns the record instead of re-executing (use `directStepRunner` in node unit tests).
- `src/checkpoint/` — atomic write/read of checkpoint v2 (tmp+rename), the outcome journal (`outcomes.ts`), and the `index.json` runs registry.
- `src/llm/` — the LLM layer built on Strategy/Adapter/Registry: `types.ts` (the LlmProvider contract), `claudeProvider.ts`/`codexProvider.ts` (adapters for `claude -p` and `codex exec`, all CLI flags in one place), `registry.ts`, `modelSpec.ts` (`provider:model`), `instance.ts` (the `Claude`/`Codex` classes — configured LLM instances `new Claude({ model, effort, permissions, cwd })` injected into node factories; the provider-neutral `LlmPermissions` is translated by each adapter: claude — allowedTools/disallowedTools, codex — sandbox/writable_roots; `effort` is translated by both: claude — `--effort`, codex — model_reasoning_effort), `structured.ts` (last ```json block → zod), `invokeWithArtifacts.ts` (an instance call with prompt/response artifacts, per-provider session affinity, and a wait-for-limit loop with probing and silent-stall protection; `deps.llm` is required — the core has no fallback instance), `promptTemplate.ts` (`renderTemplate(promptsRoot, name, vars)` with `{{var}}` substitution; typed template names are the application wrapper's job), `fakeSpawn.ts` (a test double, exported publicly).
- `src/lib/` — utilities: processes with timeouts (`proc.ts`), retries (`retry.ts`), waiting out a subscription usage limit (`limitWait.ts`), a lessons-base loader with `<!-- when: … -->` directives (`lessons.ts`), git helpers (`git.ts`).
- `src/artifacts.ts` — `makeRunId`, `writeArtifact`, `writeJsonArtifact`.

The only entry point is the `src/index.ts` barrel; the package builds to `dist/` (module nodenext) and depends on no repository layout or loader.

## Node and pipeline contract

Every node carries a **dual contract**: a type-level one (Requires/Provides — checked by the compiler when the pipeline is assembled) and zod schemas (validated at runtime — they reject corrupted resumes and a node lying about its own output). A wrong node order does not compile — the missing key's name appears in the error text (`ContractError<"plan">`).

Outcome semantics (turned by `compilePipeline` into guard edges of the engine):

- `ok` → next node; provides are validated with zod and folded into the context;
- `retry` → the same node within its `retries` budget (detail is passed into the next attempt's prompt), then NEEDS_HUMAN;
- `repair` → the nearest repair node down the pipeline within its `budget`; after a fix the loop returns to the **start** of the gate; exhaustion → NEEDS_HUMAN;
- `stop` → DONE, `needsHuman` → NEEDS_HUMAN, `fatal` → FAILED.

A repair node does not extend the context (`Prov = {}`), so the loop is type-safe by construction; the engine guarantees it `lastFailure` and `priorAttemptSummaries`.

Besides engine keys (`retries`, `budget`), node opts carry the node's **behavior settings** as declared by its `settings` schema; priority resolution (CLI overrides → node opts → config defaults) is done by the engine before the node runs (`settingOverrides`/`settingDefaults` in run options). A node never picks its model: an LLM instance (`Claude`/`Codex` from `llm/instance.ts`) is injected into its factory at pipeline assembly; `NodeDef.llmLabel` (the instance label, e.g. `claude:sonnet`) is folded into the context's `usedModels` for the summary.

## Application extension points

The core knows nothing about your domain — the application supplies:

1. **Run context**: `interface RunContext extends RunContextCore { … }` — the engine, compile, and checkpoint are parameterized by `Ctx extends RunContextCore`. Declare nodes through a wrapper that pins your Ctx:

   ```ts
   const defineMyNode = <Req extends object, Prov extends object, Set extends object = object>(
     def: NodeDef<Req, Prov, Set, MyContext>
   ) => defineNode(def);
   ```

2. **Pipeline seeds**: `definePipeline<Seed extends object>(name, seedKind)` — the starting context and the opaque seed tag come from the application shell (usually via your own `defineMyPipeline` with a seed map).
3. **Terminal executors**: `compilePipeline(pipeline, { terminalExecutors })` — summaries, run indexes; without them noop stubs are installed.
4. **Failure schema**: the engine only needs `RepairFailureBase { priorAttemptSummaries }` — the full domain schema (failure classes, steps) is the application's and stays structurally compatible.
5. **Provider registry**: `createProviderRegistry({ cwd })` — the cwd for limit probes comes from the application.
6. **Paths**: the core has no repository root and no runs directory — `runsDir`, the lessons root, and other paths arrive as parameters.
7. **Runs index**: `updateRunsIndex<E extends RunsIndexEntryBase>` — the application extends the entry with its own fields.

## Minimal usage skeleton

```ts
import {
  compilePipeline,
  createAuditWriter,
  definePipeline,
  makeRunId,
  saveCheckpoint,
  StateMachine,
} from 'llm-agent-factory';

const pipeline = definePipeline<{ taskId: number }>('my-pipeline', 'task')
  .then(fetchNode)
  .gate(verifyNode)
  .repair(fixNode, { budget: 3 })
  .build();

const compiled = compilePipeline<MyContext>(pipeline, { terminalExecutors });

// The run context must carry the engine's bookkeeping fields (RunContextCore)
// in addition to your domain fields — applications usually build it in a small
// createBaseContext() helper:
const ctx: MyContext = {
  runId: makeRunId(taskId),
  runsDir: `./runs/${runId}`,
  seq: 0,
  options: { verbose: false, settingOverrides: {}, settingDefaults: {} },
  nodeRetries: {},
  retryHints: {},
  repairAttempts: 0,
  priorAttemptSummaries: [],
  usedModels: {},
  taskId,
};

const machine = new StateMachine<MyContext>(compiled.executors, compiled.transitions, {
  saveCheckpoint: (draft) =>
    saveCheckpoint(ctx.runsDir, { ...draft, pipeline: { name: pipeline.name, hash: pipeline.hash } }),
  appendAudit: createAuditWriter(ctx.runsDir),
});

const { finalState } = await machine.run(compiled.startState, ctx);
```

Durability follows the discipline of **"at-least-once execution, exactly-once recording"**:

- the checkpoint (v2, with the pipeline's name and structure hash) is written before every node — an interrupted node restarts from where the run stopped on resume; resuming with a modified pipeline is rejected by hash (structure = names+kind+order; changing a model, settings, or budget does not break resume);
- a node's ok outcome is written to the outcome journal (`outcomes.jsonl`, `appendOutcome`/`findOutcome` hooks) before being folded into the context — on resume a completed node is replayed from the record and the LLM call is not paid for again; non-ok outcomes are deliberately not journaled (a fatal after a usage limit must call the model again);
- inside a node, expensive work is split into durable steps `opts.step.do(name, fn, { record? })` — a crash between steps does not repeat completed ones (and the `record` predicate prevents persisting a rate-limited result).

## Dependencies and build

`zod` is a peerDependency (node contracts are the application's zod schemas — the instance must be shared). There are no other runtime dependencies; `typescript`/`vitest` are dev.

```bash
npm run build   # tsc → dist/
npm test        # vitest: engine, builder, checkpoint, providers (fakeSpawn)
```

## License

MIT
