import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isExcludedByDefault,
  normalizeAccessLabel,
  mergeAccessLabels,
  inheritAccess,
  isMoreRestrictiveOrEqual,
  CLASSIFICATION_RANK,
  VISIBILITY_RANK,
} from '../../src/lib/access-label.ts';

describe('normalizeAccessLabel', () => {
  it('fails closed on cyclic access labels without rejecting shared acyclic values', () => {
    const cycle = {};
    cycle.self = cycle;
    const list = [];
    list.push(list);
    for (const raw of [cycle, { classification: cycle }, { labels: list },
      { classification: 'public', sourcePolicyRef: { href: 'policy', nested: cycle } }]) {
      const label = normalizeAccessLabel(raw);
      assert.equal(label.classification, 'unknown');
      assert.equal(isExcludedByDefault(label), true);
      assert.equal(mergeAccessLabels([raw]).classification, 'unknown');
    }
    const shared = { note: 'x' };
    assert.deepEqual(normalizeAccessLabel({ classification: 'public', extra: [shared, shared] }), {
      classification: 'public',
    });
    const raw = { classification: 'public', visibility: 'PRIVATE', labels: ['pii'], sourcePolicyRef: cycle };
    const normalized = normalizeAccessLabel(raw);
    assert.deepEqual(normalized, { classification: 'unknown', visibility: 'private', labels: ['pii'] });
    assert.equal(isExcludedByDefault(normalized, { excludedClassifications: [] }), true);
    assert.deepEqual(mergeAccessLabels([raw]), normalized);

    let sharedBlank = {};
    for (let i = 0; i < 30; i++) sharedBlank = { left: sharedBlank, right: sharedBlank };
    assert.equal(normalizeAccessLabel(sharedBlank), undefined);
  });

  it('returns undefined when nothing was written', () => {
    for (const v of [undefined, null, '', ' ', [], {}, { labels: [] }, { classification: '  ' }]) {
      assert.equal(normalizeAccessLabel(v), undefined);
    }
  });

  it('reads a bare string as a classification', () => {
    assert.deepEqual(normalizeAccessLabel('confidential'), { classification: 'confidential' });
  });

  it('treats non-plain objects as unreadable rather than blank', () => {
    for (const value of [new Date('2026-12-01'), new Map(), new (class Label {})()]) {
      for (const raw of [value, { classification: value }, { classification: value, visibility: 'public' }]) {
        const label = normalizeAccessLabel(raw);
        assert.equal(label.classification, 'unknown');
        assert.equal(isExcludedByDefault(label), true);
      }
      assert.equal(normalizeAccessLabel({ classification: 'public', sourcePolicyRef: value }).classification, 'unknown');
    }
    assert.equal(normalizeAccessLabel(Object.create(null)), undefined);
    assert.equal(normalizeAccessLabel({ classification: { nested: [] } }), undefined);
  });

  it('fails closed on a label it cannot read (kbexplorer-core#101)', () => {
    for (const v of [42, true, ['restricted'], { classification: ['restricted'] }, { clasification: 'restricted' }]) {
      const label = normalizeAccessLabel(v);
      assert.deepEqual(label, { classification: 'unknown' }, JSON.stringify(v));
      assert.equal(isExcludedByDefault(label), true);
    }
  });

  it('fails closed on unknown nonblank keys without losing readable fields', () => {
    const label = normalizeAccessLabel({ clasification: 'restricted', labels: ['pii'] });
    assert.deepEqual(label, { classification: 'unknown', labels: ['pii'] });
    assert.equal(isExcludedByDefault(label), true);
  });

  it('trims, dedupes + sorts labels, and keeps only present fields', () => {
    assert.deepEqual(
      normalizeAccessLabel({
        classification: ' confidential ',
        visibility: 'internal',
        labels: ['pii', 'legal-hold', 'pii', '  '],
        extra: 'dropped',
      }),
      { classification: 'confidential', visibility: 'internal', labels: ['legal-hold', 'pii'] }
    );
  });

  it('withholds partially readable labels with malformed nonblank policy fields', () => {
    for (const raw of [
      { classification: ['restricted'], visibility: 'public' },
      { classification: 42, labels: ['pii'] },
      { classification: 'public', visibility: ['private'] },
      { classification: 'public', labels: 'pii' },
      { classification: 'public', labels: ['pii', 42] },
      { classification: 'public', sourcePolicyRef: 'policy-1' },
      { visibility: true, sourcePolicyRef: { id: 'p1' } },
    ]) {
      const label = normalizeAccessLabel(raw);
      assert.equal(label.classification, 'unknown');
      assert.equal(isExcludedByDefault(label), true);
    }
    assert.deepEqual(
      normalizeAccessLabel({ classification: [], visibility: 'public' }),
      { visibility: 'public' }
    );
  });

  it('withholds inherited-property tokens without discarding readable fields', () => {
    for (const token of ['constructor', 'toString', '__proto__', 'HASOWNPROPERTY']) {
      for (const raw of [token, { classification: token, labels: ['pii'] }, { visibility: token }]) {
        const label = normalizeAccessLabel(raw);
        assert.equal(label.classification, 'unknown');
        assert.equal(isExcludedByDefault(label), true);
      }
    }
    assert.deepEqual(normalizeAccessLabel('bespoke'), { classification: 'bespoke' });
  });

  it('preserves a non-empty sourcePolicyRef verbatim and drops an empty one', () => {
    const ref = { scheme: 'policy', id: 'p1' };
    assert.deepEqual(normalizeAccessLabel({ sourcePolicyRef: ref }), { sourcePolicyRef: ref });
    assert.equal(normalizeAccessLabel({ sourcePolicyRef: {} }), undefined);
  });

  it('is deterministic regardless of input label order', () => {
    const a = normalizeAccessLabel({ labels: ['b', 'a', 'c'] });
    const b = normalizeAccessLabel({ labels: ['c', 'a', 'b'] });
    assert.deepEqual(a, b);
  });
});

