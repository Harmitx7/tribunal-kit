const localArrow = (x: number) => x + 1;
export const publicArrow = (x: number) => localArrow(x);
export let mutableFlag = false;
export var legacyVal = 42;
export class Service {}
export default class MainApp {}
