import * as cp from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';

async function main(): Promise<void> {
  try {
    const extensionDevelopmentPath = path.resolve(__dirname, '../..');
    const extensionTestsPath = path.resolve(__dirname, './suite/index.js');
    const vscodeExecutablePath = await downloadAndUnzipVSCode('1.85.2');
    const testRoot = path.resolve(extensionDevelopmentPath, '.vscode-test');
    const userDataDir = path.resolve(testRoot, 'user-data');
    const extensionsDir = path.resolve(testRoot, 'extensions');

    await fs.mkdir(userDataDir, { recursive: true });
    await fs.mkdir(extensionsDir, { recursive: true });

    const args = [
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--disable-updates',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
      `--extensionTestsPath=${extensionTestsPath}`,
      `--extensionDevelopmentPath=${extensionDevelopmentPath}`,
      `--extensions-dir=${extensionsDir}`,
      `--user-data-dir=${userDataDir}`,
    ];

    await new Promise<void>((resolve, reject) => {
      const child = cp.spawn(vscodeExecutablePath, args, {
        cwd: path.dirname(vscodeExecutablePath),
        env: process.env,
        stdio: 'inherit',
        shell: false,
      });

      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) {
          resolve();
          return;
        }

        reject(new Error(`VSCode smoke test exited with code ${code ?? 'unknown'}`));
      });
    });
  } catch (error) {
    console.error('Failed to run VSCode smoke tests.');
    console.error(error);
    process.exit(1);
  }
}

void main();
