import { createHash } from 'node:crypto';

import type { NodeDef } from './node.js';

import type { RepairFailureBase } from '../fsm/types.js';

export interface NodeOpts {
  /**
   * Budget for the node's retry outcomes (default 0 — no retries).
   * The node does not choose its model: the LLM instance (Claude/Codex) is
   * injected into its factory when the pipeline is assembled.
   * */
  retries?: number;
}

export interface RepairOpts extends NodeOpts {
  /**
   * How many times the repair node may fix the gate's failures per run.
   * */
  budget: number;
}

/**
 * Drops index signatures, keeping only the named keys. zod 4 infers
 * `z.object({})` as `Record<string, never>`: as a requirement it would ask
 * for every string key, folded into the context it would turn every field
 * into `never`. An empty object schema means "no keys", so it becomes `{}`.
 * */
export type KnownKeys<T> = {
  [K in keyof T as string extends K ? never : number extends K ? never : symbol extends K ? never : K]: T[K];
};

type Missing<Req, Ctx> = Exclude<keyof KnownKeys<Req>, keyof Ctx>;

/**
 * Connection type error: intersecting with it breaks assignability, and the
 * name of the missing key shows up in the compile error text.
 * */
export type ContractError<K> = { '❌ the node requires keys that are not yet in the context': K };

type Connectable<Node, Req extends object, Ctx> = Node &
  ([Missing<Req, Ctx>] extends [never] ? unknown : ContractError<Missing<Req, Ctx>>);

/**
 * Argument to gate: a node or a [node, opts] pair.
 * */
export type GateCheckArg = NodeDef | readonly [NodeDef, NodeOpts];

type CheckNode<Check> = Check extends readonly [infer Node, NodeOpts] ? Node : Check;
type CheckReq<Check> = CheckNode<Check> extends NodeDef<infer Req, object> ? Req : never;

type ValidatedChecks<Checks extends readonly unknown[], Ctx> = {
  [Index in keyof Checks]: [Missing<CheckReq<Checks[Index]>, Ctx>] extends [never]
    ? Checks[Index]
    : ContractError<Missing<CheckReq<Checks[Index]>, Ctx>>;
};

/**
 * Fields the engine guarantees to the repair node on top of the accumulated
 * context: the repair-event fold puts them in place before the node runs.
 * */
interface RepairProvided {
  lastFailure: RepairFailureBase;
  priorAttemptSummaries: string[];
}

export interface PipelineEntry {
  kind: 'step' | 'gateCheck' | 'repair';
  node: NodeDef;
  opts: {
    retries: number;
    budget?: number;
    /**
     * Node behavior settings from pipeline opts (everything that is not retries/budget).
     * Validated against node.settings at build(); priority resolution
     * (CLI → these opts → config) is done by the engine before the node runs.
     * */
    settings: Record<string, unknown>;
  };
  /**
   * repair: name of the first gate-check node of its gate — the loop's return point.
   * */
  gateStart?: string;
}

export interface Pipeline {
  name: string;
  /**
   * Which seed the pipeline expects — an opaque tag: the application harness
   * checks it against the launch method. NOT part of the structure hash.
   * */
  seed: string;
  entries: PipelineEntry[];
  /**
   * sha1 of the structure (names+kind+order), WITHOUT opts: changing a model or
   * a budget does not break resume, changing the structure does (the checkpoint
   * verifies the hash).
   * */
  hash: string;
}

/**
 * A reusable typed chunk of a chain: requires Req from the context at the
 * splice point, adds Out. The name is used only in error messages and is not
 * part of the pipeline hash (the hash is computed over the nodes).
 * */
export interface PipelineFragment<Req extends object = object, Out extends object = object> {
  readonly name: string;
  readonly entries: readonly PipelineEntry[];
  /**
   * Phantom type-level contract (absent at runtime): Req is contravariant,
   * Out is covariant — both are inferred in use() from the fragment's type.
   * */
  readonly __contract?: (req: Req) => Out;
}

export interface GateBuilder<Ctx extends object> {
  /**
   * The loop as a primitive: repair does not extend Ctx, so the context entering
   * the gate is identical to the context after the fix — the loop is type-safe
   * by construction.
   * */
  repair<Req extends object, Set extends object = object>(
    node: Connectable<NodeDef<Req, object, Set>, Req, Ctx & RepairProvided>,
    opts: RepairOpts & Set
    // The interfaces are mutually recursive (gate → GateBuilder → repair → PipelineBuilder)

  ): PipelineBuilder<Ctx>;
}

