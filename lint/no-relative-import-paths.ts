/// <reference types="node" />
import path from "node:path";

interface RuleOptions {
  allowSameFolder?: boolean;
  rootDir?: string;
  prefix?: string;
}

type OtherLiteral = RegExp | bigint;

type BasicLiteral = number | boolean;

type AnyLiteral = string | null;

type CompositeLiteral = BasicLiteral | OtherLiteral;

type LiteralValue = AnyLiteral | CompositeLiteral;

interface SpecifierLiteral {
  type: string;
  value: LiteralValue;
  raw?: string;
}

interface AstNode {
  type: string;
  source?: SpecifierLiteral;
  argument?: SpecifierLiteral;
  expression?: SpecifierLiteral;
  callee?: { type: string; name?: string };
  arguments?: SpecifierLiteral[];
}

interface RuleFix {
  range?: [number, number];
  text?: string;
}

interface RuleFixer {
  replaceText: (node: SpecifierLiteral, text: string) => RuleFix;
}

interface RuleContext {
  filename: string;
  options: RuleOptions[];
  report: (descriptor: {
    node: SpecifierLiteral;
    messageId: string;
    data: Record<string, string>;
    fix: (fixer: RuleFixer) => RuleFix | null | undefined;
  }) => void;
}

const isString = (val: SpecifierLiteral["value"] | undefined): val is string =>
  Object.prototype.toString.call(val) === "[object String]";

const resolveAlias = (
  filename: string,
  specifier: string,
  rootDir: string,
  prefix: string
) => {
  const rootAbsolute = path.resolve(process.cwd(), rootDir);
  const target = path.resolve(path.dirname(filename), specifier);
  const relative = path.relative(rootAbsolute, target);

  if (
    relative === "" ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    return null;
  }

  return `${prefix}/${relative.split(path.sep).join("/")}`;
};

const rule = {
  create(context: RuleContext) {
    const options: RuleOptions = context.options?.[0] ?? {};
    const allowSameFolder = options.allowSameFolder ?? false;
    const rootDir = options.rootDir ?? "";
    const prefix = options.prefix ?? "";

    const check = (literal: SpecifierLiteral | null | undefined) => {
      if (!literal || literal.type !== "Literal" || !isString(literal.value)) {
        return;
      }

      const specifier = literal.value;

      if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
        return;
      }

      if (
        allowSameFolder &&
        specifier.startsWith("./") &&
        !specifier.slice(2).includes("/")
      ) {
        return;
      }

      const replacement = resolveAlias(
        context.filename,
        specifier,
        rootDir,
        prefix
      );

      if (replacement === null) {
        return;
      }

      const quote = literal.raw?.startsWith('"') === true ? '"' : "'";
      context.report({
        data: { from: specifier, to: replacement },
        fix: (fixer) =>
          fixer.replaceText(literal, `${quote}${replacement}${quote}`),
        messageId: "noRelativeImportPaths",
        node: literal,
      });
    };

    const onCallExpression = (node: AstNode) => {
      if (
        node.callee?.type === "Identifier" &&
        node.callee.name === "require" &&
        node.arguments?.[0]
      ) {
        check(node.arguments[0]);
      }
    };

    const onExportAllDeclaration = (node: AstNode) => {
      check(node.source);
    };

    const onExportNamedDeclaration = (node: AstNode) => {
      check(node.source);
    };

    const onImportDeclaration = (node: AstNode) => {
      check(node.source);
    };

    const onImportExpression = (node: AstNode) => {
      check(node.source);
    };

    const onTsExternalModuleReference = (node: AstNode) => {
      check(node.expression);
    };

    const onTsImportType = (node: AstNode) => {
      check(node.argument ?? node.source);
    };

    return {
      CallExpression: onCallExpression,
      ExportAllDeclaration: onExportAllDeclaration,
      ExportNamedDeclaration: onExportNamedDeclaration,
      ImportDeclaration: onImportDeclaration,
      ImportExpression: onImportExpression,
      TSExternalModuleReference: onTsExternalModuleReference,
      TSImportType: onTsImportType,
    };
  },
  meta: {
    docs: {
      description:
        "Forbid relative import paths in favour of an aliased absolute path.",
    },
    fixable: "code",
    messages: {
      noRelativeImportPaths:
        "Use '{{to}}' instead of the relative path '{{from}}'.",
    },
    schema: [
      {
        additionalProperties: false,
        properties: {
          allowSameFolder: { type: "boolean" },
          prefix: { type: "string" },
          rootDir: { type: "string" },
        },
        type: "object",
      },
    ],
    type: "suggestion",
  },
};

export default {
  meta: { name: "no-relative-import-paths" },
  rules: { "no-relative-import-paths": rule },
};
