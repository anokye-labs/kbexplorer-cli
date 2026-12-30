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

// Core compares tokens without regard to case, so rank them the same way.
const foldToken = (token = ''): string => token.trim().toLowerCase();

const rankOf = <T extends Record<string, number>>(ranks: T, token: string | null | undefined, top: keyof T): number => {
  if (token == null) return 0;
  const known = foldToken(token);
  return hasOwn(ranks, known) ? ranks[known] : ranks[top];
};

const classificationRank = (token: AccessClassification | null | undefined): number =>
  rankOf(CLASSIFICATION_RANK, token, ACCESS_TOP_CLASSIFICATION);

const visibilityRank = (token: AccessVisibility | null | undefined): number =>
  rankOf(VISIBILITY_RANK, token, ACCESS_TOP_VISIBILITY);

/** Read a label; a bare string is a classification, as in frontmatter. */
export const normalizeAccessLabel = (raw: unknown): KBAccessLabel | undefined => coerceAccessLabel(raw);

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
    } else if (rank === bestClassRank) {
      if (foldToken(label.classification) !== foldToken(bestClass)) {
        classTie = true;
      } else if (bestClass !== undefined && label.classification > bestClass) {
        bestClass = label.classification;
      }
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
    } else if (rank === bestVisibilityRank) {
      if (foldToken(label.visibility) !== foldToken(bestVisibility)) {
        visibilityTie = true;
      } else if (bestVisibility !== undefined && label.visibility > bestVisibility) {
        bestVisibility = label.visibility;
      }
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