/**
 * The builder carries an accumulating Ctx generic ("what has been provided so far"):
 * each .then() returns PipelineBuilder<Ctx & KnownKeys<Prov>>, and the next node's requires
 * is checked by the compiler against the accumulated context.
 * A node's settings keys go directly into opts next to model/retries —
 * the compiler rejects a key absent from the node's settings schema.
 * */
export interface PipelineBuilder<Ctx extends object> {
  then<Req extends object, Prov extends object, Set extends object = object>(
    node: Connectable<NodeDef<Req, Prov, Set>, Req, Ctx>,
    opts?: NodeOpts & Set
  ): PipelineBuilder<Ctx & KnownKeys<Prov>>;
  /**
   * Quality gate: a chain of checks (they do not extend Prov). A failing check
   * (reason: repair) routes to the repair node; its success returns to the
   * start of the gate.
   * */
  gate<const Checks extends readonly GateCheckArg[]>(
    ...checks: ValidatedChecks<Checks, Ctx>
  ): GateBuilder<Ctx>;
  /**
   * Splices the fragment's entries flat (no name prefixing): hash and resume
   * are indistinguishable from assembling the same chain by hand. The fragment's
   * requirements are checked against the accumulated Ctx by the same
   * ContractError mechanism as in then().
   * */
  use<FReq extends object, FOut extends object>(
    fragment: Connectable<PipelineFragment<FReq, FOut>, FReq, Ctx>
  ): PipelineBuilder<Ctx & KnownKeys<FOut>>;
  build(): Pipeline;
}

export interface FragmentGateBuilder<Req extends object, Ctx extends object> {
  repair<R extends object, Set extends object = object>(
    node: Connectable<NodeDef<R, object, Set>, R, Ctx & RepairProvided>,
    opts: RepairOpts & Set
    // The interfaces are mutually recursive (gate → FragmentGateBuilder → repair → FragmentBuilder)

  ): FragmentBuilder<Req, Ctx>;
}

/**
 * Fragment builder: the same accumulating Ctx as PipelineBuilder, plus a fixed
 * Req — what the fragment requires from the context at the splice point.
 * Boundaries by construction: a fragment cannot start with repair (no such
 * method) and cannot end with an open gate (FragmentGateBuilder has no build()).
 * */
export interface FragmentBuilder<Req extends object, Ctx extends object> {
  then<R extends object, Prov extends object, Set extends object = object>(
    node: Connectable<NodeDef<R, Prov, Set>, R, Ctx>,
    opts?: NodeOpts & Set
  ): FragmentBuilder<Req, Ctx & KnownKeys<Prov>>;
  gate<const Checks extends readonly GateCheckArg[]>(
    ...checks: ValidatedChecks<Checks, Ctx>
  ): FragmentGateBuilder<Req, Ctx>;
  use<FReq extends object, FOut extends object>(
    fragment: Connectable<PipelineFragment<FReq, FOut>, FReq, Ctx>
  ): FragmentBuilder<Req, Ctx & KnownKeys<FOut>>;
  build(): PipelineFragment<Req, Ctx>;
}

const structureHash = (entries: PipelineEntry[]): string =>
  createHash('sha1')
    .update(JSON.stringify(entries.map((entry) => ({ name: entry.node.name, kind: entry.kind }))))
    .digest('hex');

const RESERVED_NAMES = new Set(['DONE', 'FAILED', 'NEEDS_HUMAN']);

/**
 * Splits pipeline opts: retries/budget are engine keys, everything else is
 * node behavior settings (validated at build()). The engine knows no model
 * key: the model belongs to the node's LLM instance, and an attempt to set it
 * in opts fails settings validation.
 * */
const splitOpts = (
  opts: NodeOpts | RepairOpts
): { retries: number; budget?: number; settings: Record<string, unknown> } => {
  const { retries, budget, ...settings } = opts as RepairOpts & Record<string, unknown>;

  return { retries: retries ?? 0, budget, settings };
};

/**
 * Shared runtime core of the pipeline and fragment builders: entry accumulation,
 * the open-gate cursor and per-entry validation. label prefixes error messages
 * (`Pipeline "x"` / `Fragment "x"`).
 * */
class ChainImpl {
  protected lastGateStart?: string;

  protected readonly entries: PipelineEntry[] = [];

  constructor(protected readonly label: string) {}

  public then(node: NodeDef, opts: NodeOpts = {}): this {
    const { retries, settings } = splitOpts(opts);

    this.entries.push({ kind: 'step', node, opts: { retries, settings } });

    return this;
  }

