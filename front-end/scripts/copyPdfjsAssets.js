// The book reader loads these files by URL, so they must be served as they are.
import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../node_modules/pdfjs-dist/', import.meta.url));
const target = fileURLToPath(new URL('../public/pdfjs/', import.meta.url));

rmSync(target, { recursive: true, force: true });
for (const folder of ['cmaps', 'iccs', 'standard_fonts', 'wasm']) {
  cpSync(`${source}${folder}`, `${target}${folder}`, { recursive: true });
}
