import ts from 'typescript';

const colors = new Map([
  ['keyword', 'keyword'],
  ['comment', 'comment'],
  ['string', 'string'],
  ['number', 'number'],
  ['bigint', 'number'],
  ['operator', 'operator'],
  ['class name', 'type'],
  ['enum name', 'type'],
  ['interface name', 'type'],
  ['module name', 'type'],
  ['type parameter name', 'type'],
  ['type alias name', 'type'],
  ['jsx open tag name', 'tag'],
  ['jsx close tag name', 'tag'],
  ['jsx self closing tag name', 'tag'],
  ['jsx attribute', 'attribute'],
  ['jsx attribute string literal value', 'string'],
]);

export function sourceHighlighter(sources, root, options) {
  const snapshots = new Map(sources.map((source) => [source.fileName, ts.ScriptSnapshot.fromString(source.text)]));
  const service = ts.createLanguageService({
    getCompilationSettings: () => options,
    getScriptFileNames: () => [...snapshots.keys()],
    getScriptVersion: () => '0',
    getScriptSnapshot: (file) => snapshots.get(file),
    getCurrentDirectory: () => root,
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: (file) => snapshots.has(file),
    readFile: (file) => {
      const snapshot = snapshots.get(file);
      return snapshot?.getText(0, snapshot.getLength());
    },
  }, undefined, ts.LanguageServiceMode.Syntactic);

  return {
    classify(source) {
      const syntax = [];
      const tokens = service.getSyntacticClassifications(source.fileName, { start: 0, length: source.text.length });
      for (const { classificationType, textSpan } of tokens) {
        const color = colors.get(classificationType);
        if (color) syntax.push(textSpan.start, textSpan.length, color);
      }
      return syntax;
    },
    dispose: () => service.dispose(),
  };
}

export function markupHighlight(text, document) {
  const tokens = [];
  function record(start, length, color) {
    if (length > 0) tokens.push([start, length, color]);
  }
  function tag(location) {
    if (!location) return;
    const { startOffset, endOffset } = location;
    const raw = text.slice(startOffset, endOffset);
    const name = /^<\/?\s*([^\s/>]+)/.exec(raw);
    if (!name) return;
    const nameOffset = startOffset + name[0].length - name[1].length;
    record(startOffset, nameOffset - startOffset, 'operator');
    record(nameOffset, name[1].length, 'tag');
    const close = raw.endsWith('/>') ? 2 : raw.endsWith('>') ? 1 : 0;
    record(endOffset - close, close, 'operator');
    for (const attribute of Object.values(location.attrs ?? {})) {
      const rawAttribute = text.slice(attribute.startOffset, attribute.endOffset);
      const equals = rawAttribute.indexOf('=');
      if (equals < 0) {
        record(attribute.startOffset, rawAttribute.length, 'attribute');
      } else {
        const key = rawAttribute.slice(0, equals).trimEnd();
        const value = rawAttribute.slice(equals + 1).trimStart();
        record(attribute.startOffset, key.length, 'attribute');
        record(attribute.startOffset + equals, 1, 'operator');
        record(attribute.endOffset - value.length, value.length, 'string');
      }
    }
  }

  function visit(node) {
    const location = node.sourceCodeLocation;
    if (location && (node.nodeName === '#comment' || node.nodeName === '#documentType')) {
      record(location.startOffset, location.endOffset - location.startOffset, node.nodeName === '#comment' ? 'comment' : 'tag');
    } else if (location) {
      tag(location.startTag);
      tag(location.endTag);
    }
    for (const child of node.childNodes ?? []) visit(child);
    if (node.content) visit(node.content);
  }

  visit(document);
  return tokens.sort((a, b) => a[0] - b[0]).flat();
}