  public gate(...checks: Array<NodeDef | readonly [NodeDef, NodeOpts]>): this {
    if (!checks.length) {
      throw new Error(`${this.label}: gate() requires at least one check`);
    }

    for (const check of checks) {
      const [node, opts = {}] = Array.isArray(check) ? check : ([check, {}] as const);
      const { retries, settings } = splitOpts(opts);

      this.entries.push({ kind: 'gateCheck', node, opts: { retries, settings } });
    }

    const first = Array.isArray(checks[0]) ? checks[0][0] : checks[0];

    this.lastGateStart = (first as NodeDef).name;

    return this;
  }

  public repair(node: NodeDef, opts: RepairOpts): this {
    if (!this.lastGateStart) {
      throw new Error(`${this.label}: repair() is only allowed after gate()`);
    }

    this.entries.push({
      kind: 'repair',
      node,
      opts: splitOpts(opts),
      gateStart: this.lastGateStart,
    });
    this.lastGateStart = undefined;

    return this;
  }

  public use(fragment: PipelineFragment): this {
    if (this.lastGateStart) {
      throw new Error(`${this.label}: use() cannot be called between gate() and repair()`);
    }

    for (const entry of fragment.entries) {
      // Clone element by element: a fragment spliced into several pipelines
      // must not share mutable entry objects between them.
      this.entries.push({
        ...entry,
        opts: { ...entry.opts, settings: { ...entry.opts.settings } },
      });
    }

    return this;
  }

  protected validateEntry(entry: PipelineEntry): void {
    if (RESERVED_NAMES.has(entry.node.name)) {
      throw new Error(
        `${this.label}: node name ${entry.node.name} is reserved for a terminal state`
      );
    }

    this.validateSettings(entry);
  }

  /**
   * Runtime half of the settings contract: an unknown key or a wrong type in
   * pipeline opts is a build error rather than a silent no-op (important for
   * editor-built pipelines assembled outside the type system).
   * */
  private validateSettings(entry: PipelineEntry): void {
    const keys = Object.keys(entry.opts.settings);

    if (!keys.length) {
      return;
    }

    if (!entry.node.settings) {
      throw new Error(
        `${this.label}: node ${entry.node.name} does not accept settings: ${keys.join(', ')}`
      );
    }

    const parsed = entry.node.settings.safeParse(entry.opts.settings);

    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ');

      throw new Error(`${this.label}: settings of node ${entry.node.name} do not match the schema: ${issues}`);
    }
  }
}

class BuilderImpl extends ChainImpl {
  constructor(private readonly name: string, private readonly seed: string) {
    super(`Pipeline "${name}"`);
  }

  public build(): Pipeline {
    if (!this.entries.length) {
      throw new Error(`${this.label} is empty`);
    }

    const seen = new Set<string>();

    for (const entry of this.entries) {
      if (seen.has(entry.node.name)) {
        throw new Error(`${this.label}: node ${entry.node.name} appears twice`);
      }

      seen.add(entry.node.name);
      this.validateEntry(entry);
    }

    return {
      name: this.name,
      seed: this.seed,
      entries: [...this.entries],
      hash: structureHash(this.entries),
    };
  }
}

class FragmentBuilderImpl extends ChainImpl {
  constructor(private readonly name: string) {
    super(`Fragment "${name}"`);
  }

  public build(): PipelineFragment {
    if (!this.entries.length) {
      throw new Error(`${this.label} is empty`);
    }

    if (this.lastGateStart) {
      throw new Error(
        `${this.label}: gate() without repair() — a fragment cannot end with an open gate`
      );
    }

    // Duplicates and reserved names are validated right here (not only in the
    // pipeline's build()) — the error surfaces where the fragment is defined.
    const seen = new Set<string>();

    for (const entry of this.entries) {
      if (seen.has(entry.node.name)) {
        throw new Error(`${this.label}: node ${entry.node.name} appears twice`);
      }

      seen.add(entry.node.name);
      this.validateEntry(entry);
    }

    return { name: this.name, entries: [...this.entries] };
  }
}

/**
 * The accumulator starts with the Seed — the application harness puts it into
 * the context before the pipeline runs; seedKind is an opaque tag for checking
 * the launch method. An application usually wraps this in its own define with
 * a map of seeds.
 * */
export const definePipeline = <Seed extends object = object>(
  name: string,
  seedKind = 'default'
): PipelineBuilder<Seed> => new BuilderImpl(name, seedKind) as unknown as PipelineBuilder<Seed>;

/**
 * The fragment accumulator starts with Req — what the fragment requires from
 * the context at the splice point (checked in use() against the parent's Ctx).
 * */
export const defineFragment = <Req extends object = object>(
  name: string
): FragmentBuilder<Req, Req> =>
  new FragmentBuilderImpl(name) as unknown as FragmentBuilder<Req, Req>;
