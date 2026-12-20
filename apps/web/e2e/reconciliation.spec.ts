// Conciliação bancária e de cartões (ADR-0059, contratos 0.78.0) com a API fictícia: o extrato enviado, as sugestões, a tarifa e o
// par desfeito. As regras e as recusas ficam em tests/finance/reconciliation.test.tsx e na API (test/commerce/bank-reconciliation.e2e.test.ts).
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ofx } from "../tests/support/ofx";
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
/** O dia de hoje em Maceió, como a API fictícia usa. */
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Maceio" }).format(new Date());

for (const [width, theme] of [
  [1440, "light"],
  [375, "dark"],
] as const) {
  test(`concilia o extrato do banco (${width} px, ${theme})`, async ({ page, context }, info) => {
    test.setTimeout(120_000);
    await useProfile(context, "financeiro");
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    const shot = async (name: string) =>
      info.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    const dialog = page.getByRole("dialog");

    await page.goto("/financeiro/conciliacao");
    await expect(page.getByRole("table", { name: "Lançamentos do banco: a conciliar" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Conferir 3 sugestões", exact: true })).toBeVisible();
    await axe(page);
    await shot("banco");

    // O extrato passa pela prévia antes de ser enviado.
    await page.getByLabel("Arquivo do extrato", { exact: true }).setInputFiles({
      name: "extrato.ofx",
      mimeType: "application/x-ofx",
      buffer: Buffer.from(
        ofx({
          from: today(),
          to: today(),
          lines: [
            { on: today(), amount: "7.77", memo: "RENDIMENTO APLICACAO" },
            { on: today(), amount: "185.02", memo: "REPASSE CARTAO" },
            { on: today(), amount: "20.00", memo: "TED EM PARTE" },
          ],
        }),
      ),
    });
    await expect(dialog.getByText("+ R$ 212,79", { exact: true })).toBeVisible();
    await axe(page);
    await shot("prévia do extrato");
    await dialog.getByRole("button", { name: "Enviar", exact: true }).click();
    await expect(page.getByText("Extrato enviado: 3 lançamentos novos.", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Conferir 3 sugestões", exact: true }).click();
    await axe(page);
    await shot("sugestões");
    await dialog.getByRole("button", { name: "Conciliar 3 lançamentos", exact: true }).click();
    await expect(page.getByText("3 lançamentos conciliados.", { exact: true })).toBeVisible();

    // A adquirente descontou um estorno do repasse: com ele, a soma fecha.
    await page.getByRole("button", { name: /^Resolver REPASSE CARTAO/ }).click();
    const what = dialog.getByLabel("O que é este dinheiro?", { exact: true });
    await what.selectOption({ label: "Repasse de cartão (1)" });
    await dialog.getByRole("checkbox", { name: /^Maquininha sintética · vence em/ }).check();
    await expect(dialog.getByRole("checkbox", { name: /estorno sintético/ })).toBeChecked();
    await expect(dialog.getByText("Igual ao valor do banco", { exact: true })).toBeVisible();
    await axe(page);
    await shot("repasse");
    await dialog.getByRole("button", { name: "Dar baixa no repasse e conciliar", exact: true }).click();
    await expect(page.getByText("Repasse baixado e conciliado.", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: /^Resolver TED EM PARTE/ }).click();
    await what.selectOption({ label: "Baixa de conta a receber (2)" });
    await dialog.getByRole("checkbox").first().check();
    await expect(dialog.getByText(/em aberto nesta conta\.$/)).toBeVisible();
    await axe(page);
    await shot("baixa parcial");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /^Resolver TARIFA PACOTE/ }).click();
    await dialog.getByLabel("O que é este dinheiro?", { exact: true }).selectOption({ label: "Despesa nova" });
    await dialog.getByLabel("Categoria", { exact: true }).selectOption({ index: 1 });
    await axe(page);
    await shot("despesa nova");
    await dialog.getByRole("button", { name: "Registrar despesa e conciliar", exact: true }).click();
    await expect(page.getByText("Despesa registrada e conciliada.", { exact: true })).toBeVisible();

    await page.getByLabel("Situação", { exact: true }).selectOption({ label: "Conciliados" });
    await page.getByRole("button", { name: /^Ver TARIFA PACOTE/ }).click();
    await dialog.getByText("Desfazer esta conciliação", { exact: true }).click();
    await dialog.getByLabel("Motivo", { exact: true }).fill("Categoria errada");
    await axe(page);
    await shot("conciliação");
    await dialog.getByRole("button", { name: "Desfazer", exact: true }).click();
    await expect(page.getByText(/^Conciliação desfeita\./)).toBeVisible();

    await page.getByRole("tab", { name: "Cartões", exact: true }).click();
    await expect(page.getByRole("table", { name: "Parcelas de cartão que vencem no mês" })).toBeVisible();
    await axe(page);
    await shot("cartões");

    await page.getByRole("tab", { name: "Documentos", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Despesas sem documento", exact: true })).toBeVisible();
    await axe(page);
    await shot("documentos");
  });
}

test("o atalho do fechamento abre a conta, e quem não tem o financeiro não entra", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto(`/financeiro/conciliacao?conta=${cid(200)}`);
  await expect(page.getByRole("heading", { name: "Banco sintético 1", exact: true })).toBeVisible();
  await useProfile(context, "recepcao");
  await page.goto("/financeiro/conciliacao");
  await expect(page.getByText("Você não tem acesso a esta área", { exact: true })).toBeVisible();
});
