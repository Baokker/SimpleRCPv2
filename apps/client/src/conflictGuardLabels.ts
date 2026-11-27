import { L } from "./i18n/legacy";

export const guardRuleLabels: Record<string, string> = {
  "same-symbol-concurrent-write": L("同时修改同一处代码"),
  "intent-target-conflict": L("双方要求同一目标采用不同方案"),
  "comment-only-edit": L("只改了注释"),
  "comment-format-only": L("只改了注释或空白"),
  "declaration-body-unrelated": L("改的是同一个函数的不同位置"),
  "observability-only": L("只改了日志"),
  "equivalent-refactor": L("整理代码，行为保持一致"),
  "referenced-symbol-removed": L("删除了别人还在使用的符号"),
  "runtime-export-removed": L("删了别人还在用的导出"),
  "call-signature-incompatible": L("改了函数签名"),
  "consumed-return-property-removed": L("删除了别人使用的返回属性"),
  "interface-required-member-incompatible": L("改了接口的必需成员"),
  "merge-only-type-error": L("合并后出现类型错误"),
  "type-only-unchanged": L("仅类型关联，未改该类型本身"),
  "unparsable-side": L("修改中的代码暂时无法解析"),
  "syntax-incomplete-waiting": L("代码尚未输入完整，等待后续修改"),
  "syntax-incomplete-final": L("本轮修改结束，代码仍需补充"),
  "semantic-interaction-uncertain": L("需要研判修改之间的影响"),
  "model-fast": L("由快判模型研判"),
  "model-deep": L("由深判模型研判"),
  "model-unavailable": L("模型研判未完成"),
  "policy-error": L("检查未完成"),
  "agent-analysis-unavailable": L("Agent 研判未完成"),
  "no-relation": L("修改之间没有关联"),
  "p0-no-coordination": L("直接放行修改"),
  "p1-same-file": L("同时修改同一文件"),
  "p1-file-lock": L("文件之间没有冲突"),
  "p2-static-dal": L("修改之间存在依赖关系")
};

export const guardCheckLabels = {
  T1: L("人的修改检查"),
  T2: L("Agent 写入前检查"),
  T3: L("Agent 任务完成后复检")
};

export function ruleName(ruleId?: string) {
  return ruleId ? guardRuleLabels[ruleId] ?? L("{0}（未翻译）", ruleId) : L("等待检查");
}

export function readableGuardText(text: string, ...values: unknown[]) {
  let result = text;
  for (const [identifier, label] of Object.entries(guardRuleLabels)) result = result.replaceAll(identifier, label);
  result = result.replace(/\bT[123]\b/g, (identifier) => guardCheckLabels[identifier as keyof typeof guardCheckLabels]);
  return L(result, ...values);
}

export function zoneName(zone: "white" | "black" | "grey") {
  return { white: L("白区"), black: L("黑区"), grey: L("灰区") }[zone];
}

export function decisionName(decision: "allow" | "warn" | "lock") {
  return { allow: L("放行"), warn: L("提醒"), lock: L("拦住") }[decision];
}
