const READDIR = new Set(["readdir", "readdirSync"]);

const calleeName = (callee) => {
  if (callee.type === "Identifier") return callee.name;
  if (callee.type === "MemberExpression" && !callee.computed) return callee.property.name;
  return null;
};

const rule = {
  meta: {
    type: "problem",
    messages: {
      recursive:
        "readdir's recursive option follows symlinked folders from Node 26 on, so a walk differs by Node version. Walk the tree with readdir per folder and recurse only into entries whose isDirectory() is true.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!READDIR.has(calleeName(node.callee))) return;
        const options = node.arguments[1];
        if (options?.type !== "ObjectExpression") return;
        for (const property of options.properties) {
          if (
            property.type === "Property" &&
            !property.computed &&
            property.key.type === "Identifier" &&
            property.key.name === "recursive"
          ) {
            context.report({ node: property, messageId: "recursive" });
          }
        }
      },
    };
  },
};
export default rule;
