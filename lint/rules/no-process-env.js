const rule = {
  meta: {
    type: "problem",
    messages: {
      direct:
        "A command sees only the env its call was given, so cli.run({ env }) and tests stay in control. Read the variable from ctx.env or the call's options; only main in src/cli.ts reads process.env.",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (
          node.object.type === "Identifier" &&
          node.object.name === "process" &&
          !node.computed &&
          node.property.name === "env"
        ) {
          context.report({ node, messageId: "direct" });
        }
      },
    };
  },
};
export default rule;
