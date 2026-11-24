import noComments from "./rules/no-comments.js";
import noJsonParse from "./rules/no-json-parse.js";
import noPathInRegexp from "./rules/no-path-in-regexp.js";
import noProcessEnv from "./rules/no-process-env.js";
import noRecursiveReaddir from "./rules/no-recursive-readdir.js";
import noUrlPathname from "./rules/no-url-pathname.js";
import relativeImportTs from "./rules/relative-import-ts.js";
import requireDisableDescription from "./rules/require-disable-description.js";

export default {
  meta: { name: "local" },
  rules: {
    "no-comments": noComments,
    "no-json-parse": noJsonParse,
    "no-path-in-regexp": noPathInRegexp,
    "no-process-env": noProcessEnv,
    "no-recursive-readdir": noRecursiveReaddir,
    "no-url-pathname": noUrlPathname,
    "relative-import-ts": relativeImportTs,
    "require-disable-description": requireDisableDescription,
  },
};
