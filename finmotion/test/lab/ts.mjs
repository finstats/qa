// Lets a test import FinMotion's source as it is written: Node takes the types out of a .ts file itself, and this finds the
// file an import without an extension means.
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && !/\.(m?js|ts|json)$/.test(specifier)) {
      const at = new URL(specifier, context.parentURL);
      for (const end of ['.ts', '/index.ts']) {
        if (fs.existsSync(fileURLToPath(at) + end)) return next(`${specifier}${end}`, context);
      }
    }
    return next(specifier, context);
  },
});
