import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function matchLog(warn, directory = fileURLToPath(new URL('../../../logs/', import.meta.url))) {
  const file = join(directory, new Date().toISOString().replaceAll(':', '-') + '-' + process.pid + '.jsonl');
  let failed = false;
  const write = event => {
    if (failed) return;
    try {
      mkdirSync(directory, { recursive: true });
      appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n');
    } catch {
      failed = true;
      warn();
    }
  };
  write.path = file;
  return write;
}
