import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { experimentBudgetCategories, type ExperimentBudgetCategory } from "./experiment-budget.ts";

const repository = fileURLToPath(new URL("../../../", import.meta.url));

// 期刊补充实验使用独立的预算文件，上限登记在 v3-journal/budget.json。
// 与 createExperimentBudget 不同，这里不做 v2 冻结提交比对：v2 的冻结提交在历史清理后已不在对象库中，
// 而补充实验本来就不改变冻结配置。scope 必须事先登记，未登记的 scope 直接终止。
export async function createJournalBudget(scope: string) {
  if (!/^(?:v3-c[0-9]+[a-z]?(?:-diag)?|s1-safe)$/.test(scope)) throw new Error("期刊补充实验预算范围无效");
  const directory = path.join(repository, "docs/conflict-guard/experiment/v3-journal");
  const definition = JSON.parse(await fs.readFile(path.join(directory, "budget.json"), "utf8"));
  const limits = definition.scopes?.[scope];
  if (!limits) throw new Error(`期刊补充实验预算未登记 ${scope}`);
  const file = path.join(repository, ".test-workspaces", `conflict-guard-v3-journal-${scope}.json`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  let pending = Promise.resolve();
  const read = async () => {
    try { return JSON.parse(await fs.readFile(file, "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return { scope, totals: Object.fromEntries(experimentBudgetCategories.map((key) => [key, 0])), events: [] }; }
  };
  return {
    consume(category: ExperimentBudgetCategory, amount = 1) {
      if (!Number.isFinite(amount) || amount < 0 || category !== "usd" && !Number.isInteger(amount)) throw new Error("预算增量无效");
      pending = pending.then(async () => {
        let lock;
        for (let attempt = 0; attempt < 100; attempt += 1) {
          try { lock = await fs.open(`${file}.lock`, "wx"); break; }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; await new Promise((resolve) => setTimeout(resolve, 20)); }
        }
        if (!lock) throw new Error("期刊补充实验预算文件正在使用，请检查其他实验进程");
        try {
          const state = await read();
          const limit = limits[category] ?? 0;
          if (!Number.isFinite(limit) || limit < 0) throw new Error(`期刊补充实验预算缺少 ${category}`);
          if (state.totals[category] + amount > limit) throw new Error(`期刊补充实验 ${category} 预算即将超过上限，实验已经停止`);
          state.totals[category] += amount;
          state.events.push({ category, amount, time: new Date().toISOString() });
          await fs.writeFile(file, JSON.stringify(state, null, 2) + "\n");
        } finally { await lock.close(); await fs.unlink(`${file}.lock`); }
      });
      return pending;
    },
    async snapshot() { await pending; return read(); }
  };
}
