import { guardText } from "../../util/lang.js";
import { verdict, type ZoneRule } from "./context.js";

export const mergeOnlyTypeError: ZoneRule = (context) => {
  if (!context.typecheck?.ran || (context.typecheck.mergeOnlyDiagnostics?.length ?? 0) === 0) return undefined;
  return verdict(context, "black", "lock", "merge-only-type-error", guardText("合并双方修改后才出现类型错误。", "A type error appears only after both edits are merged."));
};
