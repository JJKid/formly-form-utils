import { build } from 'esbuild';
import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const output = new URL('../vendor/', import.meta.url);
await mkdir(output, { recursive: true });
await build({
  stdin: {
    contents: "export { default } from 'pouchdb-browser';",
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
  },
  outfile: fileURLToPath(new URL('pouchdb.mjs', output)),
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'linked',
});

const notices = new URL('licenses/', output);
await mkdir(notices, { recursive: true });
const pouchRoot = dirname(require.resolve('pouchdb-browser/package.json'));
const pouchRequire = createRequire(join(pouchRoot, 'package.json'));

for (const name of ['events', 'pouchdb-browser', 'spark-md5', 'uuid', 'vuvuzela']) {
  const resolve = ['events', 'pouchdb-browser'].includes(name)
    ? require.resolve
    : pouchRequire.resolve;
  const directory = dirname(resolve(`${name}/package.json`));
  for (const file of await readdir(directory)) {
    if (/^(license|notice|copying)(\.|$)/i.test(file)) {
      await copyFile(join(directory, file), new URL(`${name}-${file}`, notices));
    }
  }
}
