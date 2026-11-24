import { readFileSync } from "node:fs";

import { z } from "zod";

const DIRECTIVE = /^\s*(oxlint-|eslint-|@ts-expect-error|@ts-ignore)/u;
const LICENSE = /SPDX-License-Identifier|Copyright/u;
const EXPORTS = new Set(["ExportNamedDeclaration", "ExportDefaultDeclaration"]);

const allowlistSchema = z.array(
  z.object({ file: z.string(), comment: z.string(), reason: z.string().min(1) }),
);

const toPosix = (path) => path.replaceAll("\\", "/");

const readAllowlist = (path) => {
  const parsed = allowlistSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success)
    throw new Error(`${path} must list { file, comment, reason } entries: ${parsed.error.message}`);
  return parsed.data;
};

const rule = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { allowlist: { type: "string" } },
        required: ["allowlist"],
        additionalProperties: false,
      },
    ],
    messages: {
      comment:
        "Comments are limited to JSDoc on an export, a lint or type directive, and a license header. Say it with a better name or type, or in an ADR. Behaviour forced by a dependency or platform goes in lint/allowed-comments.json with its reason.",
    },
  },
  create(context) {
    const filename = toPosix(context.filename);
    const allowed = readAllowlist(context.options[0].allowlist).filter((entry) =>
      filename.endsWith(toPosix(entry.file)),
    );
    const isAllowed = (comment) => allowed.some((entry) => entry.comment === comment.value.trim());
    return {
      Program(program) {
        const comments = context.sourceCode.getAllComments();
        const exportDocs = new Set(
          program.body
            .filter((node) => EXPORTS.has(node.type))
            .map((node) => context.sourceCode.getCommentsBefore(node).at(-1))
            .filter((comment) => comment?.type === "Block" && comment.value.startsWith("*")),
        );
        const isLicense = (comment) => comment === comments[0] && LICENSE.test(comment.value);
        for (const comment of comments) {
          const kept =
            comment.type === "Shebang" ||
            DIRECTIVE.test(comment.value) ||
            exportDocs.has(comment) ||
            isLicense(comment) ||
            isAllowed(comment);
          if (!kept) context.report({ node: comment, messageId: "comment" });
        }
      },
    };
  },
};
export default rule;
