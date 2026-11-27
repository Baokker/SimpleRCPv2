import { guardText } from "../../util/lang.js";
import { verdict, type ZoneRule } from "./context.js";

export const commentOnly: ZoneRule = (context) => {
  if (!context.left.commentFormatOnly || !context.right.commentFormatOnly) return undefined;
  return verdict(context, "white", "allow", "comment-only-edit", guardText("双方仅修改注释或空白。", "Both sides changed only comments or whitespace."));
};
