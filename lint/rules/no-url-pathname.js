const isImportMetaUrl = (node) =>
  node?.type === "MemberExpression" &&
  node.object.type === "MetaProperty" &&
  !node.computed &&
  node.property.name === "url";

const rule = {
  meta: {
    type: "problem",
    messages: {
      pathname:
        "A file URL's pathname is not a path: on Windows it reads /C:/... and keeps %20 escapes. Use fileURLToPath(new URL(..., import.meta.url)) from node:url.",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (node.computed || node.property.name !== "pathname") return;
        const url = node.object;
        if (
          url.type === "NewExpression" &&
          url.callee.type === "Identifier" &&
          url.callee.name === "URL" &&
          isImportMetaUrl(url.arguments[1])
        ) {
          context.report({ node, messageId: "pathname" });
        }
      },
    };
  },
};
export default rule;
