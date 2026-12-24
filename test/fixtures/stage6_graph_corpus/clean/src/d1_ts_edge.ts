export import InnerCjs = require('./cjs_mod.cjs');

export function overloaded(x: string): string;
export function overloaded(x: number): number;
export function overloaded(x: string | number): string | number {
  return x;
}

const type = 'aliasValue';
export { type as reservedNameAlias };

export async function nestedGeneric(): Promise<Array<Record<string, number>>> {
  return [];
}

export const ratio = { delete: 10 }.delete / 2;

@sealed
export class DecoratedExported {
  ok() {
    return 1;
  }
}

function sealed(_ctor: Function) {}
