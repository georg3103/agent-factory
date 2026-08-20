import { z } from 'zod';

import { defineFragment, definePipeline } from './builder.js';
import { defineNode } from './node.js';

const node = (name: string) =>
  defineNode({
    name,
    requires: z.object({}),
    provides: z.object({}),
    run: async () => ({ ok: true, provides: {} }),
  });

describe('defineFragment / use()', () => {
  it('splices entries flat: names, kind and opts are identical to manual assembly', () => {
    const fragment = defineFragment('frag').then(node('B'), { retries: 1 }).then(node('C')).build();

    const viaFragment = definePipeline('demo')
      .then(node('A'))
      .use(fragment)
      .then(node('D'))
      .build();
    const manual = definePipeline('demo')
      .then(node('A'))
      .then(node('B'), { retries: 1 })
      .then(node('C'))
      .then(node('D'))
      .build();

    expect(viaFragment.entries.map((entry) => [entry.node.name, entry.kind])).toEqual(
      manual.entries.map((entry) => [entry.node.name, entry.kind])
    );
    expect(viaFragment.entries[1].opts).toEqual({ retries: 1, settings: {} });
  });

  it('pipeline hash via a fragment equals the hash of manual assembly (resume does not break)', () => {
    const fragment = defineFragment('frag').then(node('B')).then(node('C')).build();

    const viaFragment = definePipeline('demo').then(node('A')).use(fragment).build();
    const manual = definePipeline('demo').then(node('A')).then(node('B')).then(node('C')).build();

    expect(viaFragment.hash).toBe(manual.hash);
  });

  it('gate + repair inside a fragment: gateStart points to the first gate check', () => {
    const fragment = defineFragment('frag')
      .then(node('B'))
      .gate(node('C'), [node('D'), { retries: 2 }])
      .repair(node('E'), { budget: 3 })
      .build();

    const pipeline = definePipeline('demo').then(node('A')).use(fragment).build();

    expect(pipeline.entries.map((entry) => [entry.node.name, entry.kind])).toEqual([
      ['A', 'step'],
      ['B', 'step'],
      ['C', 'gateCheck'],
      ['D', 'gateCheck'],
      ['E', 'repair'],
    ]);
    expect(pipeline.entries.find((entry) => entry.kind === 'repair')?.gateStart).toBe('C');
  });

  it('fragment node name colliding with a pipeline node — pipeline build error', () => {
    const fragment = defineFragment('frag').then(node('A')).build();

    expect(() => definePipeline('demo').then(node('A')).use(fragment).build()).toThrow(
      'appears twice'
    );
  });

  it('the same fragment twice in one pipeline — pipeline build error', () => {
    const fragment = defineFragment('frag').then(node('A')).build();

    expect(() => definePipeline('demo').use(fragment).use(fragment).build()).toThrow(
      'appears twice'
    );
  });

  it('the same fragment in two pipelines: both build, entries are independent', () => {
    const fragment = defineFragment('frag').then(node('A')).build();

    const first = definePipeline('first').use(fragment).build();
    const second = definePipeline('second').use(fragment).build();

    expect(first.hash).toBe(second.hash);

    first.entries[0].opts.settings.mutated = true;

    expect(second.entries[0].opts.settings).toEqual({});
    expect(fragment.entries[0].opts.settings).toEqual({});
  });

  it('a fragment inside a fragment unrolls flat with the same hash', () => {
    const inner = defineFragment('inner').then(node('B')).build();
    const outer = defineFragment('outer').then(node('A')).use(inner).then(node('C')).build();

    const viaFragment = definePipeline('demo').use(outer).build();
    const manual = definePipeline('demo').then(node('A')).then(node('B')).then(node('C')).build();

    expect(viaFragment.hash).toBe(manual.hash);
  });

  it('an empty fragment — fragment build error', () => {
    expect(() => defineFragment('frag').build()).toThrow('is empty');
  });

  it('a duplicate name inside a fragment — fragment build error', () => {
    expect(() => defineFragment('frag').then(node('A')).then(node('A')).build()).toThrow(
      'appears twice'
    );
  });

  it('a reserved name inside a fragment — fragment build error', () => {
    expect(() => defineFragment('frag').then(node('DONE')).build()).toThrow('is reserved');
  });

  it('a setting on a node without a settings schema — fragment build error', () => {
    const loose = defineFragment('frag') as unknown as {
      then: (n: unknown, o?: unknown) => { build: () => unknown };
    };

    expect(() => loose.then(node('A'), { commit: false }).build()).toThrow(
      'does not accept settings: commit'
    );
  });

  it('an open gate without repair — fragment build error', () => {
    const open = defineFragment('frag').then(node('A')).gate(node('B')) as unknown as {
      build: () => unknown;
    };

    expect(() => open.build()).toThrow('cannot end with an open gate');
  });

  it('use() between gate() and repair() — error', () => {
    const fragment = defineFragment('frag').then(node('C')).build();
    const gated = definePipeline('demo').then(node('A')).gate(node('B')) as unknown as {
      use: (f: unknown) => unknown;
    };

    expect(() => gated.use(fragment)).toThrow('cannot be called between gate() and repair()');
  });
});
