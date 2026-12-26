'use strict';

/**
 * Loads modules that belong to tribunal-kit itself, such as src/utils/path_containment.
 *
 * Inside the tribunal-kit package they are loaded from its own src/. In a project, `tk init`
 * and `tk update` install them as one generated file, so scripts work offline and without
 * node_modules. A project's own files are never used in their place.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { isBuiltin } = require('module');

const AGENT_DIR = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.dirname(AGENT_DIR);
const RUNTIME_DIR = path.join(AGENT_DIR, 'runtime');
const RUNTIME_FILE = path.join(RUNTIME_DIR, 'kit-runtime.json');

let load = null;

function runtimeError(problem) {
  const error = new Error(`${problem} Run "npx tribunal-kit update" in this project to repair it.`);
  return Object.assign(error, { code: 'ERR_TRIBUNAL_RUNTIME' });
}

const damagedRuntime = () =>
  runtimeError('.agent/runtime/kit-runtime.json is damaged or was changed.');
const missingRuntime = () => runtimeError('.agent/runtime/kit-runtime.json is missing.');

/** Covers content, not file bytes, so reformatting or new line endings do no harm. */
function computeModuleChecksum(id, { source, requires }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([id, requires, source]))
    .digest('hex');
}

function readRuntime() {
  try {
    const { entries, modules } = JSON.parse(fs.readFileSync(RUNTIME_FILE, 'utf8'));
    if (entries && modules) return { entries, modules };
  } catch (error) {
    if (error.code === 'ENOENT') throw missingRuntime();
  }
  throw damagedRuntime();
}

function createRuntimeLoader({ entries, modules }) {
  const loaded = new Map();

  function loadModule(id) {
    // Scripts are installed as ordinary files, so the runtime uses those.
    if (id.startsWith('.agent/')) return require(path.join(PROJECT_ROOT, id));
    if (loaded.has(id)) return loaded.get(id).exports;

    const entry = Object.hasOwn(modules, id) ? modules[id] : null;
    if (!entry || entry.sha256 !== computeModuleChecksum(id, entry)) throw damagedRuntime();
    const { source, requires } = entry;
    const module = { id, exports: {} };
    loaded.set(id, module);
    if (id.endsWith('.json')) {
      module.exports = JSON.parse(source);
      return module.exports;
    }
    const filename = path.join(RUNTIME_DIR, id);
    const requireFromModule = request => {
      if (Object.hasOwn(requires, request)) return loadModule(requires[request]);
      if (isBuiltin(request)) return require(request);
      const error = new Error(`Cannot find module '${request}' in the tribunal-kit runtime`);
      throw Object.assign(error, { code: 'MODULE_NOT_FOUND' });
    };
    requireFromModule.main = require.main;
    try {
      vm.compileFunction(
        source.replace(/^#!.*/, ''),
        ['exports', 'require', 'module', '__filename', '__dirname'],
        { filename },
      ).call(
        module.exports,
        module.exports,
        requireFromModule,
        module,
        filename,
        path.dirname(filename),
      );
    } catch (error) {
      loaded.delete(id);
      throw error;
    }
    return module.exports;
  }

  return id => {
    if (!Object.hasOwn(entries, id)) {
      throw runtimeError(`.agent/runtime/kit-runtime.json does not contain ${id}.`);
    }
    return loadModule(entries[id]);
  };
}

function isKitPackage() {
  try {
    return require(path.join(PROJECT_ROOT, 'package.json')).name === 'tribunal-kit';
  } catch {
    return false;
  }
}

// Only an installed copy has either file, so losing one does not make a project look like the package.
const IS_INSTALLED = [RUNTIME_FILE, path.join(AGENT_DIR, 'package.json')].some(file =>
  fs.existsSync(file),
);
const IS_KIT_PACKAGE = !IS_INSTALLED && isKitPackage();

/**
 * @param {string} id - path inside the package without extension, or 'zod'
 * @returns {any} the module's exports
 */
function requireKit(id) {
  if (!load) {
    if (IS_INSTALLED) load = createRuntimeLoader(readRuntime());
    else if (IS_KIT_PACKAGE) {
      load = kitId => require(kitId.includes('/') ? path.join(PROJECT_ROOT, kitId) : kitId);
    } else throw missingRuntime();
  }
  return load(id);
}

/**
 * Path of a tribunal-kit program that a script wants to start. A project only has the runtime
 * modules, so there it throws instead of pointing at a project file with the same name.
 */
function getKitProgram(relativePath) {
  if (!IS_KIT_PACKAGE) {
    throw new Error(`${relativePath} is only available inside the tribunal-kit package`);
  }
  return path.join(PROJECT_ROOT, relativePath);
}

module.exports = { requireKit, getKitProgram, computeModuleChecksum };
