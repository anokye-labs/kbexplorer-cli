import {
  coerceAccessLabel,
  DEFAULT_ACCESS_EXCLUSION,
  isExcludedByDefault,
  resolveAccessExclusion,
  type AccessClassification,
  type AccessVisibility,
  type KBAccessLabel,
} from '@anokye-labs/kbexplorer-core';

export { DEFAULT_ACCESS_EXCLUSION, coerceAccessLabel, isExcludedByDefault, resolveAccessExclusion };

export const CLASSIFICATION_RANK = Object.freeze({
  public: 1,
  internal: 2,
  confidential: 3,
  restricted: 4,
  unknown: 5,
});

export const VISIBILITY_RANK = Object.freeze({
  public: 1,
  internal: 2,
  private: 3,
});

export const ACCESS_TOP_CLASSIFICATION = 'unknown' as const;
export const ACCESS_TOP_VISIBILITY = 'private' as const;

const hasOwn = <T extends object>(value: T, key: PropertyKey): key is keyof T =>
  Object.prototype.hasOwnProperty.call(value, key);

const classificationRank = (token: AccessClassification | null | undefined): number =>
  token == null
    ? 0
    : hasOwn(CLASSIFICATION_RANK, token)
      ? CLASSIFICATION_RANK[token]
      : CLASSIFICATION_RANK[ACCESS_TOP_CLASSIFICATION];

const visibilityRank = (token: AccessVisibility | null | undefined): number =>
  token == null
    ? 0
    : hasOwn(VISIBILITY_RANK, token)
      ? VISIBILITY_RANK[token]
      : VISIBILITY_RANK[ACCESS_TOP_VISIBILITY];

const canonicalizeBuiltinToken = (token: string, builtins: object): string => {
  const normalized = token.trim().toLowerCase();
  return hasOwn(builtins, normalized) ? normalized : token;
};

const isPlainMap = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasCycle = (value: unknown, ancestors = new Set<object>(), visited = new Set<object>()): boolean => {
  if (value === null || typeof value !== 'object') return false;
  if (ancestors.has(value)) return true;
  if (visited.has(value)) return false;
  ancestors.add(value);
  const cyclic = Object.values(value).some((entry) => hasCycle(entry, ancestors, visited));
  ancestors.delete(value);
  visited.add(value);
  return cyclic;
};

/** Nothing was written: absent, blank, or a list or map with only blank values. */
const isBlank = (value: unknown, visited = new Map<object, boolean>()): boolean => {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (!Array.isArray(value) && !isPlainMap(value)) return false;
  if (visited.has(value)) return visited.get(value) ?? false;
  const blank = Object.values(value).every((entry) => isBlank(entry, visited));
  visited.set(value, blank);
  return blank;
};

const inheritedTokens = new Set(Object.getOwnPropertyNames(Object.prototype).map((key) => key.toLowerCase()));

/**
 * Read a label, failing closed: `undefined` only when nothing was written, and
 * `unknown` (withheld by default) when something was but can't be read. A bare
 * string is a classification.
 *
 * Core 0.6.0 can drop unreadable fields or recognize inherited properties as
 * policy tokens; fail closed on either case (kbexplorer-core#101).
 */
export const normalizeAccessLabel = (raw: unknown): KBAccessLabel | undefined => {
  if (hasCycle(raw)) {
    const label = coerceAccessLabel(raw) ?? {};
    if (label.sourcePolicyRef && hasCycle(label.sourcePolicyRef)) delete label.sourcePolicyRef;
    if (label.visibility !== undefined) {
      label.visibility = canonicalizeBuiltinToken(label.visibility, VISIBILITY_RANK) as AccessVisibility;
    }
    return { ...label, classification: ACCESS_TOP_CLASSIFICATION };
  }
  if (isBlank(raw)) return undefined;
  const label = { ...(coerceAccessLabel(raw) ?? { classification: ACCESS_TOP_CLASSIFICATION }) };
  if (label.classification !== undefined) {
    label.classification = canonicalizeBuiltinToken(label.classification, CLASSIFICATION_RANK) as AccessClassification;
  }
  if (label.visibility !== undefined) {
    label.visibility = canonicalizeBuiltinToken(label.visibility, VISIBILITY_RANK) as AccessVisibility;
  }
  const record = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : undefined;
  const malformedPolicyField = record !== undefined &&
    ['classification', 'visibility'].some((key) => {
      const value = record[key];
      return !isBlank(value) && typeof value !== 'string';
    });
  const labels = record?.labels;
  const malformedLabels = !isBlank(labels) && (
    !Array.isArray(labels) || labels.some((value: unknown) => !isBlank(value) && typeof value !== 'string')
  );
  const sourcePolicyRef = record?.sourcePolicyRef;
  const malformedSourcePolicyRef = !isBlank(sourcePolicyRef) && !isPlainMap(sourcePolicyRef);
  const hasUnknownNonblankKey = record !== undefined && Object.keys(record).some(
    (key) => !['classification', 'visibility', 'labels', 'sourcePolicyRef'].includes(key) && !isBlank(record[key]),
  );
  const lacksReadableClassification = typeof label.classification !== 'string' || isBlank(label.classification);
  const malformed = malformedPolicyField || malformedLabels || malformedSourcePolicyRef ||
    (hasUnknownNonblankKey && lacksReadableClassification);
  if (malformed || [label.classification, label.visibility].some(
    (token) => token !== undefined && inheritedTokens.has(token.trim().toLowerCase()),
  )) {
    return { ...label, classification: ACCESS_TOP_CLASSIFICATION };
  }
  return label;
};

