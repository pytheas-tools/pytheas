import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { analyze } from '../lib/analyze.mjs';

test('indexes entry points, argument origins and candidate callback links across files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pytheas-test-'));
  const save = (file, content) => writeFile(path.join(root, file), content);
  try {
    await save('index.html', '<script type="module" src="./main.js"></script>');
    await save('decode.ts', 'export function decode(value: string) { return [value]; }');
    const main = `
import { decode } from './decode.js';
declare const socket: { on(event: string, handler: (data: string) => void): void };
class Sink {
  handler: any;
  constructor({ onFrame }: any) { this.handler = onFrame; }
  write(value: string) { this.handler(value); }
}
class Pipeline {
  sink: any;
  constructor({ ...options }: any) { this.sink = new Sink({ ...options }); }
  send(value: string) { this.sink.write(value); }
}
const pipeline = new Pipeline({ onFrame: (value: string) => { document.title = value; } });
socket.on('message', data => {
  for (const event of decode(data)) pipeline.send(event);
});
document.addEventListener('click', () => pipeline.send('test'));`;
    await save('main.ts', main);
    const report = analyze(root, 'Fixture', 'fixture');
    assert.ok(report.dependencies.some((link) => link.from === 'main.ts' && link.to === 'decode.ts' &&
      link.kind === 'Import' && !link.typeOnly));
    assert.ok(report.dependencies.some((link) => link.from === 'index.html' && link.to === 'main.ts' &&
      link.kind === 'Script HTML'));
    const locate = (label) => report.nodes.find((node) => node.label === label);
    const ws = report.entries.find((entry) => entry.label === 'message · socket');
    assert.ok(ws);
    assert.ok(report.entries.some((entry) => entry.kind === 'DOM' && entry.label === 'click · document'));
    assert.ok(report.edges.some((edge) => edge.kind === 'module' && edge.to === locate('main.ts').id));
    const edges = report.edges.filter((edge) => edge.from === ws.target);
    assert.ok(edges.some((edge) => edge.kind === 'call' && edge.to === locate('decode').id));
    const send = edges.find((edge) => edge.to === locate('send').id);
    assert.deepEqual(send.args, ['event']);
    assert.deepEqual(send.evidence.map((step) => step.expression), ['data', 'event ← decode(data)']);
    assert.ok(report.edges.some((edge) => edge.from === locate('send').id && edge.kind === 'candidate' && edge.to === locate('write').id));
    assert.ok(report.edges.some((edge) => edge.from === locate('write').id && edge.kind === 'candidate' && edge.to === locate('onFrame').id));
    assert.ok(report.edges.some((edge) => edge.from === locate('onFrame').id && edge.kind === 'write' && edge.label === 'document.title'));
    await save('main.ts', '\n' + main.replace("pipeline.send('test')", "pipeline.send('different')"));
    const next = analyze(root, 'Fixture', 'fixture');
    assert.equal(next.entries.find((entry) => entry.label === ws.label).id, ws.id);
    const click = report.nodes.find((node) => node.label === 'addEventListener « click »');
    assert.notEqual(next.nodes.find((node) => node.id === click.id).fingerprint, click.fingerprint);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('excludes entire subtrees even when an indexed file imports from them', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pytheas-exclusions-'));
  try {
    for (const folder of ['fixtures', 'fixtures-extra']) {
      await mkdir(path.join(root, folder));
      await writeFile(path.join(root, folder, 'source.ts'), 'export function read() {}');
    }
    await writeFile(path.join(root, 'index.ts'), "import { read } from './fixtures/source.js'; read();");
    const report = analyze(root, 'Fixture', 'fixture', undefined, [path.join(root, 'fixtures')]);
    assert.deepEqual(report.files.map(({ file }) => file).sort(), ['fixtures-extra/source.ts', 'index.ts']);
    assert.deepEqual(report.dependencies, []);
    assert.equal(report.edges.find(({ label }) => label === 'read').to, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('joins separate source roots and resolves application-specific aliases', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pytheas-multiple-sources-'));
  const save = (file, content) => writeFile(path.join(root, file), content);
  const json = (file, content) => save(file, JSON.stringify(content));
  try {
    const folders = ['src', 'src-common', 'src-settings-tool'].map((folder) => path.join(root, folder));
    await Promise.all(folders.map((folder) => mkdir(folder)));
    await json('tsconfig.json', { compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', baseUrl: '.', paths: { '@common/*': ['src-common/*'] } } });
    await json('angular.json', { projects: {
      app: { sourceRoot: 'src', architect: { build: { options: { tsConfig: 'tsconfig.app.json' } } } },
      settings: { sourceRoot: 'src-settings-tool', architect: { build: { options: { tsConfig: 'tsconfig.settings.json' } } } },
    } });
    const script = "import { read } from '@common/shared'; import { load } from '@env'; read(); load();";
    for (const [source, config] of [['src', 'app'], ['src-settings-tool', 'settings']]) {
      await json(`tsconfig.${config}.json`, {
        extends: './tsconfig.json',
        compilerOptions: { paths: { '@common/*': ['src-common/*'], '@env': [`${source}/env`] } },
      });
      await save(`${source}/main.ts`, script);
      await save(`${source}/env.ts`, 'export function load() {}');
      await save(`${source}/index.html`, '<script type="module" src="/main.ts"></script>');
    }
    await save('src-common/shared.ts', 'export function read() {}');
    await save('outside.ts', 'export const ignored = true;');
    const report = analyze(root, 'Fixture', 'fixture', undefined, [], folders);
    assert.equal(report.files.length, 7);
    for (const source of ['src', 'src-settings-tool']) {
      const dependencies = report.dependencies.filter((link) => link.from.startsWith(source + '/'));
      assert.deepEqual(dependencies.map((link) => link.to).sort(),
        ['src-common/shared.ts', `${source}/env.ts`, `${source}/main.ts`].sort());
      const load = report.nodes.find((node) => node.file === `${source}/env.ts` && node.label === 'load');
      assert.ok(report.edges.some((edge) => edge.file === `${source}/main.ts` && edge.to === load.id));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
