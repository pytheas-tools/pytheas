#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { analyze } from '../lib/analyze.mjs';

const defaultPort = 4173;
const assets = new Map([
  ['index.html', 'text/html; charset=utf-8'],
  ['style.css', 'text/css; charset=utf-8'],
  ['architecture.js', 'text/javascript; charset=utf-8'],
  ['graph.js', 'text/javascript; charset=utf-8'],
  ['splitters.js', 'text/javascript; charset=utf-8'],
  ['app.js', 'text/javascript; charset=utf-8'],
  ['project.js', 'text/javascript; charset=utf-8'],
]);
const usage = `Pytheas · Revue de code

  pytheas review <sources> [autres-sources …] [--out dossier] [--port 4173] [--exclude dossier …] [--name "Nom du projet"] [--id identifiant] [--zones zones.json]
  pytheas build <sources> [autres-sources …] [--out dist] [--exclude dossier …] [--name "Nom du projet"] [--id identifiant] [--zones zones.json]
  pytheas serve [dossier généré] [--port 4173]

Les dossiers sources sont réunis dans une seule revue.
--exclude peut être répété. Un chemin préfixé par ./ ou ../ est d’abord résolu depuis le dossier courant.
Les autres chemins relatifs partent de l’ancêtre commun des sources.
Le serveur essaie le port suivant si le port demandé est occupé.
Sans --out, review écrit dans dist sur le port 4173, ou dans dist/<port> sur un autre port.

Analyse statique de fichiers JavaScript, TypeScript, Java et HTML.`;

