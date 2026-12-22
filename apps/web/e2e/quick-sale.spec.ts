import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { useProfile } from "./support/env";

test.skip(process.env.SALES_DESK_UNITS !== "*", "A nova frente de caixa deve estar ativa nas unidades sintéticas.");
test.use({ reducedMotion: "reduce" });

for (const width of [390, 1440]) {
  test(`Nova venda · edição, recuperação e conferência de pagamento · ${width}px`, async ({ page, context }) => {
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height: 930 });
    const creates: string[] = [];
    const confirmations: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "POST") return;
      const path = new URL(request.url()).pathname;
      if (path === "/api/v1/sales") creates.push(path);
      if (/^\/api\/v1\/sales\/[^/]+\/confirm$/.test(path)) confirmations.push(path);
    });
    await page.goto("/vendas/nova");
    await page.getByRole("combobox", { name: "Paciente para novos itens" }).fill("Ana Família");
    // Com a ficha nova (ADR-0065), a opção traz também o nascimento e o CPF mascarado.
    await page.getByRole("option", { name: /^Ana Família Exemplo/ }).click();
    await page.getByRole("button", { name: "O pagador é o paciente" }).click();
    const field = page.getByRole("combobox", { name: /Buscar vacina/ });
    await field.fill("taxa domiciliar");
    await expect(page.getByRole("option", { name: /Taxa domiciliar sintética/ })).toBeVisible();
    await field.press("Enter");
    const row = page.getByRole("article", { name: /Taxa domiciliar/ });
    await expect(row).toBeVisible();
    await expect(row.getByText(/RNDS|lote|vacina|Aplicar agora/i)).toHaveCount(0);
    await row.getByLabel("Quantidade do item 1").fill("2");
    await row.getByLabel("Quantidade do item 1").blur();
    await expect(page.getByText("Rascunho salvo", { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/vendas\/nova\?rascunho=[0-9a-f-]{36}$/);
    expect(creates).toHaveLength(1);
    expect(confirmations).toHaveLength(0);
    await page.reload();
    await expect(row.getByLabel("Quantidade do item 1")).toHaveValue("2");
    await expect(page.getByText("Rascunho salvo", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
    await page.getByRole("button", { name: "Confirmar venda", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const submit = dialog.getByRole("button", { name: "Confirmar operação" });
    await expect(submit).toBeDisabled();
    await dialog.getByLabel("Conferi os dados e confirmo esta operação").check();
    const duplicate = dialog.getByLabel(/Conferi o que já foi contratado/);
    if (await duplicate.count()) await duplicate.check();
    await submit.click();
    await expect(page).toHaveURL(/\/vendas\/[0-9a-f-]{36}(\?acao=receber)?$/);
    expect(creates).toHaveLength(1);
    expect(confirmations).toHaveLength(1);
  });
}

test("Nova venda no celular: o toque no fim da tela não se perde quando a barra do total reaparece", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/vendas/nova");
  const field = page.getByRole("combobox", { name: /Buscar vacina/ });
  await field.fill("taxa domiciliar");
  const option = page.getByRole("option", { name: /Taxa domiciliar sintética/ });
  await expect(option).toBeVisible();
  // Com o cursor na busca, a barra do total fica escondida, e a opção pode estar bem onde ela aparece.
  await expect(page.getByText("Total", { exact: true }).last()).toBeHidden();
  await option.evaluate((o) => o.scrollIntoView({ block: "end" }));
  const box = (await option.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(844 - 65);
  await page.mouse.click(box.x + box.width / 2, 844 - 30);
  await expect(page.getByRole("article", { name: /Taxa domiciliar/ })).toBeVisible();
  // Fora do campo, a barra volta.
  await field.blur();
  await expect(page.getByText("Total", { exact: true }).last()).toBeVisible();
});
