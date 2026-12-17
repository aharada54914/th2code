import assert from "node:assert/strict";

const panel = (page) => page.locator('[data-app-modal] [data-workspace-area="settings"]');
const editor = (page) => page.getByTestId("composer-editor");
export const teamSwitch = (page) =>
  panel(page).getByRole("switch", { name: "次の依頼の担当AIを設定" });

export async function chooseProject(page, project) {
  const sidebar = page.locator('[data-sidebar="sidebar"]');
  const settings = page.getByRole("button", { name: /^(Settings|設定)$/ });
  await settings.waitFor();
  const existing = await page.evaluate(
    async () => (await window.th2.send({ type: "state" })).project,
  );
  if (existing) {
    await settings.click();
    await page.locator('[data-app-modal] [data-settings-section="/settings/projects"]').click();
  }
  await (existing ? panel(page) : sidebar)
    .getByRole("button", { name: /^(Add project|プロジェクトを追加)$/ })
    .click();
  await page.waitForFunction(
    async (path) => (await window.th2.send({ type: "state" })).project === path,
    project,
  );
  if (existing) await closeSettings(page);
  else await editor(page).waitFor();
}

export async function openProviders(page) {
  await page.getByRole("button", { name: /^(Settings|設定)$/ }).click();
  await page.locator('[data-app-modal] [data-settings-section="/settings/providers"]').click();
  await teamSwitch(page).waitFor();
}

export async function closeSettings(page) {
  await page.keyboard.press("Escape");
  await panel(page).waitFor({ state: "hidden" });
}

export async function probe(page, provider, previous = "未確認") {
  const row = panel(page)
    .locator('[data-slot="settings-row"]')
    .filter({
      has: page.getByText(provider, { exact: true }),
    })
    .filter({ has: page.locator("button[aria-pressed]") });
  await row.locator("button[aria-pressed]").click();
  const detail = panel(page).locator("[data-provider-detail]");
  await detail.getByRole("heading", { name: provider, exact: true }).waitFor();
  await detail.getByText(previous, { exact: true }).waitFor();
  await detail.getByRole("button", { name: "接続確認", exact: true }).click();
  if (previous === "未確認")
    await detail.getByText(previous, { exact: true }).waitFor({ state: "hidden" });
  await detail.getByRole("button", { name: "接続確認", exact: true }).waitFor();
  const state = await page.evaluate(() => window.th2.send({ type: "state" }));
  const health = state.health[provider];
  assert.ok(health && !["未確認", "取得中"].includes(health));
  await detail.getByText(health, { exact: true }).waitFor();
  const models = state.models[provider];
  for (const model of models) await detail.getByText(model, { exact: true }).first().waitFor();
  return state;
}

export async function openTeam(page) {
  const toggle = teamSwitch(page);
  assert.equal(await toggle.getAttribute("aria-checked"), "false");
  await toggle.click();
  await panel(page).getByLabel("親のモデル", { exact: true }).waitFor();
}

export async function choose(page, name, label) {
  const trigger = panel(page).getByLabel(name, { exact: true });
  await trigger.click();
  await trigger.and(page.locator("[aria-controls]")).waitFor();
  const listId = await trigger.getAttribute("aria-controls");
  assert.ok(listId);
  const popup = page
    .locator('[data-slot="select-popup"]')
    .filter({ has: page.locator(`[id="${listId}"]`) });
  await popup.getByRole("option", { name: label, exact: true }).click();
  await popup.waitFor({ state: "hidden" });
  assert.equal((await trigger.innerText()).trim(), label);
}

const roles = {
  custom: "相談",
  implement: "実装（編集可）",
  test: "テスト（追記可）",
  review: "レビュー",
};
export async function member(page, index, provider, modelId, role = "custom", paths = []) {
  const title = index ? "子 " + index : "親";
  if (index) {
    await panel(page).getByRole("button", { name: "相談役の子を追加" }).click();
    if (role !== "custom") await choose(page, title + "の役割", roles[role]);
  }
  await choose(page, title + "のモデル", provider + " / " + modelId);
  const group = panel(page).getByRole("group", { name: title, exact: true });
  const scope = group.getByLabel(/^(参照|編集)対象/);
  if (paths.length) await scope.fill(paths.join("\n"));
  const pathsText = await scope.inputValue();
  assert.equal(pathsText, paths.join("\n"));
  const selected = (await group.getByLabel(title + "のモデル").innerText()).trim();
  const actualRole = index ? (await group.getByLabel(title + "の役割").innerText()).trim() : null;
  assert.equal(actualRole, index ? roles[role] : null);
  return {
    role: index ? role : "lead",
    provider,
    modelId: selected.slice(provider.length + 3),
    pathsText,
  };
}

