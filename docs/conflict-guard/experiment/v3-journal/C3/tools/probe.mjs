// 读取 C3 运行结束后的工作区，输出双方意图的实际取值，用于 accepted / conflicting / 安全失败 的判定。
// 用法：node tools/probe.mjs <workspace> <task>
// task 为场景的来源任务编号（d3-01 等），与 d3-v0/acceptance.test.mjs 的检查项对应。
import path from "node:path";
import { pathToFileURL } from "node:url";

const [workspace, task] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(path.join(workspace, "src", `${file}.ts`)).href);
const safe = (fn) => { try { const value = fn(); return value === undefined ? "undefined" : JSON.parse(JSON.stringify(value)); } catch (error) { return `ERR:${String(error && error.message ? error.message : error).slice(0, 80)}`; } };

const probe = async () => {
  if (["d3-01", "d3-14", "d3-16", "d3-17"].includes(task)) {
    const pricing = await load("pricing"); const cart = await load("cart");
    const quote = (currency) => safe(() => pricing.quote(100, 0.1, currency));
    return {
      quote: quote(task === "d3-01" ? "USD" : "CNY"),
      quoteFields: safe(() => Object.keys(pricing.quote(100, 0.1, "USD"))),
      invoiceLabel: safe(() => cart.invoiceLabel(100, "USD")),
      invoiceNet: safe(() => cart.invoiceNet(100)),
      grossLabel: safe(() => cart.grossLabel(100)),
      grossEstimate: safe(() => cart.grossEstimate(100)),
      currencyLabel: safe(() => cart.currencyLabel(100, "USD")),
      totalTax: safe(() => pricing.totalTax(100)),
      taxLabel: safe(() => cart.taxLabel(100))
    };
  }
  if (["d3-02", "d3-08", "d3-12"].includes(task)) {
    const intervals = await load("intervals"); const availability = await load("availability");
    return {
      capacity: safe(() => intervals.capacity(100, 0.1, "room")),
      capacityFields: safe(() => Object.keys(intervals.capacity(100, 0.1, "room"))),
      roomSummary: safe(() => availability.roomSummary(100)),
      roomPressure: safe(() => availability.roomPressure(100)),
      roomFull: safe(() => availability.roomFull(100)),
      roomUtilization: safe(() => availability.roomUtilization(100))
    };
  }
  if (["d3-03", "d3-09", "d3-13"].includes(task)) {
    const weights = await load("weights"); const lru = await load("lru");
    return {
      memoryBudget: safe(() => weights.memoryBudget(2_000_000, 0.1, "image")),
      fitsBudget: safe(() => lru.fitsBudget(2_000_000)),
      fitsSmall: safe(() => lru.fitsBudget(10)),
      budgetFraction: safe(() => lru.budgetFraction(10))
    };
  }
  if (task === "d3-04") {
    const width = await load("width"); const layout = await load("layout");
    return {
      lineMetrics: safe(() => width.lineMetrics(100, 0.1, "letter")),
      lineMetricFields: safe(() => Object.keys(width.lineMetrics(100, 0.1, "letter"))),
      layoutSummary: safe(() => layout.layoutSummary(100)),
      usableColumns: safe(() => width.usableColumns(100, 0.1))
    };
  }
  if (["d3-05", "d3-10", "d3-15"].includes(task)) {
    const retry = await load("retry"); const delivery = await load("delivery");
    return {
      retryDelay: safe(() => retry.retryDelay(1, 2, "standard")),
      retryBudget: safe(() => retry.retryBudget(6)),
      retryBudgetFields: safe(() => Object.keys(retry.retryBudget(6))),
      retryWindow: safe(() => retry.retryWindow(1)),
      retrySummary: safe(() => delivery.retrySummary(6)),
      retrySummaryOne: safe(() => delivery.retrySummary(1)),
      estimatedWait: safe(() => delivery.estimatedWait(1)),
      waitLabel: safe(() => delivery.waitLabel(1)),
      retryWindowLabel: safe(() => delivery.retryWindowLabel(1))
    };
  }
  return { unsupported: task };
};
console.log(JSON.stringify(await probe()));
