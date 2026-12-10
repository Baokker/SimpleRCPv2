// An Agent run lists every file that changed while it ran. Files that a person or another Agent also
// changed in that window are marked "ambiguous" by the server and are shown apart from the Agent's own.
export function splitAgentChanges<T extends { attribution?: string }>(changes: T[] | undefined) {
  const all = changes ?? [];
  return {
    own: all.filter((change) => change.attribution !== "ambiguous"),
    others: all.filter((change) => change.attribution === "ambiguous")
  };
}

export const OTHERS_CHANGED_NOTE = "这段时间其他参与者也修改了以下文件，修改来源待确认";
