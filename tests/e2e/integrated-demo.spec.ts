import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { openAs } from "./helpers";

test("FlexSecure、GreyLock 与 LiveMemo 在同一项目中工作", async ({ browser }) => {
  test.skip(process.env.SIMPLERCP_E2E_USE_RUNNING_SERVER !== "true", "使用已开启三项功能的开发服务");
  const first = await browser.newContext();
  const second = await browser.newContext();
  const alice = await first.newPage();
  const bob = await second.newPage();
  const errors: string[] = [];
  alice.on("pageerror", (error) => errors.push(error.message));
  bob.on("pageerror", (error) => errors.push(error.message));
  try {
    const health = await alice.request.get("/api/health");
    expect((await health.json()).features).toMatchObject({ terminal: true, conflictGuard: "rules", knowledgeMode: "full" });
    await alice.goto("/");
    await expect(alice.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(alice.getByTestId("new-project")).toHaveText("新建项目");
    await alice.getByTestId("import-directory").click();
    await alice.getByTestId("project-name").fill(`集成展示 ${Date.now()}`);
    await alice.getByTestId("project-directory").fill(fileURLToPath(new URL("../../demo/conflict-shop/", import.meta.url)));
    await alice.getByTestId("create-project-submit").click();
    await expect(alice).toHaveURL(/\/projects\/[^/]+$/);
    await expect(alice.getByTestId("join-project")).toHaveText("进入项目");
    const projectId = new URL(alice.url()).pathname.split("/").at(-1)!;
    await openAs(alice, "Alice", projectId, "student");
    await openAs(bob, "Bob", projectId, "teacher");

    await expect(alice.getByTestId("collab-tab-agent")).toHaveText("我的智能体");
    await expect(alice.getByTestId("connection-state")).toHaveText("已连接");
    const command = alice.getByRole("textbox", { name: "终端命令" });
    await command.fill("ls");
    await command.press("Enter");
    await expect(alice.locator(".terminal-guard-status")).toContainText("已执行");
    await command.fill("sudo ls");
    await command.press("Enter");
    await expect(alice.locator(".terminal-guard-status")).toContainText("已拦下");

    await alice.getByTestId("collab-tab-knowledge").click();
    const memberId = await alice.evaluate((id) => sessionStorage.getItem(`simplercp.memberId.${id}`), projectId);
    expect(memberId).toBeTruthy();
    const cards = await alice.request.post(`/api/projects/${projectId}/knowledge/cards`, {
      headers: { "X-SimpleRCP-Member": memberId! },
      data: { type: "constraint", scope: "team", title: "折扣函数的调用约定", content: "调用折扣函数时保留金额与折扣比例的含义。", tags: ["pricing"] }
    });
    expect(cards.ok()).toBe(true);
    await alice.getByLabel("筛选范围").selectOption("all");
    await expect(alice.getByTestId("knowledge-panel").getByText("折扣函数的调用约定", { exact: true })).toBeVisible();

    await openFile(alice, "src/pricing.ts");
    await openFile(bob, "src/cart.ts");
    await edit(alice, "src/pricing.ts", "rate: number)", "rate: number, currency: string)");
    await edit(bob, "src/cart.ts", "amount, 0.1", "amount, 0.2");
    await bob.getByTestId("collab-tab-conflict").click();
    await expect(bob.getByTestId("conflict-card").first()).toBeVisible({ timeout: 20_000 });
    await expect(bob.locator(".conflict-frozen-range").first()).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await first.close();
    await second.close();
  }
});

async function openFile(page: Page, file: string) {
  await page.getByTestId("dir-src").click();
  await page.getByTestId(`file-${file}`).click();
  await page.waitForFunction((path) => window.__simplercpYjsSynced?.[path], file);
}

async function edit(page: Page, file: string, before: string, after: string) {
  await page.evaluate(({ file, before, after }) => {
    const editor = window.__simplercpEditors?.[file];
    const model = editor?.getModel();
    if (!editor || !model) throw new Error("编辑器尚未准备完成");
    const offset = model.getValue().indexOf(before);
    if (offset < 0) throw new Error("没有找到待修改的内容");
    const start = model.getPositionAt(offset);
    const end = model.getPositionAt(offset + before.length);
    editor.executeEdits("integrated-demo", [{ range: {
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: end.lineNumber,
      endColumn: end.column
    }, text: after }]);
  }, { file, before, after });
}
