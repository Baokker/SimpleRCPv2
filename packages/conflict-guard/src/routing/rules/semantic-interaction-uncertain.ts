import { guardText } from "../../util/lang.js";
import { verdict, type ZoneRule } from "./context.js";

export const semanticInteractionUncertain: ZoneRule = (context) => verdict(context, "grey", "warn", "semantic-interaction-uncertain", guardText("修改可能互相影响，需要进一步判断。", "The edits may affect each other; further judgment is needed."));
