import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChatGPTPlanError } from './chatgpt-plan-errors.mjs';

const helper = fileURLToPath(new URL('../resources/nexusbot/chatgpt-plan-windows.ps1', import.meta.url));
const maxVaultBytes = 4 * 1024 * 1024;

function windows(operation, input) {
  if (process.platform !== 'win32' || !isAbsolute(process.env.SystemRoot ?? '')) {
    throw new ChatGPTPlanError('storage_failed');
  }
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    const child = execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', helper, '-Operation', operation], {
      encoding: 'buffer', maxBuffer: maxVaultBytes, timeout: 15_000, windowsHide: true,
    }, (error, stdout) => {
      if (error) reject(new ChatGPTPlanError(operation === 'open' ? 'sign_in_failed' : 'storage_failed'));
      else resolve(stdout);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// The kernel releases the named pipe if its owner exits. No credentials travel through the pipe.
async function acquire(directory) {
  const id = createHash('sha256').update(directory.toLowerCase()).digest('hex');
  const listener = createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    listener.once('error', error => reject(new ChatGPTPlanError(error.code === 'EADDRINUSE'
      ? 'storage_busy' : 'storage_failed')));
    listener.listen(`\\\\.\\pipe\\nexusbot-chatgpt-${id}`, resolve);
  });
  return () => new Promise(resolve => listener.close(resolve));
}

async function readEncrypted(path) {
  let file;
  try {
    file = await open(path, 'r');
    const { size } = await file.stat();
    if (size < 1 || size > maxVaultBytes) throw new ChatGPTPlanError('storage_failed');
    const encrypted = await file.readFile();
    const clear = await windows('unprotect', encrypted);
    try {
      return JSON.parse(clear.toString('utf8'));
    } finally {
      clear.fill(0);
    }
  } catch (error) {
    if (!file && error.code === 'ENOENT') return undefined;
    throw new ChatGPTPlanError('storage_failed');
  } finally {
    await file?.close().catch(() => {});
  }
}

async function writeEncrypted(path, data) {
  const pending = `${path}.${randomUUID()}.tmp`;
  const clear = Buffer.from(JSON.stringify(data), 'utf8');
  let file;
  try {
    if (clear.length >= maxVaultBytes) throw new ChatGPTPlanError('storage_failed');
    const encrypted = await windows('protect', clear);
    file = await open(pending, 'wx', 0o600);
    await file.writeFile(encrypted);
    await file.sync();
    await file.close();
    await rename(pending, path);
  } catch {
    throw new ChatGPTPlanError('storage_failed');
  } finally {
    clear.fill(0);
    if (file) {
      await file.close().catch(() => {});
      await rm(pending, { force: true }).catch(() => {});
    }
  }
}

export async function withWindowsChatGPTStore(run, {
  directory = isAbsolute(process.env.LOCALAPPDATA ?? '') ? join(process.env.LOCALAPPDATA, 'NexusBot') : undefined,
} = {}) {
  if (process.platform !== 'win32' || typeof directory !== 'string' || !isAbsolute(directory)) {
    throw new ChatGPTPlanError('storage_failed');
  }
  const folder = await (async () => {
    try {
      await mkdir(resolve(directory), { recursive: true });
      return await realpath(directory);
    } catch {
      throw new ChatGPTPlanError('storage_failed');
    }
  })();
  const path = join(folder, 'chatgpt-plan.dpapi');
  const release = await acquire(folder);
  try {
    return await run({ read: () => readEncrypted(path), write: data => writeEncrypted(path, data) });
  } finally {
    await release();
  }
}

export async function openChatGPTBrowser(url) {
  const input = Buffer.from(url.href, 'utf8');
  try {
    await windows('open', input);
  } finally {
    input.fill(0);
  }
}
