const rule = {
  meta: {
    type: "problem",
    messages: {
      missing:
        "Say why this rule is off after ` -- `, as in `// oxlint-disable-next-line no-console -- CLI output module`. Better: fix the code so the rule passes.",
    },
  },
  create(context) {
    return {
      Program() {
        for (const directive of context.sourceCode.getDisableDirectives().directives) {
          if (!directive.justification)
            context.report({ node: directive.node, messageId: "missing" });
        }
      },
    };
  },
};
export default rule;
