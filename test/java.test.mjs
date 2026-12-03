import { strict as assert } from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { analyze } from '../lib/analyze.mjs';

test('indexes standalone Java, typed calls, local arguments and Spring routes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pytheas-java-test-'));
  try {
    await writeFile(path.join(root, 'Worker.java'), `
package jobs;
public class Worker {
  public Worker() {}
  public String run(String name) { return name; }
}`);
    await writeFile(path.join(root, 'Launcher.java'), `
package ui;
import jobs.Worker;
@RequestMapping("/jobs")
public class Launcher {
  private final Worker worker = new Worker();
  public static void main(String[] args) {
    Worker worker = new Worker();
    worker.run(args[0]);
  }
  @GetMapping(path = "/run")
  public String get(String name) {
    // Normalize the input before dispatch.
    String input = name.trim();
    return this.worker.run(input);
  }
}`);
    const report = analyze(root, 'Fixture Java', 'java-fixture');
    assert.deepEqual(report.diagnostics, []);
    assert.ok(report.dependencies.some((link) =>
      link.from === 'Launcher.java' && link.to === 'Worker.java' && link.specifier === 'jobs.Worker'));
    const main = report.entries.find((entry) => entry.label === 'Launcher.main');
    const route = report.entries.find((entry) => entry.label === 'GET /jobs/run');
    assert.equal(main?.kind, 'Démarrage');
    assert.equal(route?.kind, 'HTTP');
    const worker = report.nodes.find((node) => node.kind === 'Méthode' && node.file === 'Worker.java' && node.label === 'run');
    assert.ok(report.edges.some((edge) => edge.from === main.target && edge.to === worker.id && edge.kind === 'call'));
    const call = report.edges.find((edge) => edge.from === route.target && edge.to === worker.id);
    assert.equal(call?.kind, 'call');
    assert.deepEqual(call.args, ['input']);
    assert.deepEqual(call.evidence.map(({ expression }) => expression), ['input ← name.trim()']);
    assert.ok(report.files.find(({ file }) => file === 'Launcher.java').syntax.includes('comment'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
