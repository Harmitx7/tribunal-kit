const a = require('./shared/alpha');
const b = require( './sub/card' );
require('./side-effect');
function internalFn() {
  if (a) {
    return require('./helper');
  }
  return b;
}
exports.alpha = 1;
exports.beta = function betaImpl() {};
module.exports = { a, nested: { k: 1 }, gamma: internalFn };