describe('mergeAccessLabels — most-restrictive (never broaden)', () => {
  it('returns undefined when no input carries a usable label', () => {
    assert.equal(mergeAccessLabels([undefined, {}, null]), undefined);
    assert.equal(mergeAccessLabels([]), undefined);
  });

  it('picks the highest classification rank', () => {
    const merged = mergeAccessLabels([
      { classification: 'public' },
      { classification: 'restricted' },
      { classification: 'internal' },
    ]);
    assert.equal(merged.classification, 'restricted');
  });

  it('canonicalizes built-in token case before merging but preserves bespoke tokens', () => {
    assert.deepEqual(
      mergeAccessLabels(['PUBLIC', { classification: 'restricted' }]),
      { classification: 'restricted' }
    );
    assert.deepEqual(
      mergeAccessLabels([{ visibility: 'PUBLIC' }, { visibility: 'private' }]),
      { visibility: 'private' }
    );
    assert.deepEqual(
      normalizeAccessLabel({ classification: 'Bespoke', visibility: 'PartnerOnly' }),
      { classification: 'Bespoke', visibility: 'PartnerOnly' }
    );
  });

  it('treats unknown as more restrictive than restricted', () => {
    assert.ok(CLASSIFICATION_RANK.unknown > CLASSIFICATION_RANK.restricted);
    const merged = mergeAccessLabels([{ classification: 'restricted' }, { classification: 'unknown' }]);
    assert.equal(merged.classification, 'unknown');
  });

  it('picks the highest visibility rank', () => {
    assert.ok(VISIBILITY_RANK.private > VISIBILITY_RANK.internal);
    const merged = mergeAccessLabels([{ visibility: 'internal' }, { visibility: 'private' }]);
    assert.equal(merged.visibility, 'private');
  });

  it('unions labels[] (tags only add restrictions)', () => {
    const merged = mergeAccessLabels([{ labels: ['pii'] }, { labels: ['legal-hold', 'pii'] }]);
    assert.deepEqual(merged.labels, ['legal-hold', 'pii']);
  });

  it('keeps sourcePolicyRef only when all contributors agree', () => {
    const ref = { id: 'p1' };
    assert.deepEqual(
      mergeAccessLabels([{ sourcePolicyRef: ref }, { sourcePolicyRef: { id: 'p1' } }]).sourcePolicyRef,
      ref
    );
    assert.equal(
      mergeAccessLabels([{ sourcePolicyRef: { id: 'p1' } }, { sourcePolicyRef: { id: 'p2' } }]),
      undefined
    );
  });

  it('unrecognized classification tokens are treated as the top tier and tie → unknown', () => {
    // Unknown custom token ranks at the top; tie with a different top-tier token
    // collapses to the canonical safe sentinel.
    const merged = mergeAccessLabels([{ classification: 'ts-sci' }, { classification: 'unknown' }]);
    assert.equal(merged.classification, 'unknown');
  });

  it('result is never less restrictive than any input', () => {
    const inputs = [
      { classification: 'internal', labels: ['a'] },
      { classification: 'confidential', visibility: 'private' },
      { labels: ['b'] },
    ];
    const merged = mergeAccessLabels(inputs);
    for (const input of inputs) assert.ok(isMoreRestrictiveOrEqual(merged, input));
  });

  it('is order-independent / deterministic', () => {
    const a = mergeAccessLabels([{ classification: 'internal' }, { labels: ['x', 'y'] }]);
    const b = mergeAccessLabels([{ labels: ['y', 'x'] }, { classification: 'internal' }]);
    assert.deepEqual(a, b);
  });
});

describe('inheritAccess', () => {
  it('keeps the own label when present (no override, no broaden)', () => {
    assert.deepEqual(
      inheritAccess({ classification: 'public' }, { classification: 'restricted' }),
      { classification: 'public' }
    );
  });

  it('inherits the fallback only when unlabeled', () => {
    assert.deepEqual(inheritAccess(undefined, { classification: 'internal' }), {
      classification: 'internal',
    });
    assert.equal(inheritAccess(undefined, undefined), undefined);
    assert.deepEqual(inheritAccess(['restricted'], { classification: 'public' }), { classification: 'unknown' });
  });
});

describe('isMoreRestrictiveOrEqual', () => {
  it('everything is >= an absent label; absent is not >= a present one', () => {
    assert.ok(isMoreRestrictiveOrEqual({ classification: 'public' }, undefined));
    assert.ok(!isMoreRestrictiveOrEqual(undefined, { classification: 'public' }));
    assert.ok(isMoreRestrictiveOrEqual(undefined, undefined));
  });

  it('requires superset labels and >= ranks', () => {
    assert.ok(
      isMoreRestrictiveOrEqual(
        { classification: 'restricted', labels: ['a', 'b'] },
        { classification: 'internal', labels: ['a'] }
      )
    );
    assert.ok(
      !isMoreRestrictiveOrEqual({ classification: 'internal' }, { classification: 'restricted' })
    );
    assert.ok(!isMoreRestrictiveOrEqual({ labels: ['a'] }, { labels: ['a', 'b'] }));
  });
});
