const ESCAPER = /escape/i;

const CONSTANT = /^[A-Z][A-Z0-9_]*$/;

const isSafe = (expression) =>
  (expression.type === "Identifier" && CONSTANT.test(expression.name)) ||
  (expression.type === "CallExpression" &&
    expression.callee.type === "Identifier" &&
    ESCAPER.test(expression.callee.name));

const rule = {
  meta: {
    type: "problem",
    messages: {
      spliced:
        "A value spliced into a RegExp is read as a pattern, so a Windows path's \\ or a . matches wrong. Compare strings instead (startsWith, endsWith, includes, toContain, toThrow with a string), or pass the value through an escape function; a SCREAMING_CASE constant is taken as a pattern of ours.",
    },
  },
  create(context) {
    const check = (node) => {
      if (node.callee.type !== "Identifier" || node.callee.name !== "RegExp") return;
      const source = node.arguments[0];
      if (source?.type !== "TemplateLiteral") return;
      if (source.expressions.every(isSafe)) return;
      context.report({ node, messageId: "spliced" });
    };
    return { NewExpression: check, CallExpression: check };
  },
};
export default rule;
