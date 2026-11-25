const RELATIVE = /^\.\.?\//u;
const RESOLVED = [".ts", ".json"];

const rule = {
  meta: {
    type: "problem",
    messages: {
      extension:
        "Write the relative import as '{{source}}' with its .ts extension, as in './command.ts'. Node runs this source by type stripping, which neither maps .js to .ts nor adds a missing extension; tsc and Vitest resolve both, so only a real run would fail.",
    },
  },
  create(context) {
    const check = (source) => {
      if (source?.type !== "Literal" || typeof source.value !== "string") return;
      if (!RELATIVE.test(source.value) || RESOLVED.some((ext) => source.value.endsWith(ext)))
        return;
      context.report({ node: source, messageId: "extension", data: { source: source.value } });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
    };
  },
};
export default rule;