function inside(directory, file) {
  const relative = path.relative(directory, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function canonicalPath(file) {
  try {
    return await realpath(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return path.join(await canonicalPath(path.dirname(file)), path.basename(file));
  }
}

async function writeAsset(file, content) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: 'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function loadZones(file) {
  if (!file) return [];
  const zones = JSON.parse(await readFile(file, 'utf8'));
  const strings = (list) => Array.isArray(list) && list.every((item) => typeof item === 'string' && item.trim());
  if (!Array.isArray(zones) || zones.some((zone) => !zone || typeof zone.name !== 'string' ||
      !zone.name.trim() || !strings(zone.files ?? []) || !strings(zone.entries ?? []) ||
      !(zone.files?.length || zone.entries?.length))) {
    throw new Error('Les zones doivent avoir un nom et au moins un filtre files ou entries.');
  }
  return zones.map((zone) => ({
    name: zone.name.trim(),
    files: (zone.files ?? []).map((name) => name.trim().replace(/\/$/, '')),
    entries: (zone.entries ?? []).map((query) => query.trim().toLocaleLowerCase()),
  }));
}

async function build(sources, values) {
  if (!sources.length) throw new Error('Indique au moins un dossier de sources.');
  const resolved = [...new Set(await Promise.all(sources.map((source) => realpath(source))))];
  for (const source of resolved) {
    if (!(await stat(source)).isDirectory()) throw new Error(`La source doit être un dossier : ${source}`);
  }
  const sourceRoots = resolved.filter((source) => !resolved.some((parent) => parent !== source && inside(parent, source)));
  let root = sourceRoots[0];
  while (sourceRoots.some((source) => !inside(root, source))) root = path.dirname(root);
  const output = await canonicalPath(path.resolve(values.out ?? 'dist'));
  if (sourceRoots.some((source) => inside(output, source))) {
    throw new Error('Le dossier de sortie doit être distinct de la source.');
  }
  const inferred = path.basename(root) === 'src' ? path.basename(path.dirname(root)) : path.basename(root);
  const name = values.name?.trim() || inferred || 'Revue';
  const identity = sourceRoots.length === 1 ? root : JSON.stringify(sourceRoots.toSorted());
  const projectId = values.id?.trim() || createHash('sha256').update(identity).digest('hex').slice(0, 20);
  const isSourceSubfolder = (folder) => sourceRoots.some((source) => folder !== source && inside(source, folder));
  const exclusions = await Promise.all((values.exclude ?? []).map(async (value) => {
    if (/^\.{1,2}[\\/]/.test(value)) {
      const fromCwd = await canonicalPath(path.resolve(value));
      if (isSourceSubfolder(fromCwd)) return fromCwd;
    }
    const folder = await canonicalPath(path.resolve(root, value));
    if (!isSourceSubfolder(folder)) {
      throw new Error(`Exclusion hors d’un sous-dossier des sources : ${value}`);
    }
    return folder;
  }));
  const zones = await loadZones(values.zones);
  const project = analyze(root, name, projectId, output, exclusions, sourceRoots);
  for (const issue of project.diagnostics) console.warn(`Pytheas · Analyse Java partielle · ${issue.file} · ${issue.message}`);
  await mkdir(output, { recursive: true });
  const data = Buffer.from(`window.PYTHEAS_PROJECT = JSON.parse(${JSON.stringify(JSON.stringify({ ...project, zones }))});\n`);
  const generated = new Map();
  for (const asset of assets.keys()) {
    const content = asset === 'project.js' ? data : await readFile(new URL(`../web/${asset}`, import.meta.url));
    await writeAsset(path.join(output, asset), content);
    generated.set(asset, content);
  }
  console.log(`${name} · ${project.files.length} fichiers · ${project.entries.length} points d’entrée`);
  console.log(path.join(output, 'index.html'));
  return generated;
}

function parsePort(portValue) {
  const port = Number(portValue ?? defaultPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port invalide.');
  return port;
}

async function loadFromDirectory(directory) {
  const root = await realpath(directory ?? 'dist');
  await stat(path.join(root, 'index.html'));
  return async (asset) => {
    const file = await realpath(path.join(root, asset));
    if (inside(root, file)) return readFile(file);
  };
}

async function listen(server, firstPort) {
  let port = firstPort;
  while (true) {
    const listening = once(server, 'listening');
    server.listen(port, '127.0.0.1');
    try {
      await listening;
      return server.address().port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || port === 0) throw error;
      port = port === 65535 ? 0 : port + 1;
    }
  }
}

async function serve(firstPort, prepare) {
  let loadAsset;
  const server = createServer(async (request, response) => {
    const pathname = (request.url ?? '/').split('?')[0];
    const asset = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!assets.has(asset) || !['HEAD', 'GET'].includes(request.method)) {
      response.writeHead(404).end();
      return;
    }
    if (!loadAsset) {
      response.writeHead(503, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    try {
      const body = await loadAsset(asset);
      if (!body) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, {
        'Content-Type': assets.get(asset),
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      }).end(request.method === 'HEAD' ? undefined : body);
    } catch {
      response.writeHead(404).end();
    }
  });
  const port = await listen(server, firstPort);
  try {
    loadAsset = await prepare(port);
  } catch (error) {
    server.close();
    throw error;
  }
  console.log(`http://127.0.0.1:${port}/`);
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    console.log(usage);
  } else {
    if (!['review', 'build', 'serve'].includes(command)) throw new Error(usage);
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        ...(command !== 'serve' ? {
          out: { type: 'string' },
          exclude: { type: 'string', multiple: true },
          name: { type: 'string' },
          id: { type: 'string' },
          zones: { type: 'string' },
        } : {}),
        ...(command !== 'build' ? { port: { type: 'string' } } : {}),
      },
    });
    if (values.help) console.log(usage);
    else if (command === 'build') await build(positionals, values);
    else if (command === 'serve') {
      if (positionals.length > 1) throw new Error(usage);
      const port = parsePort(values.port);
      const loadAsset = await loadFromDirectory(positionals[0]);
      await serve(port, () => loadAsset);
    } else {
      await serve(parsePort(values.port), async (port) => {
        const out = values.out ?? (port === defaultPort ? 'dist' : path.join('dist', String(port)));
        const generated = await build(positionals, { ...values, out });
        return (asset) => generated.get(asset);
      });
    }
  }
} catch (error) {
  console.error(`Pytheas · ${error.message}`);
  process.exitCode = 1;
}
