import { readdirSync, readFileSync } from 'node:fs';

export function readStudioServerSource() {
  const studio = new URL('../../sidecars/studio/', import.meta.url);
  const modules = readdirSync(new URL('server/', studio)).filter(name => name.endsWith('.mjs'));
  return ['main.mjs', ...modules.map(name => 'server/' + name)]
    .map(file => readFileSync(new URL(file, studio), 'utf8'))
    .join('\n');
}
