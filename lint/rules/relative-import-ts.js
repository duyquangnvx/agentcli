const RELATIVE = /^\.\.?\//u;

const nameOf = (key) => (key.type === "Identifier" ? key.name : key.value);

const isJsonType = (attribute) =>
  nameOf(attribute.key) === "type" && attribute.value?.value === "json";

const property = (object, name) =>
  object?.type === "ObjectExpression"
    ? object.properties.find((p) => p.type === "Property" && nameOf(p.key) === name)?.value
    : undefined;

const declaresJson = (node) =>
  node.type === "ImportExpression"
    ? property(property(node.options, "with"), "type")?.value === "json"
    : (node.attributes ?? []).some(isJsonType);

const rule = {
  meta: {
    type: "problem",
    messages: {
      extension:
        "Write the relative import as '{{source}}' with its .ts extension, as in './command.ts', or import JSON with { type: \"json\" }. Node runs this source by type stripping, which neither maps .js to .ts nor adds a missing extension, and loads JSON only with that attribute; tsc and Vitest resolve both, so only a real run would fail.",
    },
  },
  create(context) {
    const check = (node) => {
      const { source } = node;
      if (source?.type !== "Literal" || typeof source.value !== "string") return;
      if (!RELATIVE.test(source.value) || source.value.endsWith(".ts")) return;
      if (source.value.endsWith(".json") && declaresJson(node)) return;
      context.report({ node: source, messageId: "extension", data: { source: source.value } });
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    };
  },
};
export default rule;
