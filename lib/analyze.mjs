import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { parse } from 'parse5';
import { markupHighlight, sourceHighlighter } from './syntax.mjs';
import { collectDependencies } from './dependencies.mjs';
import { createModuleResolver, readCompilerOptions } from './module-resolution.mjs';
import { analyzeJava } from './java.mjs';

const codeExtension = /\.[cm]?[jt]sx?$/i;
const javaExtension = /\.java$/i;
const htmlExtension = /\.html?$/i;
const excluded = new Set(['node_modules', 'dist', 'build', 'coverage', 'vendor']);
const slash = (value) => value.split(path.sep).join('/');
const hash = (value) => createHash('sha256').update(value).digest('hex').slice(0, 20);

function walk(directory, output, ignore) {
  return readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const file = path.join(directory, entry.name);
      if (entry.name.startsWith('.') || excluded.has(entry.name) || ignore(file)) return [];
      if (entry.isDirectory()) return file === output ? [] : walk(file, output, ignore);
      return entry.isFile() && (codeExtension.test(file) || javaExtension.test(file) || htmlExtension.test(file)) ? [file] : [];
    });
}

const isFunction = (node) => ts.isFunctionLike(node) && Boolean(node.body);
const literal = (node) => node && ts.isStringLiteralLike(node) ? node.text : '';
const textOf = (node) => node?.getText().replace(/\s+/g, ' ').trim() ?? '';
const nameOf = (node) => node?.name?.getText() ?? '';
const snippet = (node) => {
  const value = textOf(node);
  return value.length > 220 ? value.slice(0, 219) + '…' : value;
};
const unwrap = (node) => {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node))) {
    node = node.expression;
  }
  return node;
};

function each(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => each(child, visit));
}

function inlineName(node) {
  let parent = node.parent;
  while (ts.isConditionalExpression(parent) || ts.isParenthesizedExpression(parent)) parent = parent.parent;
  if (nameOf(parent)) return nameOf(parent);
  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    const callee = parent.expression;
    const method = nameOf(callee) || textOf(callee);
    const event = literal(parent.arguments?.[0]);
    return event ? `${method} « ${event} »` : `${method} · callback ${parent.arguments?.indexOf(node) + 1}`;
  }
  if (ts.isBinaryExpression(parent)) return textOf(parent.left);
  return 'Fonction anonyme';
}

function routeLabel(expression) {
  let method = '';
  let route = '';
  let alternatives = false;
  each(expression, (part) => {
    if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.BarBarToken) alternatives = true;
    if (ts.isBinaryExpression(part) &&
        [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken].includes(part.operatorToken.kind)) {
      const right = literal(part.right);
      if (right.startsWith('/')) route ||= right;
      if (/\.method$/.test(textOf(part.left)) && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(right)) method = right;
    }
    if (ts.isCallExpression(part) && /\.startsWith$/.test(textOf(part.expression))) {
      const prefix = literal(part.arguments[0]);
      if (prefix.startsWith('/')) route ||= `${prefix}*`;
    }
  });
  return route && method && !alternatives ? `${method} ${route}` : '';
}

