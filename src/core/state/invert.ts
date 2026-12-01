/**
 * Step inversion: compute the steps that undo a given step list against the
 * document state *before* those steps were applied. This enables memory-light,
 * correct undo/redo without snapshotting the whole document: only the blocks
 * a transaction touched are referenced by the inverse.
 *
 * See docs/architecture.md §9 (History) and §16 (undo/redo correctness).
 */

import type { DocState } from '../types';
import { applySteps, type Step } from './Step';

export function invertSteps(steps: readonly Step[], prevDoc: DocState): Step[] {
  const inverse: Step[][] = [];
  applySteps(prevDoc, steps, inverse);
  return inverse.reverse().flat();
}
