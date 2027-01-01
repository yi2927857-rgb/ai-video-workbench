import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

/** Production path unchanged. A narrowly scoped opt-in is only for isolated
 * child-process financial tests, never a request-controlled directory. */
export function dataDirectory() {
  const isolated = process.env.WORKBENCH_ISOLATED_FINANCIAL_TEST_DIR;
  if (isolated) {
    const resolved = path.resolve(isolated);
    if (process.env.NODE_ENV !== 'test' || path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('workbench-financial-test-')) throw new Error('Invalid isolated financial test directory');
    return resolved;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data');
}
