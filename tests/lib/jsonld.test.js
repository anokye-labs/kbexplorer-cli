import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const {
  slugify,
  normalizeType,
  buildId,
  buildEdgeId,
  mapRelation,
  normalizeExtraction,
  buildArtifact,
  canonicalStringify,
  validateArtifact,
  toKBNode,
  sourceRefOf,
  KNOWN_RELATIONS,
  DEFAULT_CONTEXT,
  ARTIFACT_SCHEMA_VERSION,
} = await import('../../src/lib/jsonld.ts');

const INTERMEDIATE = {
  entities: [
    { id: 'jane', type: 'Person', name: 'Jane Doe', properties: { jobTitle: 'VP Eng', nested: { x: 1 } } },
    { type: 'team', name: 'Platform Team' },
    { type: 'team', name: 'Platform Team' }, // duplicate → same @id, merged
  ],
  relationships: [
    { from: 'jane', to: 'Platform Team', type: 'manages' }, // synonym → leads
    { from: 'Platform Team', to: 'jane', type: 'reports to' }, // phrase → reports-to
    { from: 'jane', to: 'jane', type: 'leads' }, // self → dropped
    { from: 'ghost', to: 'jane', type: 'leads' }, // dangling → dropped
  ],
};

describe('slugify / normalizeType / buildId', () => {
  it('kebab-cases and ascii-folds', () => {
    assert.strictEqual(slugify('Jürgen Müller!!'), 'jurgen-muller');
    assert.strictEqual(slugify('  Platform  Team  '), 'platform-team');
  });
  it('falls back to "unknown" for empty input', () => {
    assert.strictEqual(slugify(''), 'unknown');
    assert.strictEqual(slugify(null), 'unknown');
  });
  it('normalizeType maps empty to "entity"', () => {
    assert.strictEqual(normalizeType(''), 'entity');
    assert.strictEqual(normalizeType('Person'), 'person');
  });
  it('buildId yields kg://<type>/<slug>', () => {
    assert.strictEqual(buildId('Person', 'Jane Doe'), 'kg://person/jane-doe');
  });
  it('buildEdgeId embeds full endpoint addresses (scheme + body) and joins with the relation', () => {
    // Per @anokye-labs/kbexplorer-core CHANGELOG (v0.4.0, kbexplorer#12 Outcome 1):
    // buildEdgeId no longer strips endpoint schemes before composing the edge id —
    // endpoints are embedded in full so ids stay injective over scheme/authority
    // (stripping previously collapsed e.g. `https://x` and `kg://x` into the same id).
    assert.strictEqual(
      buildEdgeId('kg://person/jane', 'leads', 'kg://team/platform'),
      'kg://edge/kg://person/jane~leads~kg://team/platform',
    );
  });
});

describe('mapRelation', () => {
  it('passes through known relations', () => {
    for (const r of KNOWN_RELATIONS) assert.strictEqual(mapRelation(r).relation, r);
  });
  it('maps synonyms (single + phrase)', () => {
    assert.strictEqual(mapRelation('manages').relation, 'leads');
    assert.strictEqual(mapRelation('reports to').relation, 'reports-to');
    assert.strictEqual(mapRelation('part of').relation, 'structural');
    assert.strictEqual(mapRelation('member-of').relation, 'staffs');
  });
  it('falls back to structural for unknown relations', () => {
    const m = mapRelation('frobnicates');
    assert.strictEqual(m.relation, 'structural');
    assert.strictEqual(m.raw, 'frobnicates');
  });
});

