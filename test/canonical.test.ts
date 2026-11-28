import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { digest } from '../src/canonical.js';
import {
  digestClaimSpec,
  digestEvaluationContext,
  digestEvidenceSet,
  digestResolutionResult,
  type SemanticResolutionInput,
} from '../src/identity.js';

interface CanonicalVector {
  id: string;
  kind:
    | 'rawCanonicalJson'
    | 'claimSpec'
    | 'evidenceSet'
    | 'evaluationContext'
    | 'semanticResolution';
  description: string;
  expectedSha256: string;
  variants: unknown[];
  distinct: { value: unknown; expectedSha256?: string }[];
}

function computeDigest(kind: CanonicalVector['kind'], value: unknown): string {
  switch (kind) {
    case 'rawCanonicalJson':
      return digest(value);
    case 'claimSpec':
      return digestClaimSpec(value);
    case 'evidenceSet':
      return digestEvidenceSet(value);
    case 'evaluationContext':
      return digestEvaluationContext(value);
    case 'semanticResolution':
      return digestResolutionResult(value as SemanticResolutionInput);
  }
}

test('TypeScript independently matches every canonical/v1 cross-language hash vector', () => {
  const payload = JSON.parse(
    readFileSync(
      new URL('../canonical/v1/vectors.json', import.meta.url),
      'utf8',
    ),
  ) as { schemaVersion: string; vectors: CanonicalVector[] };

  assert.equal(payload.schemaVersion, '1.0');
  assert.ok(payload.vectors.length >= 6);

  for (const vector of payload.vectors) {
    for (const [idx, variant] of vector.variants.entries()) {
      assert.equal(
        computeDigest(vector.kind, variant),
        vector.expectedSha256,
        `${vector.id} variant[${idx}]`,
      );
    }
    for (const [idx, entry] of vector.distinct.entries()) {
      const actual = computeDigest(vector.kind, entry.value);
      assert.notEqual(
        actual,
        vector.expectedSha256,
        `${vector.id} distinct[${idx}]`,
      );
      if (entry.expectedSha256) {
        assert.equal(
          actual,
          entry.expectedSha256,
          `${vector.id} distinct[${idx}] exact`,
        );
      }
    }
  }
});
