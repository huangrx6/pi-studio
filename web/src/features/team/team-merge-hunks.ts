/**
 * Pure line-level diff hunk engine for the 3-pane JetBrains IDEA-style
 * interactive merge conflict resolver.
 */

export type MergeHunkChoice = 'pending' | 'ours' | 'theirs' | 'both_lt' | 'both_tl' | 'none';

export type MergeHunk = {
  id: string;
  kind: 'equal' | 'conflict';
  oursStartLine: number;
  oursLines: string[];
  theirsStartLine: number;
  theirsLines: string[];
};

function splitLines(text: string): { lines: string[]; trailingNewline: boolean } {
  if (!text) return { lines: [], trailingNewline: false };
  const normalized = text.replace(/\r\n/g, '\n');
  const trailingNewline = normalized.endsWith('\n');
  const raw = trailingNewline ? normalized.slice(0, -1) : normalized;
  return { lines: raw.length ? raw.split('\n') : [], trailingNewline };
}

/**
 * Compute aligned equal/conflict hunks between `oursContent` (left) and `theirsContent` (right).
 * Trims common prefix/suffix first and uses LCS DP when the differing middle fits comfortably
 * in memory; falls back to a single hunk for extraordinarily large files (>2,000 diff lines).
 */
export function buildMergeHunks(oursContent: string, theirsContent: string): {
  hunks: MergeHunk[];
  trailingNewline: boolean;
} {
  const left = splitLines(oursContent);
  const right = splitLines(theirsContent);
  const trailingNewline = left.trailingNewline || right.trailingNewline;
  const A = left.lines;
  const B = right.lines;

  let prefix = 0;
  const minLen = Math.min(A.length, B.length);
  while (prefix < minLen && A[prefix] === B[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < (minLen - prefix)
    && A[A.length - 1 - suffix] === B[B.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const hunks: MergeHunk[] = [];
  let hunkSeq = 0;
  const pushEqual = (aStart: number, bStart: number, lines: string[]) => {
    if (!lines.length) return;
    hunkSeq += 1;
    hunks.push({
      id: `eq-${hunkSeq}`,
      kind: 'equal',
      oursStartLine: aStart + 1,
      oursLines: lines,
      theirsStartLine: bStart + 1,
      theirsLines: lines,
    });
  };
  const pushConflict = (aStart: number, aLines: string[], bStart: number, bLines: string[]) => {
    if (!aLines.length && !bLines.length) return;
    hunkSeq += 1;
    hunks.push({
      id: `cf-${hunkSeq}`,
      kind: 'conflict',
      oursStartLine: aStart + 1,
      oursLines: aLines,
      theirsStartLine: bStart + 1,
      theirsLines: bLines,
    });
  };

  if (prefix > 0) {
    pushEqual(0, 0, A.slice(0, prefix));
  }

  const midA = A.slice(prefix, A.length - suffix);
  const midB = B.slice(prefix, B.length - suffix);

  if (midA.length > 0 || midB.length > 0) {
    const m = midA.length;
    const n = midB.length;
    if (m * n <= 1_200_000) {
      // Standard LCS table on the trimmed differing slice.
      const stride = n + 1;
      const dp = new Uint32Array((m + 1) * stride);
      for (let i = m - 1; i >= 0; i -= 1) {
        const rowOff = i * stride;
        const nextRowOff = (i + 1) * stride;
        const lineA = midA[i];
        for (let j = n - 1; j >= 0; j -= 1) {
          if (lineA === midB[j]) {
            dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
          } else {
            const down = dp[nextRowOff + j];
            const rightVal = dp[rowOff + j + 1];
            dp[rowOff + j] = down >= rightVal ? down : rightVal;
          }
        }
      }

      let i = 0;
      let j = 0;
      let eqBuf: string[] = [];
      let eqAStart = 0;
      let eqBStart = 0;
      let cfABuf: string[] = [];
      let cfBBuf: string[] = [];
      let cfAStart = 0;
      let cfBStart = 0;

      const flushEqual = () => {
        if (!eqBuf.length) return;
        pushEqual(prefix + eqAStart, prefix + eqBStart, eqBuf);
        eqBuf = [];
      };
      const flushConflict = () => {
        if (!cfABuf.length && !cfBBuf.length) return;
        pushConflict(prefix + cfAStart, cfABuf, prefix + cfBStart, cfBBuf);
        cfABuf = [];
        cfBBuf = [];
      };

      while (i < m && j < n) {
        if (midA[i] === midB[j]) {
          flushConflict();
          if (!eqBuf.length) {
            eqAStart = i;
            eqBStart = j;
          }
          eqBuf.push(midA[i]);
          i += 1;
          j += 1;
        } else {
          flushEqual();
          if (!cfABuf.length && !cfBBuf.length) {
            cfAStart = i;
            cfBStart = j;
          }
          if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
            cfABuf.push(midA[i]);
            i += 1;
          } else {
            cfBBuf.push(midB[j]);
            j += 1;
          }
        }
      }
      if (i < m || j < n) {
        flushEqual();
        if (!cfABuf.length && !cfBBuf.length) {
          cfAStart = i;
          cfBStart = j;
        }
        while (i < m) { cfABuf.push(midA[i]); i += 1; }
        while (j < n) { cfBBuf.push(midB[j]); j += 1; }
      }
      flushEqual();
      flushConflict();
    } else {
      pushConflict(prefix, midA, prefix, midB);
    }
  }

  if (suffix > 0) {
    pushEqual(A.length - suffix, B.length - suffix, A.slice(A.length - suffix));
  }

  return { hunks, trailingNewline };
}

export function resolveHunkLines(hunk: MergeHunk, choice: MergeHunkChoice): string[] {
  if (hunk.kind === 'equal') return hunk.oursLines;
  switch (choice) {
    case 'ours':
      return hunk.oursLines;
    case 'theirs':
      return hunk.theirsLines;
    case 'both_lt':
      return [...hunk.oursLines, ...hunk.theirsLines];
    case 'both_tl':
      return [...hunk.theirsLines, ...hunk.oursLines];
    case 'none':
      return [];
    case 'pending':
    default:
      return [
        '<<<<<<< 当前分支',
        ...hunk.oursLines,
        '=======',
        ...hunk.theirsLines,
        '>>>>>>> 任务分支',
      ];
  }
}

export function composeMergedText(
  hunks: MergeHunk[],
  choices: Record<string, MergeHunkChoice>,
  trailingNewline: boolean,
): string {
  const out: string[] = [];
  for (const hunk of hunks) {
    const choice = hunk.kind === 'conflict' ? (choices[hunk.id] || 'pending') : 'ours';
    out.push(...resolveHunkLines(hunk, choice));
  }
  if (!out.length) return '';
  return out.join('\n') + (trailingNewline ? '\n' : '');
}

export function countUnresolvedHunks(
  hunks: MergeHunk[],
  choices: Record<string, MergeHunkChoice>,
): number {
  let count = 0;
  for (const hunk of hunks) {
    if (hunk.kind === 'conflict' && (!choices[hunk.id] || choices[hunk.id] === 'pending')) {
      count += 1;
    }
  }
  return count;
}

export function hasRawConflictMarkers(text: string): boolean {
  return /^(?:<{7}|={7}|>{7})(?:\s|$)/m.test(text);
}
