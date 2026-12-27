// Keeps the GitHub access key. On a Mac it is in the Keychain, elsewhere in a file that only the user can read.
import { spawn } from 'node:child_process';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SERVICE = 'Curve updates';
const ACCOUNT = 'github';
const NOT_FOUND = 44;

/** @returns {{read:() => Promise<string|null>, write:(key:string|null) => Promise<void>}} */
export function createKeyStore(dataDir, { platform = process.platform } = {}) {
  // The tests use the file, because the Keychain belongs to the real home folder.
  return platform === 'darwin' && process.env.CURVE_KEY_STORE !== 'file' ? keychain() : keyFile(path.join(dataDir, 'github-key'));
}

function keyFile(file) {
  return {
    read: async () => (await readFile(file, 'utf8').catch(() => '')).trim() || null,
    async write(key) {
      if (key === null) return rm(file, { force: true });
      await mkdir(path.dirname(file), { recursive: true });
      const draft = `${file}.${process.pid}.tmp`;
      await writeFile(draft, key, { mode: 0o600 });
      await chmod(draft, 0o600);
      return rename(draft, file);
    },
  };
}

function keychain() {
  return {
    async read() {
      const { code, output } = await security(['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w']);
      if (code !== 0 && code !== NOT_FOUND) throw new Error(`The Keychain did not give the key (${code}).`);
      return output.trim() || null;
    },
    async write(key) {
      if (key === null) {
        const { code } = await security(['delete-generic-password', '-s', SERVICE, '-a', ACCOUNT]);
        if (code !== 0 && code !== NOT_FOUND) throw new Error(`The Keychain did not remove the key (${code}).`);
        return;
      }
      if (!/^\w+$/.test(key)) throw new Error('The key has characters that are not allowed.');
      // The command goes through the input, because other programs can see a program's arguments.
      await security(['-i'], `add-generic-password -U -s "${SERVICE}" -a ${ACCOUNT} -w ${key}\n`);
      if (await this.read() !== key) throw new Error('The Keychain did not keep the key.');
    },
  };
}

function security(args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', args, { stdio: ['pipe', 'pipe', 'ignore'], timeout: 60000 });
    let output = '';
    child.stdout.on('data', (part) => { output += part; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
    child.stdin.end(input);
  });
}
