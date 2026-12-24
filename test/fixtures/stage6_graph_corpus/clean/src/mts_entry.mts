import type { A } from '@shared/alpha';
import legacyCjs = require('./cjs_mod.cjs');
import { helper } from '@helper';
export type AlphaAlias = A;
export interface EntryConfig {
  id: string;
}
export enum Mode {
  Fast = 'fast',
}
export function useMts() {
  return [legacyCjs, helper()];
}
