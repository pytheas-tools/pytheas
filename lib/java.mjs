import { readFileSync } from 'node:fs';
import { lexAndParse } from 'java-parser';

const typeDeclarations = new Map([
  ['normalClassDeclaration', 'Classe'], ['recordDeclaration', 'Record'],
  ['normalInterfaceDeclaration', 'Interface'], ['enumDeclaration', 'Enum'],
  ['annotationInterfaceDeclaration', 'Annotation'],
]);
const methodDeclarations = new Set([
  'methodDeclaration', 'interfaceMethodDeclaration', 'constructorDeclaration', 'compactConstructorDeclaration',
]);
const mappingVerbs = new Map([
  ['GetMapping', 'GET'], ['PostMapping', 'POST'], ['PutMapping', 'PUT'],
  ['PatchMapping', 'PATCH'], ['DeleteMapping', 'DELETE'],
]);
const javaWords = new Set((
  'abstract assert boolean break byte case catch char class const continue default do double else enum extends ' +
  'final finally float for goto if implements import instanceof int interface long native new package private ' +
  'protected public return short static strictfp super switch synchronized this throw throws transient try void ' +
  'volatile while record sealed permits non-sealed var yield true false null module requires exports opens uses provides'
).split(' '));
const initial = (node, key) => node?.children?.[key]?.[0];
const children = (node) => Object.values(node?.children ?? {}).flat();
const simpleName = (name) => name.split('.').at(-1);
const qualifiedText = (text) => text.replace(/\s+/gu, '');
const shortened = (text) => text.replace(/\s+/gu, ' ').trim().slice(0, 220);

function identifier(node) {
  return initial(node, 'Identifier')?.image ?? '';
}

function javaSyntax(text, tokens) {
  const syntax = [];
  let end = 0;
  let annotation = false;
  function comments(stop) {
    const gap = text.slice(end, stop);
    for (const match of gap.matchAll(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g)) {
      syntax.push(end + match.index, match[0].length, 'comment');
    }
  }
  for (const token of tokens) {
    comments(token.startOffset);
    const name = token.tokenType.name;
    const color = annotation || name === 'At' ? 'attribute' :
      /^(String|Char|TextBlock)/.test(name) ? 'string' :
      /(Integer|Float|Double).*Literal/.test(name) ? 'number' :
      javaWords.has(token.image) ? 'keyword' :
      name === 'Identifier' && /^[A-Z]/.test(token.image) ? 'type' : '';
    if (color) syntax.push(token.startOffset, token.image.length, color);
    annotation = name === 'At';
    end = token.endOffset + 1;
  }
  comments(text.length);
  return syntax;
}

