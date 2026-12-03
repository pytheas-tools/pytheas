import ts from 'typescript';

export function collectDependencies(sources, resolve, relative) {
  const known = new Set(sources.map((source) => source.fileName));
  const dependencies = [];
  for (const source of sources) {
    function record(specifier, kind, typeOnly = false) {
      if (!specifier || !ts.isStringLiteralLike(specifier)) return;
      const { resolvedModule } = resolve(specifier, source);
      const target = resolvedModule?.resolvedFileName;
      if (!known.has(target)) return;
      dependencies.push({
        from: relative(source.fileName), to: relative(target), kind, typeOnly,
        specifier: specifier.text, line: source.getLineAndCharacterOfPosition(specifier.getStart(source)).line + 1,
      });
    }

    function visit(node) {
      if (ts.isImportDeclaration(node)) {
        const bindings = node.importClause?.namedBindings;
        const types = !node.importClause?.name && bindings && ts.isNamedImports(bindings) &&
          bindings.elements.length > 0 && bindings.elements.every((item) => item.isTypeOnly);
        record(node.moduleSpecifier, 'Import', Boolean(node.importClause?.isTypeOnly || types));
      } else if (ts.isExportDeclaration(node)) {
        const clause = node.exportClause;
        const types = clause && ts.isNamedExports(clause) && clause.elements.length > 0 &&
          clause.elements.every((item) => item.isTypeOnly);
        record(node.moduleSpecifier, 'Réexport', Boolean(node.isTypeOnly || types));
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
        record(node.moduleReference.expression, 'Import', node.isTypeOnly);
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
        record(node.argument.literal, 'Import', true);
      } else if (ts.isCallExpression(node)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) record(node.arguments[0], 'Import dynamique');
        if (ts.isIdentifier(node.expression) && node.expression.text === 'require') record(node.arguments[0], 'Require');
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return dependencies;
}
