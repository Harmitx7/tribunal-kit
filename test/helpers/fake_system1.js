'use strict';

/**
 * Loaded into `tk system1 setup` in place of the network: `npm ci` writes a small package, the
 * model is a few bytes, and their checksums are the expected ones. FAKE_SYSTEM1 names what goes
 * wrong: npm, download, checksum, tokenizer, load or nothing.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');

const HASHES = {
  'laya.onnx': 'a874eb254b58b0fcb1e7ad56fbb188c29d64e08c9a46b689433e1f52c66dba1e',
  'laya.onnx.data': '487746363a8da57bcadb4345352997d22a0fb90d70aa22c6856668d023242aba',
};

const PACKAGE = `
  const fs = require('fs');
  const path = require('path');
  const wait = () => new Promise(resolve => setTimeout(resolve, Number(process.env.FAKE_WAIT || 0)));
  const fault = process.env.FAKE_SYSTEM1;
  exports.ensureBundle = async ({ cacheDir }) => {
    await wait();
    if (fault === 'download') throw new Error('getaddrinfo ENOTFOUND huggingface.co');
    fs.mkdirSync(path.join(cacheDir, 'tokenizer'), { recursive: true });
    const files = ['laya.onnx', 'laya.onnx.data'];
    for (const file of files) {
      fs.writeFileSync(path.join(cacheDir, file), fault === 'checksum' ? 'broken' : file);
    }
    if (fault !== 'tokenizer') fs.writeFileSync(path.join(cacheDir, 'tokenizer/tokenizer.json'), '{}');
    fs.writeFileSync(path.join(cacheDir, 'tokenizer/tokenizer_config.json'), '{}');
    return cacheDir;
  };
  exports.Laya = {
    async load() {
      await wait();
      if (fault === 'load') throw new Error('onnxruntime could not be loaded');
      return { close: async () => {} };
    },
  };
`;

const { execFileSync } = childProcess;
childProcess.execFileSync = (command, args, options) => {
  const index = args.indexOf('--prefix');
  if (index < 0) return execFileSync(command, args, options);
  if (process.env.FAKE_SYSTEM1 === 'npm') throw new Error('Command failed: npm ci');
  const folder = path.join(args[index + 1], 'node_modules/@receptron/laya');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'index.js'), PACKAGE);
  return Buffer.alloc(0);
};

const { createHash } = crypto;
crypto.createHash = (...args) => {
  const hash = createHash(...args);
  const { update, digest } = hash;
  let content = '';
  hash.update = data => {
    content += data;
    return update.call(hash, data);
  };
  hash.digest = encoding => HASHES[content] || digest.call(hash, encoding);
  return hash;
};
