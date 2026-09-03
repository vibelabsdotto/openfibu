// Jest-Transform fuer ESM-only Pakete (better-auth-Kette).
// esbuild -> CJS, danach literale dynamische Imports zu lazy require umschreiben
// (better-auth nutzt import("node:async_hooks"), was Jest sonst abbricht).
const { transformSync } = require('esbuild');

const RE = /\bimport\(\s*(?:\/\*[^*]*\*\/\s*)*(['"])([^'"\n]+)\1\s*\)/g;

module.exports = {
  process(sourceText, sourcePath) {
    const { code } = transformSync(sourceText, {
      loader: 'js',
      format: 'cjs',
      target: 'node22',
      sourcefile: sourcePath,
    });
    return { code: code.replace(RE, (_m, q, spec) => `Promise.resolve().then(() => require(${q}${spec}${q}))`) };
  },
};
