const rule = {
  meta: {
    type: "problem",
    messages: {
      direct:
        "Read JSON with parseJson or jsonOrUndefined from src/internal/json.ts, which return text that is not JSON as an outcome instead of throwing.",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (
          node.object.type === "Identifier" &&
          node.object.name === "JSON" &&
          !node.computed &&
          node.property.name === "parse"
        ) {
          context.report({ node, messageId: "direct" });
        }
      },
    };
  },
};
export default rule;
