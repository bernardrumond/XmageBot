import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../../catalog/NexusCards.java', import.meta.url));

export async function nexusCards(rows) {
  const base = join(process.env.LOCALAPPDATA, 'today.xmage.nexus', 'components');
  const versions = (await readdir(base)).filter(v => /^\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  const version = versions[0];
  const proxy = join(base, version, 'proxy');
  const jar = (await readdir(proxy)).find(name => /^mage-proxy-[\d.]+\.jar$/.test(name));
  const cwd = await mkdtemp(join(tmpdir(), 'nexus-cards-'));
  try {
    const output = await new Promise((resolve, reject) => {
      const child = execFile('java', ['-Dfile.encoding=UTF-8', '-cp', join(proxy, jar), source],
        { cwd, windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024 },
        (error, stdout) => error ? reject(error) : resolve(stdout));
      child.stdin.on('error', reject);
      child.stdin.end(JSON.stringify(rows));
    });
    const faces = JSON.parse(output.split('NEXUS_JSON=').at(-1).split('\n')[0]);
    if (faces.length !== rows.length) throw new Error('Catálogo incompleto.');
    return { version, faces };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