describe('normalizeExtraction', () => {
  const { nodes, edges, graph } = normalizeExtraction(INTERMEDIATE, { sourceRef: 'docs/org.docx' });

  it('dedupes entities by @id', () => {
    assert.strictEqual(nodes.length, 2);
    const ids = nodes.map((n) => n.id).sort();
    assert.deepStrictEqual(ids, ['kg://person/jane', 'kg://team/platform-team']);
  });
  it('promotes only scalar properties to jsonld', () => {
    const jane = nodes.find((n) => n.id === 'kg://person/jane');
    assert.strictEqual(jane.jsonld.jobTitle, 'VP Eng');
    assert.ok(!('nested' in jane.jsonld)); // non-scalar excluded from LD bag
    assert.deepStrictEqual(jane.data.nested, { x: 1 }); // but retained in data
  });
  it('embeds a reversible source.ref', () => {
    const jane = nodes.find((n) => n.id === 'kg://person/jane');
    assert.ok(jane.source.ref.startsWith('docs/org.docx#'));
  });
  it('resolves endpoints, maps taxonomy, drops self + dangling edges', () => {
    assert.strictEqual(edges.length, 2);
    const rels = edges.map((e) => e.relation).sort();
    assert.deepStrictEqual(rels, ['leads', 'reports-to']);
    for (const e of edges) assert.ok(KNOWN_RELATIONS.includes(e.relation));
  });
  it('records the raw relation when remapped', () => {
    const leads = edges.find((e) => e.relation === 'leads');
    assert.strictEqual(leads.relationRaw, 'manages');
  });
  it('builds a combined @graph of nodes + Relationship members', () => {
    const rels = graph.filter((m) => m['@type'] === 'Relationship');
    const ents = graph.filter((m) => m['@type'] !== 'Relationship');
    assert.strictEqual(ents.length, 2);
    assert.strictEqual(rels.length, 2);
    assert.ok(rels.every((r) => r.from?.['@id'] && r.to?.['@id']));
  });
});

describe('buildArtifact + validateArtifact', () => {
  const artifact = buildArtifact({
    source: { path: 'docs/org.docx', format: 'docx', sha256: 'sha256:abc', bytes: 10 },
    intermediate: INTERMEDIATE,
  });

  it('carries schema version, generator, and embedded extraction (no timestamp)', () => {
    assert.strictEqual(artifact.kbx.schemaVersion, ARTIFACT_SCHEMA_VERSION);
    assert.ok(artifact.kbx.generator.includes('derive'));
    assert.deepStrictEqual(artifact.kbx.extraction.entities, INTERMEDIATE.entities);
    const json = JSON.stringify(artifact);
    assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(json)); // no ISO timestamp anywhere
  });
  it('defaults @context to schema.org', () => {
    assert.strictEqual(artifact['@context'], DEFAULT_CONTEXT);
  });
  it('validates clean against the F1 contract', () => {
    const v = validateArtifact(artifact);
    assert.deepStrictEqual(v.errors, []);
    assert.ok(v.ok);
  });
  it('requires source.path', () => {
    assert.throws(() => buildArtifact({ intermediate: INTERMEDIATE }), /source\.path/);
  });

  it('flags a path-derived @type', () => {
    const bad = structuredClone(artifact);
    bad['@graph'].find((m) => m['@type'] === 'person')['@type'] = 'docs/org.docx';
    const v = validateArtifact(bad);
    assert.ok(!v.ok);
    assert.ok(v.errors.some((e) => /path-derived/.test(e)));
  });
  it('flags an off-taxonomy edge relation', () => {
    const bad = structuredClone(artifact);
    bad.kbx.edges[0].relation = 'frobnicates';
    const v = validateArtifact(bad);
    assert.ok(!v.ok);
    assert.ok(v.errors.some((e) => /off-taxonomy/.test(e)));
  });
  it('flags a non-URN @id', () => {
    const bad = structuredClone(artifact);
    bad['@graph'].find((m) => m['@type'] === 'team')['@id'] = 'not-a-urn';
    const v = validateArtifact(bad);
    assert.ok(!v.ok);
  });
});

