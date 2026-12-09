// Copyright 2026 Hasso Studio Ltd
// SPDX-License-Identifier: MIT

// Builds the extension into dist/: load it unpacked from there (chrome://extensions, Developer mode). For the stores,
// `node build.mjs --store` leaves out the development key (each store gives its own) and packs
// hasso-extension-<version>.zip beside it, the file to upload.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [join(here, 'src', 'background.ts')],
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  outfile: join(out, 'background.js'),
  // The page scripts are sent as their source: names must stay as written.
  minify: false,
  keepNames: false,
  legalComments: 'none'
});
const manifest = JSON.parse(readFileSync(join(here, 'manifest.json'), 'utf8'));
if (process.argv.includes('--store')) delete manifest.key;
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
cpSync(join(here, 'icons'), join(out, 'icons'), { recursive: true });
cpSync(join(here, '_locales'), join(out, '_locales'), { recursive: true });
console.log(`Built ${manifest.name} ${manifest.version} in ${out}`);
if (process.argv.includes('--store')) {
  const zip = join(here, `hasso-extension-${manifest.version}.zip`);
  rmSync(zip, { force: true });
  // -X: no Mac extra attributes; the manifest at the zip's root, as the stores want.
  execFileSync('zip', ['-r', '-X', '-q', zip, '.', '-x', '.*'], { cwd: out });
  console.log(`Packed ${zip}`);
}
