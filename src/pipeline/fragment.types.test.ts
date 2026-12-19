import { z } from 'zod';

import { defineFragment, definePipeline } from './builder.js';
import { defineNode } from './node.js';

/**
 * Compile-time tests of the fragment type contract: tsc checks them (via
 * @ts expect-error), vitest only confirms that valid chains assemble at runtime.
 * */
const alphaNode = defineNode({
  name: 'ALPHA',
  requires: z.object({}),
  provides: z.object({ alpha: z.string() }),
  run: async () => ({ ok: true, provides: { alpha: 'a' } }),
});

const betaNode = defineNode({
  name: 'BETA',
  requires: z.object({ alpha: z.string() }),
  provides: z.object({ beta: z.number() }),
  run: async () => ({ ok: true, provides: { beta: 1 } }),
});

const gammaNode = defineNode({
  name: 'GAMMA',
  requires: z.object({ beta: z.number() }),
  provides: z.object({}),
  run: async () => ({ ok: true, provides: {} }),
});

const checkNode = defineNode({
  name: 'CHECK',
  requires: z.object({ beta: z.number() }),
  provides: z.object({}),
  run: async () => ({ ok: true, provides: {} }),
});

const fixNode = defineNode({
  name: 'FIX',
  requires: z.object({ lastFailure: z.object({}) }),
  provides: z.object({}),
  run: async () => ({ ok: true, provides: {} }),
});

const betaFragment = defineFragment<{ alpha: string }>('beta').then(betaNode).build();

describe('fragment type contracts', () => {
  it('use() with an unsatisfied fragment Req does not compile', () => {
    const build = () =>
      definePipeline('bad')
        // @ts-expect-error — the fragment requires alpha, which only alphaNode provides
        .use(betaFragment);

    expect(build).toBeDefined();
  });

  it('a node after use() sees the fragment Out', () => {
    const pipeline = definePipeline('ok').then(alphaNode).use(betaFragment).then(gammaNode).build();

    expect(pipeline.entries).toHaveLength(3);
  });

  it('a node requiring a key the fragment does not provide does not compile', () => {
    const build = () =>
      definePipeline('bad')
        .then(alphaNode)
        // @ts-expect-error — gamma requires beta; betaFragment after alpha would provide it, without it there is none
        .then(gammaNode);

    expect(build).toBeDefined();
  });

  it('an unmet Req inside the fragment itself does not compile', () => {
    const build = () =>
      defineFragment('bad')
        // @ts-expect-error — beta requires alpha, but the fragment is declared without a Req
        .then(betaNode);

    expect(build).toBeDefined();
  });

  it('gate + repair inside a fragment compiles (RepairProvided guarantees lastFailure)', () => {
    const fragment = defineFragment<{ alpha: string }>('gated')
      .then(betaNode)
      .gate(checkNode)
      .repair(fixNode, { budget: 2 })
      .build();

    const pipeline = definePipeline('ok').then(alphaNode).use(fragment).build();

    expect(pipeline.hash).toHaveLength(40);
  });
});

describe('zod 4: an empty object schema means "no keys"', () => {
  it('a z.object({}) provides does not block the next node from reading earlier keys', () => {
    const pipeline = definePipeline<{ task: string }>('zod4', 'task')
      .then(alphaNode)
      .then(betaNode)
      .then(gammaNode)
      .then(checkNode)
      .build();

    expect(pipeline.entries.map((entry) => entry.node.name)).toEqual(['ALPHA', 'BETA', 'GAMMA', 'CHECK']);
  });

  it('settings keys are read from a zod 4 object schema', async () => {
    const { zodObjectKeys } = await import('./node.js');

    expect(zodObjectKeys(z.object({ waitLimit: z.boolean(), depth: z.number() }))).toEqual([
      'waitLimit',
      'depth',
    ]);
    expect(zodObjectKeys(z.string())).toEqual([]);
  });
});
