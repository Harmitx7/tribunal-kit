export async function loadPlugin(flag: boolean) {
  if (flag) {
    const mod = await import('./shared/alpha');
    return mod;
  }
  return import(/* webpackChunkName: "b" */ './sub/card');
}
