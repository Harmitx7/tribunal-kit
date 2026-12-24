const DYNAMIC_KEY = 'dyn';

const namedAsync = async function asyncWorker() {
  return require('./helper');
};

module.exports = {
  get prop() {
    return 1;
  },
  set prop(_v) {},
  *genExport() {
    yield 1;
  },
  async *asyncGenExport() {
    yield 2;
  },
  async fetchExport() {
    return namedAsync();
  },
  [DYNAMIC_KEY]: 3,
  ['litKey']: 4,
};