describe('canonicalStringify (idempotency)', () => {
  it('is byte-identical for structurally identical inputs regardless of key order', () => {
    const a = buildArtifact({ source: { path: 'a.docx', sha256: 'sha256:1', bytes: 1 }, intermediate: INTERMEDIATE });
    const b = buildArtifact({ source: { path: 'a.docx', sha256: 'sha256:1', bytes: 1 }, intermediate: INTERMEDIATE });
    assert.strictEqual(canonicalStringify(a), canonicalStringify(b));
  });
  it('sorts keys and appends a trailing newline', () => {
    const s = canonicalStringify({ b: 1, a: 2 });
    assert.strictEqual(s, '{\n  "a": 2,\n  "b": 1\n}\n');
  });
});

describe('reversibility (toKBNode / sourceRefOf)', () => {
  it('maps a graph member back to a KBNode and recovers the source ref', () => {
    const { graph } = normalizeExtraction(INTERMEDIATE, { sourceRef: 'docs/org.docx' });
    const member = graph.find((m) => m['@type'] === 'person');
    const node = toKBNode(member, 'docs/org.docx');
    assert.strictEqual(node.entityType, 'person');
    assert.strictEqual(node.identity, member['@id']);
    const { path, anchor } = sourceRefOf(node);
    assert.strictEqual(path, 'docs/org.docx');
    assert.ok(anchor.length > 0);
  });
});

