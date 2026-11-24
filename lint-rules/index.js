import noJsonParse from "./no-json-parse.js";
import noPathInRegexp from "./no-path-in-regexp.js";
import noProcessEnv from "./no-process-env.js";
import noRecursiveReaddir from "./no-recursive-readdir.js";
import noUrlPathname from "./no-url-pathname.js";
import requireDisableDescription from "./require-disable-description.js";

export default {
  meta: { name: "local" },
  rules: {
    "no-json-parse": noJsonParse,
    "no-path-in-regexp": noPathInRegexp,
    "no-process-env": noProcessEnv,
    "no-recursive-readdir": noRecursiveReaddir,
    "no-url-pathname": noUrlPathname,
    "require-disable-description": requireDisableDescription,
  },
};
