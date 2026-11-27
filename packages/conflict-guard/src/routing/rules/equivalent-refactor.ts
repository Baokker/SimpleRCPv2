import { guardText } from "../../util/lang.js";
import { verdict, type ZoneRule } from "./context.js";

export const equivalentRefactor: ZoneRule = (context) => {
  if (context.incompatibilities.some(Boolean) || !(context.left.equivalentRefactor || context.right.equivalentRefactor)) return undefined;
  return verdict(context, "white", "allow", "equivalent-refactor", guardText("一侧是保持语义的局部重构。", "One side is a local refactor that preserves semantics."));
};