function readJava(text) {
  const { cst, tokens } = lexAndParse(text);
  const read = (node) => node ? text.slice(node.location.startOffset, node.location.endOffset + 1) : '';
  const types = [];
  const imports = [];
  const references = [];
  let packageName = '';
  const annotations = (node) => children(node).flatMap((modifier) =>
    (modifier.children?.annotation ?? []).map((annotation) => {
      const pairs = initial(annotation, 'elementValuePairList')?.children.elementValuePair ?? [];
      const path = pairs.find((pair) => ['path', 'value'].includes(identifier(pair)));
      const method = pairs.find((pair) => identifier(pair) === 'method');
      const pathNode = path ? initial(path, 'elementValue') : initial(annotation, 'elementValue');
      const rawPath = read(pathNode).trim();
      const matches = rawPath.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
      const paths = !pathNode ? [''] : /^[\s{},"]/.test(rawPath) &&
        !rawPath.replace(/"(?:[^"\\]|\\.)*"/g, '').replace(/[\s{},]/g, '') ? matches.map((s) => s.slice(1, -1)) : [];
      return {
        name: simpleName(qualifiedText(read(initial(annotation, 'typeName')))),
        paths, methods: [...read(method).matchAll(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)\b/g)].map((match) => match[1]),
        line: annotation.location.startLine,
      };
    }));
  const parameter = (node) => {
    const declaration = initial(node, 'variableParaRegularParameter') ?? initial(node, 'variableArityParameter');
    const declarator = initial(declaration, 'variableDeclaratorId');
    const name = identifier(declarator ?? declaration);
    const type = read(initial(declaration, 'unannType')) + read(initial(declarator, 'dims'));
    return { name, type, variadic: declaration?.name === 'variableArityParameter' };
  };
  function bind(node, bindings) {
    const declared = read(initial(node, 'unannType') ?? initial(node, 'localVariableType'));
    for (const item of initial(node, 'variableDeclaratorList')?.children.variableDeclarator ?? []) {
      const name = identifier(initial(item, 'variableDeclaratorId'));
      const initializer = initial(item, 'variableInitializer');
      const type = declared === 'var' ? /^\s*new\s+([\w.$]+)/u.exec(read(initializer))?.[1] : declared;
      if (name && type) bindings.set(name, bindings.has(name) && bindings.get(name)?.type !== type ? null :
        { type, initializer: initializer && shortened(read(initializer)), line: item.location.startLine });
    }
  }
  function visit(node, parent, owner, method) {
    if (!node.name) return;
    if (node.name === 'packageDeclaration') {
      packageName = (node.children.Identifier ?? []).map((item) => item.image).join('.');
    } else if (node.name === 'importDeclaration') {
      const name = qualifiedText(read(initial(node, 'packageOrTypeName')));
      if (name) imports.push({ name, wildcard: Boolean(node.children.Star), static: Boolean(node.children.Static), line: node.location.startLine });
    }

    if (typeDeclarations.has(node.name)) {
      const name = identifier(initial(node, 'typeIdentifier'));
      if (name) {
        const declaration = /^(class|interface)Declaration$/.test(parent?.name ?? '') ? parent : node;
        const qualified = [owner?.qualified || packageName, name].filter(Boolean).join('.');
        owner = {
          name, qualified, kind: typeDeclarations.get(node.name), parent: owner,
          location: declaration.location, annotations: annotations(declaration), methods: [], fields: new Map(),
        };
        types.push(owner);
        method = undefined;
      }
    } else if (owner && methodDeclarations.has(node.name)) {
      const constructor = /constructor/i.test(node.name);
      const declarator = constructor ? initial(node, 'constructorDeclarator') :
        initial(initial(node, 'methodHeader'), 'methodDeclarator');
      const name = constructor ? owner.name : identifier(declarator);
      if (name) {
        const params = (initial(declarator, 'formalParameterList')?.children.formalParameter ?? []).map(parameter);
        method = {
          name, kind: constructor ? 'Constructeur' : 'Méthode', location: node.location,
          params, calls: [], annotations: annotations(node), bindings: new Map(params.map((param) => [param.name, param])),
          main: name === 'main' && read(initial(initial(node, 'methodHeader'), 'result')) === 'void' &&
            (node.children.methodModifier ?? []).some((modifier) => modifier.children.Static),
        };
        owner.methods.push(method);
      }
    }

    if (owner && node.name === 'fieldDeclaration') bind(node, owner.fields);
    if (method && node.name === 'localVariableDeclaration') bind(node, method.bindings);
    if (node.name === 'classType' || node.name === 'unannType') {
      references.push({ name: read(node), line: node.location.startLine });
    }
    if (method && node.name === 'primary') {
      let selector = read(initial(node, 'primaryPrefix')).trim();
      for (const suffix of node.children.primarySuffix ?? []) {
        const member = identifier(suffix);
        const invocation = initial(suffix, 'methodInvocationSuffix');
        if (member) selector += '.' + member;
        if (!invocation) continue;
        const parts = qualifiedText(selector).split('.');
        const name = parts.pop();
        if (/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(name)) {
          const args = initial(invocation, 'argumentList')?.children.expression ?? [];
          method.calls.push({
            name, receiver: parts.join('.'), args: args.map((arg) => shortened(read(arg))),
            line: suffix.location.startLine, selector: shortened(selector),
          });
        }
        selector += '()';
      }
    }
    if (method && node.name === 'unqualifiedClassInstanceCreationExpression') {
      const name = read(initial(node, 'classOrInterfaceTypeToInstantiate'));
      const args = initial(node, 'argumentList')?.children.expression ?? [];
      method.calls.push({ name, receiver: name, isConstructor: true, args: args.map((arg) => shortened(read(arg))),
        line: node.location.startLine, selector: 'new ' + name });
    }
    for (const child of children(node)) visit(child, node, owner, method);
  }
  visit(cst);
  return { syntax: javaSyntax(text, tokens), packageName, imports, references, types };
}

