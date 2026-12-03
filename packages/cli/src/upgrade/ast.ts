import { Node, SyntaxKind } from "ts-morph";
import type { ImportSpecifier, ObjectLiteralExpression, PropertyAssignment, SourceFile } from "ts-morph";
import type { FileContext } from "./codemod";

/** Helpers that answer "is this exactly Megh's X?" for codemods. */

export const CORE = "@meghjs/core";

export type CoreImports = {
  /** Local name → the name `@meghjs/core` exports, for `import { X as Y }`. */
  named: Map<string, string>;
  /** Specifiers by the name `@meghjs/core` exports. */
  specifiers: Map<string, ImportSpecifier>;
  /** Local names of `import * as megh from "@meghjs/core"`. */
  namespaces: Set<string>;
};

export function coreImports(sf: SourceFile): CoreImports {
  const named = new Map<string, string>();
  const specifiers = new Map<string, ImportSpecifier>();
  const namespaces = new Set<string>();
  for (const decl of sf.getImportDeclarations()) {
    if (decl.getModuleSpecifierValue() !== CORE) continue;
    const ns = decl.getNamespaceImport();
    if (ns) namespaces.add(ns.getText());
    for (const spec of decl.getNamedImports()) {
      const exported = spec.getNameNode().getText();
      named.set(spec.getAliasNode()?.getText() ?? exported, exported);
      if (!specifiers.has(exported)) specifiers.set(exported, spec);
    }
  }
  return { named, specifiers, namespaces };
}

export function importsCore(sf: SourceFile): boolean {
  return sf.getImportDeclarations().some((d) => d.getModuleSpecifierValue() === CORE);
}

/** True when `expr` is `name` imported from `@meghjs/core` (as `name`, an alias, or `ns.name`). */
export function isCoreRef(expr: Node, name: string, imports: CoreImports): boolean {
  if (Node.isIdentifier(expr)) return imports.named.get(expr.getText()) === name;
  if (Node.isPropertyAccessExpression(expr)) {
    const target = expr.getExpression();
    return Node.isIdentifier(target) && imports.namespaces.has(target.getText()) && expr.getName() === name;
  }
  return false;
}

/** The callee of a decorator `@X(...)` or `@X`. */
export function decoratorCallee(node: Node): Node {
  const expr = Node.isDecorator(node) ? node.getExpression() : node;
  return Node.isCallExpression(expr) ? expr.getExpression() : expr;
}

/** Strip `await`, parentheses, `as`, `!` and `satisfies` around an expression. */
export function unwrap(node: Node): Node {
  for (;;) {
    if (
      Node.isAwaitExpression(node) ||
      Node.isParenthesizedExpression(node) ||
      Node.isAsExpression(node) ||
      Node.isNonNullExpression(node) ||
      Node.isSatisfiesExpression(node)
    ) {
      node = node.getExpression();
    } else return node;
  }
}

/** The property `name` of an object literal, if it is a plain `name: value` assignment. */
export function prop(obj: ObjectLiteralExpression, name: string): PropertyAssignment | undefined {
  const p = obj.getProperty(name);
  return p && Node.isPropertyAssignment(p) ? p : undefined;
}


/** A string literal's value (`'x'`, `"x"` or a template without substitutions). */
export function stringValue(node: Node | undefined): string | undefined {
  if (!node) return undefined;
  if (Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)) return node.getLiteralValue();
  return undefined;
}

/** Quote `value` the way `like` is quoted. */
export function quoteLike(like: Node, value: string): string {
  const q = like.getText()[0];
  return q === '"' || q === "'" || q === "`" ? `${q}${value}${q}` : `'${value}'`;
}

/**
 * Identifiers in `sf` that refer to the local name `local`: everything named
 * `local` except property names, object keys and the import itself. Files that
 * shadow an imported Megh name are rare enough to be left to review.
 */
export function referencesTo(sf: SourceFile, local: string): Node[] {
  return sf.getDescendantsOfKind(SyntaxKind.Identifier).filter((id) => {
    if (id.getText() !== local) return false;
    const parent = id.getParent();
    if (!parent) return false;
    if (Node.isImportSpecifier(parent) || Node.isImportClause(parent) || Node.isNamespaceImport(parent)) return false;
    if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) return false;
    if (Node.isQualifiedName(parent) && parent.getRight() === id) return false;
    if (
      (Node.isPropertyAssignment(parent) ||
        Node.isPropertyDeclaration(parent) ||
        Node.isPropertySignature(parent) ||
        Node.isMethodDeclaration(parent) ||
        Node.isMethodSignature(parent)) &&
      parent.getNameNode() === id
    ) {
      return false;
    }
    return true;
  });
}

/**
 * Rename the `@meghjs/core` import `from` to `to` and every use of it in the
 * file. When `to` is already imported, the `from` specifier is removed
 * instead. Aliased imports (`import { from as x }`) keep their alias, so only
 * the specifier changes.
 */
export function renameCoreImport(sf: SourceFile, ctx: FileContext, from: string, to: string): boolean {
  const imports = coreImports(sf);
  const spec = imports.specifiers.get(from);
  if (!spec) {
    // `ns.from` uses through a namespace import.
    let changed = false;
    for (const ns of imports.namespaces) {
      for (const access of sf.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
        const target = access.getExpression();
        if (Node.isIdentifier(target) && target.getText() === ns && access.getName() === from) {
          ctx.replace(access.getNameNode(), to);
          changed = true;
        }
      }
      for (const q of sf.getDescendantsOfKind(SyntaxKind.QualifiedName)) {
        if (q.getLeft().getText() === ns && q.getRight().getText() === from) {
          ctx.replace(q.getRight(), to);
          changed = true;
        }
      }
    }
    return changed;
  }
  const alias = spec.getAliasNode();
  if (alias) {
    ctx.replace(spec.getNameNode(), to);
    return true;
  }
  if (imports.named.get(to) === to) {
    removeSpecifier(spec, ctx);
  } else {
    ctx.replace(spec.getNameNode(), to);
  }
  for (const ref of referencesTo(sf, from)) ctx.replace(ref, to);
  return true;
}

/** Remove one named import, with its comma; the whole declaration if it was the only one. */
export function removeSpecifier(spec: ImportSpecifier, ctx: FileContext): void {
  const decl = spec.getImportDeclaration();
  const all = decl.getNamedImports();
  if (all.length === 1 && !decl.getDefaultImport() && !decl.getNamespaceImport()) {
    const sf = decl.getSourceFile();
    const text = sf.getFullText();
    let end = decl.getEnd();
    if (text.startsWith("\r\n", end)) end += 2;
    else if (text[end] === "\n") end += 1;
    ctx.edit(decl.getStart(), end, "");
    return;
  }
  const i = all.indexOf(spec);
  if (all.length === 1) {
    // `import X, { spec } from`: drop the braces too.
    const bindings = decl.getImportClause()!.getNamedBindings()!;
    ctx.edit(decl.getDefaultImport()!.getEnd(), bindings.getEnd(), "");
  } else if (i < all.length - 1) ctx.edit(spec.getStart(), all[i + 1].getStart(), "");
  // The last one: take the comma (and space) before it.
  else ctx.edit(all[i - 1].getEnd(), spec.getEnd(), "");
}

/** Add `name` to the import list that holds `after`, right after it. */
export function addSpecifierAfter(after: ImportSpecifier, name: string, ctx: FileContext): void {
  ctx.edit(after.getEnd(), after.getEnd(), `, ${name}`);
}