export const inheritAccess = (
  own: unknown,
  fallback: unknown,
): KBAccessLabel | undefined => normalizeAccessLabel(own) ?? normalizeAccessLabel(fallback);

export function mergeAccessLabels(labels: unknown): KBAccessLabel | undefined {
  const normalized = (Array.isArray(labels) ? labels : [])
    .map((label) => normalizeAccessLabel(label))
    .filter((label): label is KBAccessLabel => label !== undefined);

  if (normalized.length === 0) return undefined;

  const out: KBAccessLabel = {};

  let bestClass: AccessClassification | undefined;
  let bestClassRank = 0;
  let classTie = false;

  for (const label of normalized) {
    if (label.classification == null) continue;
    const rank = classificationRank(label.classification);
    if (rank > bestClassRank) {
      bestClassRank = rank;
      bestClass = label.classification;
      classTie = false;
    } else if (rank === bestClassRank && label.classification !== bestClass) {
      classTie = true;
    }
  }

  if (bestClass != null) {
    out.classification = classTie ? ACCESS_TOP_CLASSIFICATION : bestClass;
  }

  let bestVisibility: AccessVisibility | undefined;
  let bestVisibilityRank = 0;
  let visibilityTie = false;

  for (const label of normalized) {
    if (label.visibility == null) continue;
    const rank = visibilityRank(label.visibility);
    if (rank > bestVisibilityRank) {
      bestVisibilityRank = rank;
      bestVisibility = label.visibility;
      visibilityTie = false;
    } else if (rank === bestVisibilityRank && label.visibility !== bestVisibility) {
      visibilityTie = true;
    }
  }

  if (bestVisibility != null) {
    out.visibility = visibilityTie ? ACCESS_TOP_VISIBILITY : bestVisibility;
  }

  const tagSet = new Set<string>();
  for (const label of normalized) {
    for (const tag of label.labels ?? []) tagSet.add(tag);
  }
  if (tagSet.size > 0) out.labels = [...tagSet].sort();

  const refs = new Map<string, NonNullable<KBAccessLabel['sourcePolicyRef']>>();
  for (const label of normalized) {
    if (!label.sourcePolicyRef) continue;
    const sourcePolicyRef = label.sourcePolicyRef as unknown as Record<string, unknown>;
    const key = JSON.stringify(
      Object.keys(sourcePolicyRef)
        .sort()
        .reduce<Record<string, unknown>>((acc, entryKey) => {
          acc[entryKey] = sourcePolicyRef[entryKey];
          return acc;
        }, {}),
    );
    refs.set(key, label.sourcePolicyRef);
  }
  if (refs.size === 1) out.sourcePolicyRef = [...refs.values()][0];

  return Object.keys(out).length > 0 ? out : undefined;
}

export const isMoreRestrictiveOrEqual = (a: unknown, b: unknown): boolean => {
  const normalizedA = normalizeAccessLabel(a);
  const normalizedB = normalizeAccessLabel(b);
  if (normalizedB === undefined) return true;
  if (normalizedA === undefined) return false;
  if (classificationRank(normalizedA.classification) < classificationRank(normalizedB.classification)) {
    return false;
  }
  if (visibilityRank(normalizedA.visibility) < visibilityRank(normalizedB.visibility)) return false;
  const aTags = new Set(normalizedA.labels ?? []);
  for (const tag of normalizedB.labels ?? []) {
    if (!aTags.has(tag)) return false;
  }
  return true;
};