describe('normalizeExtraction: entities that share an id (#345)', () => {
  const merge = (entities) => {
    const warnings = [];
    const { nodes } = normalizeExtraction(
      { entities },
      { sourceRef: 'team.md', warn: (message) => warnings.push(message) },
    );
    return { nodes, warnings };
  };

  it('warns once, naming every entity that was merged', () => {
    const { nodes, warnings } = merge(
      ['Ana', 'Ben', 'Cy'].map((name) => ({ id: 'x', type: 'person', name })),
    );
    assert.equal(nodes.length, 1);
    assert.equal(warnings.length, 1);
    for (const part of ['team.md', '"Ana", "Ben", "Cy"', 'kg://person/x']) assert.ok(warnings[0].includes(part), part);
  });

  it('never loses a name with no Latin letters silently', () => {
    const { nodes, warnings } = merge(
      ['山田太郎', '佐藤花子', 'Иван'].map((name) => ({ type: 'person', name })),
    );
    assert.ok(nodes.length === 3 || warnings.length === 1);
  });

  it('preserves Indic marks when they distinguish names', () => {
    const { warnings } = merge([
      { id: 'indic', type: 'person', name: 'राम' },
      { id: 'indic', type: 'person', name: 'रमा' },
    ]);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes('"राम", "रमा"'));
  });

  it('distinguishes symbol-only names', () => {
    const { warnings } = merge([
      { id: 'symbols', type: 'project', name: '🚀' },
      { id: 'symbols', type: 'project', name: '🔥' },
    ]);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes('"🚀", "🔥"'));
  });

  it('preserves combining marks outside Latin letters', () => {
    const { warnings } = merge([
      { id: 'cyrillic', type: 'person', name: 'Йов' },
      { id: 'cyrillic', type: 'person', name: 'Иов' },
    ]);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes('"Йов", "Иов"'));
  });

  it('tracks unnamed entities by their raw identities', () => {
    const { nodes, warnings } = merge([
      { type: 'person', id: '山田' },
      { type: 'person', id: '佐藤' },
    ]);
    if (nodes.length === 1) {
      assert.equal(warnings.length, 1);
      assert.ok(warnings[0].includes('"山田", "佐藤"'));
    } else {
      assert.equal(nodes.length, 2);
      assert.equal(warnings.length, 0);
    }
  });

  it('warns when same-named entities have distinct colliding explicit ids', () => {
    for (const entities of [
      [{ type: 'person', id: '山田', name: 'Alex' }, { type: 'person', id: '佐藤', name: 'Alex' }],
      [{ type: 'person', id: '山田', name: 'Alex' }, { type: 'person', id: '佐藤', name: 'Alex' },
        { type: 'person', id: '田中', name: 'Jordan' }],
    ]) {
      const { nodes, warnings } = merge(entities);
      if (nodes.length < entities.length) {
        assert.equal(warnings.length, 1);
        for (const id of ['山田', '佐藤']) assert.ok(warnings[0].includes(`"${id}"`));
      } else {
        assert.deepEqual(warnings, []);
      }
    }
  });

  it('does not warn for equivalent explicit ids on same-named records', () => {
    const { nodes, warnings } = merge([
      { type: 'person', id: 'Alex-Smith', name: 'Alex Smith' },
      { type: 'person', id: 'alex smith', name: 'Alex Smith' },
      { type: 'person', id: 'Alex-Smith', name: 'Alex Smith' },
    ]);
    assert.equal(nodes.length, 1);
    assert.deepEqual(warnings, []);
  });

  it('warns once for mixed named and unnamed entities with colliding identities', () => {
    const { nodes, warnings } = merge([
      { type: 'person', id: '山田', name: '山田太郎' },
      { type: 'person', id: '佐藤' },
    ]);
    if (nodes.length === 1) {
      assert.equal(warnings.length, 1);
      assert.ok(warnings[0].includes('"山田太郎", "佐藤"'));
    } else {
      assert.equal(nodes.length, 2);
      assert.equal(warnings.length, 0);
    }
  });

  it('stays quiet for a named and unnamed entity with the same explicit id', () => {
    const { warnings } = merge([
      { type: 'person', id: 'shared', name: 'Ana' },
      { type: 'person', id: 'shared' },
    ]);
    assert.deepEqual(warnings, []);
  });

  it('stays quiet when a named identity and an unnamed id are the same', () => {
    for (const entities of [
      [{ type: 'person', name: 'Ada' }, { type: 'person', id: 'Ada' }],
      [{ type: 'person', id: 'Ada' }, { type: 'person', label: 'Ada' }],
    ]) {
      const { nodes, warnings } = merge(entities);
      assert.equal(nodes.length, 1);
      assert.deepEqual(warnings, []);
    }
  });

  it('folds case, accents, and punctuation when comparing unnamed identity keys', () => {
    for (const pair of [
      [{ type: 'person', name: 'Ada' }, { type: 'person', id: 'ada' }],
      [{ type: 'person', id: 'Ada' }, { type: 'person', id: 'ada' }],
      [{ type: 'person', name: 'José Smith' }, { type: 'person', id: 'jose-smith' }],
    ]) {
      for (const entities of [pair, [...pair].reverse()]) {
        const { nodes, warnings } = merge(entities);
        assert.equal(nodes.length, 1);
        assert.deepEqual(warnings, []);
      }
    }
  });

  it('falls back from an empty name to a nonblank label', () => {
    const { warnings } = merge([
      { id: 'label-fallback', type: 'person', name: '', label: 'Ana' },
      { id: 'label-fallback', type: 'person', name: '', label: 'Ben' },
    ]);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes('"Ana", "Ben"'));
  });

  it('stays quiet when the entities are the same', () => {
    const { warnings } = merge([
      { type: 'team', name: 'Platform Team' },
      { type: 'team', name: 'platform-team' },
      { type: 'person', name: 'José' },
      { type: 'person', name: 'Jose' },
      { type: 'person', id: 'jane', name: 'Jane Doe' },
      { type: 'person', id: 'jane' },
      { type: 'project', name: 'Platform Team' },
    ]);
    assert.deepEqual(warnings, []);
  });

  it('carries a label written as a string, and withholds an unreadable one', () => {
    const { nodes } = merge([
      { type: 'a', name: 'x', access: 'confidential' },
      { type: 'a', name: 'y', properties: { access: ['restricted'] } },
    ]);
    assert.deepEqual(nodes.map((n) => n.access.classification), ['confidential', 'unknown']);
  });
});
