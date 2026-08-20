/**
 * Public API of llm-agent-factory — a generic framework for LLM agents:
 * - pipeline builder with typed contracts (defineNode/definePipeline);
 * - FSM engine with a declarative transition table (compilePipeline → StateMachine);
 * - durable checkpoint v2 + transition audit log;
 * - adapters for headless CLI LLM providers (claude/codex) behind a Strategy registry;
 * - utilities: run artifacts, processes, retries, usage-limit waiting, lessons base.
 * Domain types (context, seeds, failure schemas) are supplied by the application
 * via Ctx generics on top of RunContextCore.
 * */

// Pipeline builder
export type { NodeDef, NodeOutcome, ResolvedNodeOpts } from './pipeline/node.js';
export { defineNode, zodObjectKeys } from './pipeline/node.js';
export type { StepOpts, StepRunner } from './pipeline/step.js';
export { createStepRunner, directStepRunner, STEPS_DIR } from './pipeline/step.js';
export type {
  ContractError,
  FragmentBuilder,
  FragmentGateBuilder,
  GateBuilder,
  GateCheckArg,
  NodeOpts,
  Pipeline,
  PipelineBuilder,
  PipelineEntry,
  PipelineFragment,
  RepairOpts,
} from './pipeline/builder.js';
export { defineFragment, definePipeline } from './pipeline/builder.js';
export type { CompiledPipeline, CompileOptions } from './pipeline/compile.js';
export { compilePipeline } from './pipeline/compile.js';

// FSM engine
export type {
  AuditEntry,
  Checkpoint,
  Executor,
  OutcomeRecord,
  PipelineEvent,
  PipelineEventType,
  RepairFailureBase,
  RunContextCore,
  RunOptionsCore,
  Transition,
} from './fsm/types.js';
export type { CheckpointDraft, MachineHooks, MachineResult } from './fsm/machine.js';
export { StateMachine, TERMINAL_STATES } from './fsm/machine.js';
export { AUDIT_FILE, createAuditWriter } from './fsm/audit.js';

// Checkpoint and runs index
export type { OutcomeJournal } from './checkpoint/outcomes.js';
export { createOutcomeJournal, OUTCOMES_FILE } from './checkpoint/outcomes.js';
export type { RunsIndexEntryBase } from './checkpoint/store.js';
export {
  CHECKPOINT_FILE,
  loadCheckpoint,
  readRunsIndex,
  RUNS_INDEX_FILE,
  saveCheckpoint,
  updateRunsIndex,
} from './checkpoint/store.js';

// LLM providers
export type {
  LlmEffort,
  LlmInvocation,
  LlmPermissions,
  LlmProvider,
  LlmResult,
  ProviderName,
} from './llm/types.js';
export type { ProviderRegistry } from './llm/registry.js';
export { createProviderRegistry, getProvider } from './llm/registry.js';
export { createClaudeProvider, buildClaudeArgs, invokeClaude } from './llm/claudeProvider.js';
export {
  buildCodexArgs,
  createCodexProvider,
  invokeCodex,
  parseCodexEvents,
} from './llm/codexProvider.js';
export type { ModelSpec } from './llm/modelSpec.js';
export { isValidModelSpec, parseModelSpec, PROVIDER_NAMES } from './llm/modelSpec.js';
export type { LlmInstance, LlmInstanceCall, LlmInstanceConfig } from './llm/instance.js';
export { Claude, Codex } from './llm/instance.js';
export type { InvokeDeps, LlmCall, LlmSessionRef, LlmSettings } from './llm/invokeWithArtifacts.js';
export { invokeWithArtifacts, llmSettingsSchema } from './llm/invokeWithArtifacts.js';
export { renderTemplate } from './llm/promptTemplate.js';
export type { CliRunRequest, CliRunResult, SpawnFn } from './llm/spawnCli.js';
export { PIPE_DRAIN_GRACE_MS, runCli } from './llm/spawnCli.js';
export type { ParsedStructured } from './llm/structured.js';
export { extractJsonBlock, parseStructured } from './llm/structured.js';
export { FakeChild, makeFakeSpawn } from './llm/fakeSpawn.js';

// Utilities
export { makeRunId, writeArtifact, writeJsonArtifact } from './artifacts.js';
export type { ProcOptions, ProcResult } from './lib/proc.js';
export { runCommand, tail } from './lib/proc.js';
export { withRetries } from './lib/retry.js';
export type { FileLockOptions } from './lib/fileLock.js';
export { withFileLock } from './lib/fileLock.js';
export type { LimitProbe, WaitForLimitOptions } from './lib/limitWait.js';
export { waitForLimitReset } from './lib/limitWait.js';
export { loadLessons, renderLessonsSection } from './lib/lessons.js';
export {
  gitBehindUpstream,
  gitBranchExists,
  gitBranchSha,
  gitCheckoutBranch,
  gitCheckoutPaths,
  gitCurrentBranch,
  gitDeleteBranch,
  gitDiffIncludingUntracked,
  gitHeadSha,
  gitRefExists,
  gitShowHead,
  gitStagedPaths,
  gitStatusPorcelain,
  porcelainPath,
} from './lib/git.js';