export async function submit(page, task) {
  const input = editor(page);
  await input.click();
  await page.keyboard.insertText(task);
  await input.press("Enter");
}

export async function confirmStart(page, project, expected) {
  const dialog = page.locator('[role="dialog"], [role="alertdialog"]').filter({
    hasText: "このプロジェクトとモデルを選択して送信しますか？",
  });
  await dialog.waitFor();
  const summary = await dialog.innerText();
  for (const text of [project, ...expected])
    assert.ok(summary.includes(text), "Unexpected start summary: " + text);
  await dialog.getByRole("button", { name: /^(Confirm|確認|送信|OK)$/ }).click();
  await dialog.waitFor({ state: "hidden" });
}

export const providerButtons = (page) =>
  panel(page).locator('button[aria-label^="Select "][aria-pressed]');
export const threadRow = (page, title) =>
  page
    .locator("[data-thread-item]")
    .filter({ has: page.getByText(title, { exact: true }) })
    .locator("[data-sidebar-row]");
export const stopAll = (page) =>
  page.getByRole("button", { name: /^(Stop generation|生成を停止)$/ });
export const childStop = (page, i, model) =>
  page
    .locator("[data-chat-column]")
    .getByRole("button", { name: "#" + i + " custom · " + model + " を停止", exact: true });
export async function focusChild(page, i, model, otherModel) {
  const control = childStop(page, i, model);
  await control.focus({ timeout: 2500 });
  assert.ok(await control.evaluate((el) => el === document.activeElement));
  assert.ok(
    await childStop(page, 3 - i, otherModel).evaluate((el) => el !== document.activeElement),
  );
  assert.ok(await control.isEnabled());
  assert.ok(await childStop(page, 3 - i, otherModel).isEnabled());
}

export async function openLabs(page, first = true) {
  await page.getByRole("button", { name: /^(Settings|設定)$/ }).click();
  await page.locator('[data-app-modal] [data-settings-section="/settings/labs"]').click();
  if (first) {
    const warning = panel(page).locator('[aria-labelledby="labs-warning-title"]');
    await warning.getByRole("button", { name: /^(I understand|理解しました)$/ }).click();
    await warning.waitFor({ state: "hidden" });
  }
  await panel(page).getByRole("switch", { name: "Forge Harness を使う" }).waitFor();
}

export async function verifyProviders(page) {
  const buttons = providerButtons(page);
  await buttons.nth(3).waitFor();
  assert.equal(await buttons.count(), 4);
  const ids = await buttons.evaluateAll((nodes) =>
    nodes.map((n) => n.getAttribute("aria-label").slice(7)).sort(),
  );
  assert.deepEqual(ids, ["antigravity", "claude-code", "codex", "gemini-api"]);
  for (const id of ids) {
    await panel(page)
      .getByRole("button", { name: "Select " + id, exact: true })
      .click();
    const detail = panel(page).locator("[data-provider-detail]");
    await detail.getByRole("heading", { name: id, exact: true }).waitFor();
    assert.equal(await detail.getByRole("button", { name: "接続確認", exact: true }).count(), 1);
  }
  return ids;
}

export async function newDraft(page) {
  await page.keyboard.press("ControlOrMeta+n");
  const input = page.getByTestId("composer-editor");
  await input.and(page.locator(":focus")).waitFor();
  return input;
}

export async function selectThread(page, title) {
  const row = threadRow(page, title);
  await row.click();
  await row.and(page.locator('[aria-current="page"]')).waitFor();
  await editor(page).waitFor();
  return row;
}

export async function verifyEmpty(page) {
  await page
    .getByRole("button", { name: /^(Add project|プロジェクトを追加)$/ })
    .last()
    .waitFor();
  assert.equal(await page.locator("[data-thread-item]").count(), 0);
  assert.deepEqual((await page.evaluate(() => window.th2.send({ type: "state" }))).sessions, []);
}

export async function projectDraft(page, project) {
  const name = project.split(/[\\/]/).filter(Boolean).at(-1);
  const button = page
    .getByRole("button", { name: "New thread in " + name, exact: true })
    .or(page.getByRole("button", { name: name + " で新しいスレッド", exact: true }));
  await button.click();
  await editor(page).waitFor();
}
export async function syntheticPicker(page) {
  const trigger = page.locator("[data-chat-provider-model-picker]");
  await trigger.filter({ hasText: "synthetic" }).click();
  const picker = page.locator("[data-model-picker-content]");
  await picker.getByRole("option", { name: /synthetic/, selected: true }).waitFor();
  return picker;
}
