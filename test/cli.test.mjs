import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const cli = fileURLToPath(new URL('../bin/pytheas.mjs', import.meta.url));

test('CLI excludes the same folder with a working-directory, source-relative or absolute path', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pytheas-cli-exclude-'));
  try {
    for (const dir of ['src/test', 'src/src/test']) {
      const folder = path.join(root, dir);
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, 'example.ts'), 'export const value = true;');
    }
    const output = path.join(root, 'report');
    for (const exclusion of ['./src/test', 'test', path.join(root, 'src/test')]) {
      execFileSync(process.execPath, [cli, 'build', './src', '--exclude', exclusion, '--out', output], { cwd: root });
      const script = await readFile(path.join(output, 'project.js'), 'utf8');
      const window = {};
      runInNewContext(script, { window });
      assert.deepEqual(Array.from(window.PYTHEAS_PROJECT.files, ({ file }) => file), ['src/test/example.ts'], exclusion);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
