// (0.57.0, ADR-0045, T-0087) Cadastro pendente do saldo inicial, com a API fictícia: lançar uma linha só com a vacina
// (sem apresentação, lote nem validade), a aprovação de outra pessoa, a lista e o detalhe sem lote inventado, completar
// parte das doses com o lote real, a nova aprovação, e a central e os alertas mostrando o que continua pendente.
// A unidade "Arapiraca" da massa de demonstração não tem movimento (implantação): é nela que o saldo inicial cabe. Só o
// administrador tem o ajuste ali, então a segunda pessoa aprova pela rota só da API fictícia
// (POST /api/v1/e2e/stock-requests/:id/approve-as-other, em e2e/support/fake-supplies-api.ts).
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { CSRF_HEADER, CSRF_HEADER_VALUE } from "@sl/contracts";
import { useProfile } from "./support/env";
test.use({ reducedMotion: "reduce", locale: "pt-BR", timezoneId: "America/Maceio" });
const ARAPIRACA = "20000000-0000-4000-8000-000000000002";
async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(async () => {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ intervals: [250, 500, 1000], timeout: 8000 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
async function settled(page: Page) {
  await expect(page.getByText(/Carregando (dados|registros)…/)).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Carregando dados" })).toHaveCount(0);
}
async function confirm(page: Page, label: string) {
  await page.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await axe(page);
  await page.getByRole("button", { name: label, exact: true }).click();
}
/** A chamada do navegador pela BFF, com o cabeçalho CSRF (como as telas). */
async function call(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ({ method, path, body, header, value }) =>
      (
        await fetch(path, {
          method,
          headers: { [header]: value, ...(body ? { "content-type": "application/json" } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        })
      ).status,
    { method, path, body, header: CSRF_HEADER, value: CSRF_HEADER_VALUE },
  );
}
async function approvalIds(page: Page): Promise<string[]> {
  const hrefs = await page
    .getByRole("link", { name: "Ver aprovação", exact: true })
    .evaluateAll((links) => links.map((a) => a.getAttribute("href") ?? ""));
  return [...new Set(hrefs.map((h) => h.split("#")[1] ?? "").filter(Boolean))];
}
for (const theme of ["light", "dark"])
  for (const width of [375, 768, 1440]) {
    test.describe(`cadastro pendente ${theme} ${width}px`, () => {
      test.beforeEach(async ({ page }) => {
        test.setTimeout(150_000);
        await page.setViewportSize({ width, height: 1000 });
        await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      });
      test("lança sem lote inventado, outra pessoa aprova, completa parte e a central mostra o resto", async ({
        page,
        context,
      }) => {
        await useProfile(context, "admin");
        await page.goto("/estoque");
        await settled(page);
        // A unidade em implantação (sem movimento), gravada no servidor como a troca do seletor.
        expect(await call(page, "PUT", "/api/v1/me/active-unit", { unitId: ARAPIRACA })).toBe(200);

        await test.step("saldo inicial só com uma linha pendente", async () => {
          await page.goto("/estoque/saldo-inicial");
          await settled(page);
          await expect(page.getByRole("combobox", { name: "Unidade ativa: Arapiraca" })).toBeVisible();
          await page.getByRole("button", { name: "Remover linha 1", exact: true }).click();
          await page.getByRole("button", { name: "Adicionar linha pendente", exact: true }).click();
          const line = page.getByRole("group", { name: "Linha pendente 1", exact: true });
          await line.getByLabel("Vacina", { exact: true }).selectOption({ label: "Influenza sintética" });
          await line.getByLabel("Descrição na planilha", { exact: true }).fill("Influenza adulto (planilha)");
          await line.getByLabel("Código no sistema antigo (opcional)", { exact: true }).fill("ANT-9");
          await line.getByLabel("Quantidade de doses", { exact: true }).fill("9");
          await line.getByLabel("Custo por dose (opcional)", { exact: true }).fill("399,00");
          await page.getByLabel("Motivo", { exact: true }).fill("Implantação do estoque (carga sintética)");
          await confirm(page, "Confirmar");
          await expect(page.getByText(/Saldo inicial enviado para aprovação\./)).toBeVisible();
        });
        const [openingId] = await approvalIds(page);
        expect(openingId).toBeTruthy();

        await test.step("a aprovação mostra a linha pendente; quem pediu não aprova", async () => {
          await page.goto(`/estoque/aprovacoes#${openingId}`);
          await settled(page);
          const card = page.locator(`article[id="${openingId}"]`);
          await expect(card.getByRole("heading", { name: "Linhas com cadastro pendente", exact: true })).toBeVisible();
          await expect(card.getByText("Influenza adulto (planilha)", { exact: true })).toBeVisible();
          await expect(card.getByText("Lote não informado", { exact: true })).toBeVisible();
          await expect(card.getByText("Validade não informada", { exact: true })).toBeVisible();
          await expect(card.getByText("Quem pediu não aprova", { exact: true })).toBeVisible();
          await axe(page);
          expect(await call(page, "POST", `/api/v1/e2e/stock-requests/${openingId}/approve-as-other`)).toBe(200);
        });

        await test.step("a lista e o aviso da implantação", async () => {
          await page.goto("/estoque/saldo-inicial");
          await settled(page);
          await expect(page.getByText(/Esta unidade tem 9 doses com cadastro pendente\./)).toBeVisible();
          await page.getByRole("link", { name: "Ver cadastros pendentes", exact: true }).click();
          await settled(page);
          await expect(page.getByRole("heading", { name: "Cadastro pendente", exact: true })).toBeVisible();
          await expect(page.getByText("9 doses pendentes", { exact: true })).toBeVisible();
          await expect(page.getByText("Lote não informado", { exact: true }).filter({ visible: true })).toHaveCount(1);
          await expect(page.getByText("Validade não informada", { exact: true }).filter({ visible: true })).toHaveCount(
            1,
          );
          await axe(page);
        });

        await test.step("completar 6 das 9 doses com o lote real", async () => {
          await page
            .getByRole("link", { name: "Influenza sintética · Influenza adulto (planilha)", exact: true })
            .filter({ visible: true })
            .click();
          await settled(page);
          await expect(page.getByRole("heading", { name: "Razão do cadastro pendente", exact: true })).toBeVisible();
          // Nenhuma ação sobre as doses pendentes além de completar o cadastro.
          await expect(page.getByRole("button", { name: /reservar|aplicar|vender|transferir|descartar/i })).toHaveCount(
            0,
          );
          const lot = page.getByRole("group", { name: "Lote real 1", exact: true });
          const product = lot.getByLabel("Apresentação", { exact: true });
          // Só as apresentações da vacina do registro (Influenza: as sintéticas 1 e 4).
          await expect(product.locator("option", { hasText: "Apresentação sintética 2" })).toHaveCount(0);
          const value = await product.locator("option", { hasText: "Apresentação sintética 1" }).getAttribute("value");
          await product.selectOption(value!);
          await lot.getByLabel("Lote", { exact: true }).fill("E2E-PEND-1");
          await lot.getByLabel("Validade (aaaa-mm-dd ou mês/ano)", { exact: true }).fill("12/2099");
          await lot.getByLabel("Doses", { exact: true }).fill("6");
          await expect(page.getByText("Continuarão pendentes: 3 doses", { exact: true })).toBeVisible();
          await page.getByLabel("Motivo", { exact: true }).fill("Apresentação conferida na caixa");
          const preview = page.getByRole("region", { name: "Prévia da distribuição" });
          await expect(preview).toContainText("Distribuídas");
          await expect(preview).toContainText("Parcial");
          await expect(preview).toContainText("6");
          if (process.env.CCA_ESTOQUE_CAPTURAS === "1") {
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({
              path: test.info().outputPath("regularizacao.png"),
              fullPage: true,
              animations: "disabled",
            });
          }
          await confirm(page, "Completar o cadastro");
          await expect(page.getByText(/Pedido enviado para aprovação de outra pessoa\./)).toBeVisible();
          const completionId = (await approvalIds(page)).find((id) => id !== openingId);
          expect(completionId).toBeTruthy();
          await expect(page.getByText("Já há um pedido aguardando aprovação.", { exact: false })).toBeVisible();
          await axe(page);
          expect(await call(page, "POST", `/api/v1/e2e/stock-requests/${completionId}/approve-as-other`)).toBe(200);
          await page.reload();
          await settled(page);
          await expect(page.getByText("Doses restantes de iniciais: 3 de 9", { exact: true })).toBeVisible();
          await expect(
            page.getByRole("cell", { name: "Apresentação sintética 1 · E2E-PEND-1", exact: true }),
          ).toBeVisible();
          await axe(page);
        });

        await test.step("a central e os alertas mostram o que continua pendente", async () => {
          await page.goto("/estoque/atual");
          await settled(page);
          await expect(
            page
              .getByText(/Cadastro pendente/)
              .filter({ visible: true })
              .first(),
          ).toBeVisible();
          await axe(page);
          await page.goto("/estoque/alertas");
          await settled(page);
          await expect(page.getByRole("link", { name: /3 doses com cadastro pendente/ })).toBeVisible();
          await axe(page);
        });
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain(
          "Influenza adulto",
        );
      });
    });
  }
