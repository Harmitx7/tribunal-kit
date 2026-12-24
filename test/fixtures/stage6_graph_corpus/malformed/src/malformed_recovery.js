// import fakeComment from './fake-comment'
import { ok } from './ok';
const tpl = `
import fakeTpl from './fake-tpl'
export function fakeTplFn() {}
`;
export const realExport = ok;
export function brokenRecovery( { {
