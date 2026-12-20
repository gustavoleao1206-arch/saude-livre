// Apuração de CBS e IBS e retenções na fonte (ADR-0057, contratos 0.76.0) com a API fictícia. O fechamento, que só existe desde
// 2027, é coberto em tests/fiscal/assessments.test.tsx com a data de 2027; aqui o mês é dezembro de 2026, o ano de teste.
// O arquivo das retenções fica em tests/fiscal/withholdings.test.tsx e na API (test/commerce/withholdings.e2e.test.ts).
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });
const cid = (n: number) => `90000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await expect(async () => {
    const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ intervals: [250, 500, 1000], timeout: 8000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const [width, theme] of [
  [1440, "light"],
  [375, "dark"],
] as const) {
  test(`confere a apuração e as retenções (${width} px, ${theme})`, async ({ page, context }, info) => {
    test.setTimeout(120_000);
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    const shot = async (name: string) =>
      info.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });

    await page.goto("/fiscal/apuracao");
    await page.getByLabel("Mês", { exact: true }).fill("2026-12");
    await expect(page.getByRole("table", { name: "CBS e IBS de dezembro de 2026" })).toBeVisible();
    await expect(page.getByText(/2026 é ano de teste/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Fechar a apuração/ })).toHaveCount(0);
    await page.getByLabel("Valor da aplicação por dose", { exact: true }).fill("30,00");
    await page.getByRole("button", { name: "Comparar", exact: true }).click();
    await expect(page.getByRole("table", { name: "Imposto com a vacina junto e separada" })).toBeVisible();
    await axe(page);
    await shot("apuração");

    // O contrato liga a retenção, com o motivo.
    await page.goto(`/empresas/contratos/${cid(1011)}`);
    await expect(page.getByRole("heading", { name: "Retenção na fonte", exact: true })).toBeVisible();
    await expect(page.getByText("Sem retenção: o cliente paga o valor cheio.")).toBeVisible();
    await page.getByRole("button", { name: "Alterar retenção", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Quem contrata", { exact: true }).selectOption("private");
    await dialog.getByLabel("Onde as doses são aplicadas", { exact: true }).selectOption("clinic");
    await dialog.getByLabel("CSLL (%)", { exact: true }).fill("1,00");
    await dialog.getByLabel("Motivo", { exact: true }).fill("Cláusula 4 do contrato");
    await axe(page);
    await shot("retenção do contrato");
    await dialog.getByRole("button", { name: "Salvar retenção", exact: true }).click();
    await expect(page.getByText("O cliente retém CSLL 1,00%.")).toBeVisible();
    await axe(page);

    // A fatura da empresa traz a sugestão, e a baixa guarda o tributo retido.
    await page.goto("/financeiro/receber");
    await page.getByRole("combobox", { name: "Origem", exact: true }).selectOption("sale_invoice");
    await page.getByRole("table").getByRole("link").first().click();
    await expect(page.getByText(/O contrato sugere reter na próxima baixa: CSLL/)).toBeVisible();
    await page.getByRole("button", { name: "Baixar título", exact: true }).click();
    await expect(dialog.getByLabel("CSLL retido · linha 1", { exact: true })).not.toHaveValue("0,00");
    await dialog.getByLabel("Conta da baixa", { exact: true }).selectOption(cid(200));
    await axe(page);
    await shot("baixa");
    await dialog.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
    await dialog.getByRole("button", { name: "Confirmar baixa", exact: true }).click();
    await expect(page.getByRole("table", { name: "Linhas do lote" })).toContainText("CSLL R$");
    await axe(page);

    await page.goto("/fiscal/retencoes");
    await expect(page.getByRole("table", { name: "Retido por clientes" })).toContainText("CSLL R$");
    await axe(page);
    await shot("retenções");
  });
}

test("o Gerente vê as retenções da unidade dele, e não a apuração", async ({ page, context }) => {
  await useProfile(context, "gerente");
  const calls: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/v1/fiscal/assessments")) calls.push(r.url());
  });
  await page.goto("/fiscal/apuracao");
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
  await page.goto("/fiscal/retencoes");
  await expect(page.getByRole("heading", { level: 1, name: "Retenções na fonte", exact: true })).toBeVisible();
  const menu = page.getByRole("navigation", { name: "Navegação principal" });
  await expect(menu.getByRole("link", { name: "Apuração de CBS e IBS" })).toHaveCount(0);
  expect(calls).toEqual([]);
});