export function analyze(root, name, projectId, output, exclusions = [], sourceRoots = [root]) {
  const ignore = (file) => exclusions.some((folder) => file === folder || file.startsWith(folder + path.sep));
  const paths = sourceRoots.flatMap((source) => walk(source, output, ignore));
  const scope = new Set(paths.filter((file) => codeExtension.test(file)));
  const javaPaths = paths.filter((file) => javaExtension.test(file));
  if (!scope.size && !javaPaths.length) throw new Error('Aucun fichier JavaScript, TypeScript ou Java dans les sources.');
  const configPath = ts.findConfigFile(root, ts.sys.fileExists);
  const configuredOptions = readCompilerOptions(configPath);
  const options = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.NodeNext,
    ...configuredOptions,
    allowJs: true,
    noEmit: true,
  };
  if (options.moduleResolution === ts.ModuleResolutionKind.Bundler && !configuredOptions?.module) {
    options.module = ts.ModuleKind.ESNext;
  }
  const host = ts.createCompilerHost(options);
  if (exclusions.length) {
    const { getSourceFile, fileExists, readFile, directoryExists } = host;
    host.getSourceFile = (file, ...args) => ignore(file) ? undefined : getSourceFile(file, ...args);
    host.fileExists = (file) => !ignore(file) && fileExists(file);
    host.readFile = (file) => ignore(file) ? undefined : readFile(file);
    host.directoryExists = (folder) => !ignore(folder) && directoryExists(folder);
  }
  const resolveModule = createModuleResolver(root, configPath, options, host);
  const program = ts.createProgram([...scope], options, host);
  const checker = program.getTypeChecker();
  const sources = program.getSourceFiles().filter((file) => scope.has(file.fileName));
  const entries = [];
  const nodes = [];
  const edges = [];
  const files = [];
  const symbols = new Map();
  const byId = new Map();
  const owners = new Map();
  const modules = new Map();
  const configured = new Map();
  const fieldValues = new Map();
  const constructorInputs = new Map();
  const constructorCalls = new Map();
  const events = new Map();
  const dispatches = [];
  const ids = new Map();
  const relative = (file) => slash(path.relative(root, file));
  const dependencies = collectDependencies(sources, resolveModule, relative);
  const line = (source, offset) => source.getLineAndCharacterOfPosition(offset).line + 1;

  function addNode(file, parent, kind, label, start, end, source, params = []) {
    const key = JSON.stringify([parent || file, kind, label]);
    const ordinal = (ids.get(key) ?? 0) + 1;
    ids.set(key, ordinal);
    const id = hash(JSON.stringify([key, ordinal]));
    const node = { id, file, parent, kind, label, start, end, params, fingerprint: hash(source) };
    nodes.push(node);
    byId.set(id, node);
    return id;
  }

  function addEdge(from, to, kind, label, location, args = [], evidence = []) {
    edges.push({ from, to, kind, label, ...location, args, evidence });
  }

  function addEntry(target, kind, label, location) {
    const id = hash(JSON.stringify([target, kind, label]));
    if (!entries.some((entry) => entry.id === id)) entries.push({ id, target, kind, label, ...location });
  }

  const highlighter = sourceHighlighter(sources, root, options);
  for (const source of sources) {
    const file = relative(source.fileName);
    const id = addNode(file, null, 'Fichier', file, 1, line(source, source.end), source.text);
    files.push({ file, text: source.text, id, syntax: highlighter.classify(source) });
    modules.set(file, id);
    function declare(node, owner) {
      let next = owner;
      const isClass = ts.isClassDeclaration(node) || ts.isClassExpression(node);
      const route = ts.isIfStatement(node) && routeLabel(node.expression);
      if (isClass || isFunction(node) || route) {
        const kind = isClass ? 'Classe' : route ? 'Route' : ts.isConstructorDeclaration(node) ? 'Constructeur' :
          ts.isMethodDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node) ? 'Méthode' : 'Fonction';
        const label = route || nameOf(node) || (kind === 'Constructeur' ? 'constructor' : inlineName(node));
        const start = node.getStart(source);
        const params = isFunction(node) ? node.parameters.map((param) => textOf(param.name)) : [];
        next = addNode(file, owner, kind, label, line(source, start), line(source, node.end), node.getText(source), params);
        symbols.set(node, next);
        if (route) addEntry(next, 'HTTP', label, { file, line: line(source, start) });
      }
      owners.set(node, next);
      ts.forEachChild(node, (child) => declare(child, next));
    }
    declare(source, id);
  }
  highlighter.dispose();

  function resolve(node, seen = new Set()) {
    node = unwrap(node);
    if (!node || seen.has(node)) return null;
    seen.add(node);
    if (symbols.has(node)) return symbols.get(node);
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    for (const declaration of symbol?.declarations ?? []) {
      if (symbols.has(declaration)) return symbols.get(declaration);
      if (ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration) ||
          ts.isPropertyAssignment(declaration)) {
        const target = resolve(declaration.initializer, seen);
        if (target) return target;
      }
    }
    return null;
  }

  function propertyKeys(symbol) {
    return (symbol?.declarations ?? []).map((decl) => `${decl.getSourceFile().fileName}:${decl.pos}`);
  }

  function record(map, key, value) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(value);
  }

  function assignment(node) {
    return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  }

  for (const source of sources) {
    each(source, (node) => {
      if (!ts.isConstructorDeclaration(node) || !node.body) return;
      const owner = symbols.get(node.parent);
      if (!owner) return;
      each(node.body, (part) => {
        if (!assignment(part) || owners.get(part) !== symbols.get(node) ||
            !ts.isPropertyAccessExpression(part.left) || part.left.expression.kind !== ts.SyntaxKind.ThisKeyword) return;
        const keys = propertyKeys(checker.getSymbolAtLocation(part.left));
        if (!keys.length) return;
        const value = unwrap(part.right);
        const values = ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ?
          [unwrap(value.left), unwrap(value.right)] : [value];
        for (const expression of values) {
          for (const key of keys) record(fieldValues, key, expression);
          if (!ts.isIdentifier(expression)) continue;
          for (const decl of checker.getSymbolAtLocation(expression)?.declarations ?? []) {
            if (!ts.isBindingElement(decl) || !ts.isObjectBindingPattern(decl.parent) ||
                !ts.isParameter(decl.parent.parent)) continue;
            const index = node.parameters.indexOf(decl.parent.parent);
            if (index >= 0) record(constructorInputs, owner, { index, name: textOf(decl.propertyName ?? decl.name), keys });
          }
        }
      });
    });
  }

  for (const source of sources) {
    each(source, (node) => {
      if (!ts.isNewExpression(node)) return;
      const target = resolve(node.expression);
      if (target) record(constructorCalls, target, node);
    });
  }

  function possibleValues(node) {
    node = unwrap(node);
    if (ts.isConditionalExpression(node)) return [...possibleValues(node.whenTrue), ...possibleValues(node.whenFalse)];
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      return [...possibleValues(node.left), ...possibleValues(node.right)];
    }
    return [node];
  }

  function argumentValues(binding, name, seen) {
    if (!ts.isBindingElement(binding) || !ts.isObjectBindingPattern(binding.parent)) return [];
    const parameter = binding.parent.parent;
    if (!ts.isParameter(parameter) || !ts.isConstructorDeclaration(parameter.parent)) return [];
    const constructor = parameter.parent;
    const index = constructor.parameters.indexOf(parameter);
    const calls = constructorCalls.get(symbols.get(constructor.parent)) ?? [];
    return [...calls].flatMap((call) => objectValues(call.arguments?.[index], name, seen));
  }

  function memberValues(member, seen = new Set()) {
    if (ts.isShorthandPropertyAssignment(member)) {
      const symbol = checker.getShorthandAssignmentValueSymbol(member);
      return (symbol?.declarations ?? []).flatMap((decl) => {
        const values = decl.initializer ? possibleValues(decl.initializer) : [];
        return [...values, ...argumentValues(decl, textOf(decl.propertyName ?? decl.name), seen)];
      });
    }
    return ts.isPropertyAssignment(member) ? possibleValues(member.initializer) : isFunction(member) ? [member] : [];
  }

  function objectValues(object, name, seen = new Set()) {
    object = unwrap(object);
    if (!object || seen.has(object)) return [];
    const branch = new Set(seen).add(object);
    if (ts.isObjectLiteralExpression(object)) {
      const values = [];
      for (const member of [...object.properties].reverse()) {
        if (ts.isSpreadAssignment(member)) {
          values.push(...objectValues(member.expression, name, branch));
        } else if (nameOf(member).replace(/^['"]|['"]$/g, '') === name) {
          return [...values, ...memberValues(member, branch)];
        }
      }
      return values;
    }
    if (!ts.isIdentifier(object)) return [];
    return (checker.getSymbolAtLocation(object)?.declarations ?? []).flatMap((decl) => {
      if (ts.isVariableDeclaration(decl)) return objectValues(decl.initializer, name, branch);
      if (ts.isBindingElement(decl) && decl.dotDotDotToken &&
          !decl.parent.elements.some((item) => item !== decl && textOf(item.propertyName ?? item.name) === name)) {
        return argumentValues(decl, name, branch);
      }
      return [];
    });
  }

  for (const source of sources) {
    each(source, (node) => {
      if (!ts.isObjectLiteralExpression(node)) return;
      const type = checker.getContextualType(node);
      for (const member of node.properties) {
        const name = nameOf(member).replace(/^['"]|['"]$/g, '');
        for (const value of memberValues(member)) {
          const target = resolve(value);
          if (!target) continue;
          for (const key of propertyKeys(type?.getProperty(name))) record(configured, key, target);
        }
      }
    });
  }
  for (const [target, calls] of constructorCalls) {
    for (const call of calls) {
      for (const binding of constructorInputs.get(target) ?? []) {
        for (const value of objectValues(call.arguments?.[binding.index], binding.name)) {
          for (const key of binding.keys) record(fieldValues, key, value);
        }
      }
    }
  }

  function inferredCalls(callee) {
    const keys = propertyKeys(checker.getSymbolAtLocation(callee));
    const targets = new Set(keys.flatMap((key) => [...(configured.get(key) ?? [])]));
    for (const key of keys) {
      for (const value of fieldValues.get(key) ?? []) {
        const target = resolve(value);
        if (target) targets.add(target);
      }
    }
    if (ts.isPropertyAccessExpression(callee)) {
      for (const key of propertyKeys(checker.getSymbolAtLocation(callee.expression))) {
        for (const value of fieldValues.get(key) ?? []) {
          if (ts.isNewExpression(value)) {
            const target = resolve(value.expression);
            for (const node of nodes) {
              if (node.parent === target && node.kind === 'Méthode' && node.label === callee.name.text) targets.add(node.id);
            }
          }
        }
      }
    }
    return targets;
  }

  function expressionEvidence(expressions, owner, call) {
    const evidence = new Map();
    const seen = new Set();
    function inspect(part) {
      if (part !== call && isFunction(part)) return;
      if (ts.isIdentifier(part) && (!ts.isPropertyAccessExpression(part.parent) || part.parent.name !== part)) {
        const symbol = checker.getSymbolAtLocation(part);
        for (const declaration of symbol?.declarations ?? []) {
          if (seen.has(declaration) || owners.get(declaration) !== owner ||
              declaration.getStart() >= call.getStart()) continue;
          seen.add(declaration);
          if (ts.isParameter(declaration)) {
            evidence.set(declaration, { expression: textOf(declaration.name), line: line(declaration.getSourceFile(), declaration.getStart()), kind: 'Paramètre' });
          }
          if (ts.isVariableDeclaration(declaration)) {
            const parent = declaration.parent.parent;
            const source = ts.isForOfStatement(parent) ? parent.expression : declaration.initializer;
            if (source) {
              evidence.set(declaration, { expression: `${textOf(declaration.name)} ← ${snippet(source)}`, line: line(declaration.getSourceFile(), declaration.getStart()), kind: ts.isForOfStatement(parent) ? 'Itération' : 'Initialisation' });
              inspect(source);
            }
          }
        }
      }
      ts.forEachChild(part, inspect);
    }
    for (const expression of expressions) inspect(expression);
    return [...evidence.values()].sort((a, b) => a.line - b.line);
  }

  for (const source of sources) {
    const file = relative(source.fileName);
    const location = (node) => ({ file, line: line(source, node.getStart(source)) });
    each(source, (node) => {
      const from = owners.get(node);
      if (ts.isIfStatement(node) && symbols.has(node)) {
        addEdge(byId.get(from).parent, from, 'branch', textOf(node.expression), location(node));
      }
      if (assignment(node)) {
        const attr = nameOf(node.left);
        if (/^on(?:message|click|input|change|submit|keydown|load)$/.test(attr)) {
          const target = resolve(node.right);
          if (target) {
            addEntry(target, attr === 'onmessage' ? 'Message' : 'DOM', textOf(node.left), location(node));
            addEdge(from, target, 'registration', textOf(node.left), location(node));
            return;
          }
        }
        if (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) {
          addEdge(from, null, 'write', snippet(node.left), location(node), [snippet(node.right)], expressionEvidence([node.right], from, node));
        }
      }
      if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
      const callee = unwrap(node.expression);
      const method = nameOf(callee) || textOf(callee);
      const receiver = ts.isPropertyAccessExpression(callee) ? textOf(callee.expression) : '';
      const args = [...(node.arguments ?? [])];
      const shownArgs = args.map(snippet);
      const event = literal(args[0]);
      const router = /^(get|post|put|patch|delete|head|options|all)$/.test(method) && event.startsWith('/');
      const listener = /^(addEventListener|on|once|addListener)$/.test(method) && event;
      if (listener || router || method === 'createServer') {
        const callback = resolve(listener ? args[1] : args.at(-1));
        if (callback) {
          const kind = router || method === 'createServer' ? 'HTTP' : method === 'addEventListener' ? 'DOM' : 'Événement';
          const label = router ? `${method.toUpperCase()} ${event}` : listener ? `${event} · ${receiver || method}` : 'Requête HTTP';
          addEntry(callback, kind, label, location(node));
          addEdge(from, callback, 'registration', label, location(node));
          if (method === 'addEventListener') {
            if (!events.has(event)) events.set(event, []);
            events.get(event).push({ target: callback, receiver });
          }
          return;
        }
      }
      const target = resolve(callee);
      const candidates = target ? new Set() : inferredCalls(callee);
      const evidence = expressionEvidence(receiver ? [callee.expression, ...args] : args, from, node);
      const label = snippet(callee);
      if (target) addEdge(from, target, 'call', label, location(node), shownArgs, evidence);
      else if (candidates.size) {
        for (const candidate of candidates) addEdge(from, candidate, 'candidate', label, location(node), shownArgs, evidence);
      } else {
        const declarations = checker.getSymbolAtLocation(callee)?.declarations ?? [];
        const external = declarations.some((decl) => !scope.has(decl.getSourceFile().fileName));
        addEdge(from, null, external ? 'external' : 'unresolved', label, location(node), shownArgs, evidence);
      }
      for (const arg of args) {
        function connectCallback(value, property = '') {
          for (const possible of possibleValues(value)) {
            if (isFunction(possible)) {
              const suffix = property ? ` · ${property}` : '';
              addEdge(from, symbols.get(possible), 'candidate', `Callback transmis à ${label}${suffix}`, location(node));
            } else if (ts.isObjectLiteralExpression(possible)) {
              for (const member of possible.properties) {
                if (ts.isPropertyAssignment(member)) connectCallback(member.initializer, nameOf(member));
              }
            }
          }
        }
        connectCallback(arg);
      }
      if (method === 'dispatchEvent' && args[0] && ts.isNewExpression(args[0])) {
        const eventName = literal(args[0].arguments?.[0]);
        if (eventName) dispatches.push({ from, receiver, eventName, location: location(node), args: shownArgs, evidence });
      }
    });
  }

  for (const dispatch of dispatches) {
    for (const listener of events.get(dispatch.eventName) ?? []) {
      if (listener.receiver !== dispatch.receiver) continue;
      addEdge(dispatch.from, listener.target, 'candidate', `Événement « ${dispatch.eventName} »`, dispatch.location, dispatch.args, dispatch.evidence);
    }
  }

  const diagnostics = analyzeJava(javaPaths, { relative, addNode, addEntry, addEdge, files, dependencies });
  for (const absolute of paths.filter((file) => htmlExtension.test(file))) {
    const file = relative(absolute);
    const text = readFileSync(absolute, 'utf8');
    const id = addNode(file, null, 'Écran', file, 1, text.split('\n').length, text);
    const document = parse(text, { sourceCodeLocationInfo: true });
    files.push({ file, text, id, syntax: markupHighlight(text, document) });
    addEntry(id, 'Écran', file, { file, line: 1 });
    function scan(element) {
      const src = element.tagName === 'script' && element.attrs.find((attribute) => attribute.name === 'src')?.value;
      if (src && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(src)) {
        const clean = src.split(/[?#]/)[0];
        const source = sourceRoots.find((folder) => absolute.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep)) ?? root;
        const candidates = clean.startsWith('/')
          ? [relative(path.join(source, clean.slice(1))), clean.slice(1)]
          : [path.posix.normalize(path.posix.join(path.posix.dirname(file), clean))];
        const target = candidates.map((candidate) => modules.get(candidate) || modules.get(candidate.replace(/\.js$/, '.ts'))).find(Boolean);
        if (target) {
          const line = element.sourceCodeLocation.startLine;
          addEdge(id, target, 'module', src, { file, line });
          dependencies.push({ from: file, to: byId.get(target).file, kind: 'Script HTML', typeOnly: false, specifier: src, line });
        }
      }
      for (const child of element.childNodes ?? []) scan(child);
    }
    scan(document);
  }

  const preferred = (entry) => entry.kind === 'Événement' && /^message · (?:socket|ws)/i.test(entry.label) ? 0 :
    entry.kind === 'Écran' && !entry.file.includes('/templates/') && !entry.file.startsWith('templates/') ? 1 :
    entry.kind === 'HTTP' ? 2 : 3;
  const resolvedSteps = new Set(edges.filter((edge) => edge.to && edge.kind !== 'registration').map((edge) => edge.from));
  entries.sort((a, b) => preferred(a) - preferred(b) ||
    Number(resolvedSteps.has(b.target)) - Number(resolvedSteps.has(a.target)) ||
    a.file.localeCompare(b.file) || a.line - b.line);
  return { version: 1, name, projectId, files, nodes, entries, edges, dependencies, diagnostics };
}