function rawType(text) {
  return qualifiedText(text ?? '').split(/[<[\s]/)[0];
}

export function analyzeJava(paths, { relative, addNode, addEntry, addEdge, files, dependencies }) {
  const units = [];
  const errors = [];
  const names = new Map();
  for (const absolute of paths) {
    const file = relative(absolute);
    const text = readFileSync(absolute, 'utf8');
    const id = addNode(file, null, 'Fichier', file, 1, text.split('\n').length, text);
    let unit;
    try {
      unit = readJava(text);
    } catch (error) {
      errors.push({ file, message: error.message.split('\n')[0] });
    }
    files.push({ file, text, id, syntax: unit?.syntax ?? [] });
    if (!unit) continue;
    unit.file = file;
    units.push(unit);
    for (const type of unit.types) {
      type.unit = unit;
      const { startLine, endLine, startOffset, endOffset } = type.location;
      type.id = addNode(file, type.parent?.id ?? id, type.kind, type.name, startLine, endLine, text.slice(startOffset, endOffset + 1));
      if (!names.has(type.qualified)) names.set(type.qualified, []);
      names.get(type.qualified).push(type);
      for (const method of type.methods) {
        const loc = method.location;
        method.id = addNode(file, type.id, method.kind, method.name, loc.startLine, loc.endLine,
          text.slice(loc.startOffset, loc.endOffset + 1), method.params.map(({ name }) => name));
      }
    }
  }

  function resolveType(unit, reference) {
    const name = rawType(reference);
    if (!name) return [];
    if (names.has(name)) return names.get(name);
    const local = [unit.packageName, name].filter(Boolean).join('.');
    const imported = unit.imports
      .filter((entry) => !entry.static && (entry.wildcard || simpleName(entry.name) === name.split('.')[0]))
      .flatMap((entry) => names.get(entry.wildcard ? `${entry.name}.${name}` :
        entry.name + name.slice(name.split('.')[0].length)) ?? []);
    return names.get(local) ?? imported;
  }

  for (const unit of units) {
    const { file } = unit;
    const seen = new Set();
    function dependency(type, kind, specifier, line) {
      if (type.unit.file === file || seen.has(type.unit.file)) return;
      seen.add(type.unit.file);
      dependencies.push({ from: file, to: type.unit.file, kind, specifier, line, typeOnly: false });
    }
    for (const item of unit.imports) {
      if (item.wildcard && !item.static) continue;
      const name = item.static && !item.wildcard ? item.name.split('.').slice(0, -1).join('.') : item.name;
      for (const target of names.get(name) ?? []) dependency(target, 'Import Java', item.name, item.line);
    }
    for (const item of unit.references) {
      for (const target of resolveType(unit, item.name)) dependency(target, 'Référence Java', item.name, item.line);
    }
    for (const type of unit.types) {
      const base = type.annotations.find((annotation) => annotation.name === 'RequestMapping')?.paths ?? [''];
      for (const method of type.methods) {
        const location = { file, line: method.location.startLine };
        const [mainParam] = method.params;
        const mainType = qualifiedText(mainParam?.type ?? '') + (mainParam?.variadic ? '[]' : '');
        if (method.main && method.params.length === 1 && /^(?:java\.lang\.)?String\[\]$/.test(mainType)) {
          addEntry(method.id, 'Démarrage', `${type.name}.main`, location);
        }
        for (const annotation of method.annotations) {
          if (annotation.name === 'EventListener' || annotation.name === 'Scheduled') {
            addEntry(method.id, 'Événement', `@${annotation.name} · ${method.name}`, { file, line: annotation.line });
          }
          const verbs = mappingVerbs.has(annotation.name) ? [mappingVerbs.get(annotation.name)] :
            annotation.name === 'RequestMapping' ? (annotation.methods.length ? annotation.methods : ['ANY']) : [];
          for (const verb of verbs) for (const prefix of base) for (const route of annotation.paths) {
            const url = '/' + [prefix, route].map((part) => part.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
            addEntry(method.id, 'HTTP', `${verb} ${url}`, { file, line: annotation.line });
          }
        }
        for (const call of method.calls) {
          const receiver = call.receiver.replace(/^this\./, '');
          const binding = method.bindings.has(receiver) && !call.receiver.startsWith('this.') ?
            method.bindings.get(receiver) : type.fields.get(receiver);
          const owners = call.isConstructor ? resolveType(unit, call.name) :
            !receiver || receiver === 'this' ? [type, ...unit.imports.filter((entry) => entry.static &&
              (entry.wildcard || simpleName(entry.name) === call.name)).flatMap((entry) =>
                names.get(entry.wildcard ? entry.name : entry.name.split('.').slice(0, -1).join('.')) ?? [])] :
              resolveType(unit, binding?.type ?? receiver);
          const targets = owners.flatMap((owner) => owner.methods.filter((target) =>
            target.name === (call.isConstructor ? owner.name : call.name) &&
            Boolean(call.isConstructor) === (target.kind === 'Constructeur') &&
            (target.params.at(-1)?.variadic ? call.args.length >= target.params.length - 1 : target.params.length === call.args.length)));
          const evidence = call.args.flatMap((argument) => {
            const variable = method.bindings.get(argument);
            return variable?.initializer ? [{ expression: `${argument} ← ${variable.initializer}`, line: variable.line, kind: 'Initialisation' }] : [];
          });
          if (!targets.length) addEdge(method.id, null, 'unresolved', call.selector, { file, line: call.line }, call.args, evidence);
          for (const target of new Set(targets)) {
            addEdge(method.id, target.id, targets.length === 1 ? 'call' : 'candidate', call.selector,
              { file, line: call.line }, call.args, evidence);
          }
          for (const owner of owners) dependency(owner, 'Référence Java', owner.qualified, call.line);
        }
      }
    }
  }
  return errors;
}
