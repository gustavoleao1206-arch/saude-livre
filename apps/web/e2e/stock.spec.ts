import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { CSRF_HEADER, CSRF_HEADER_VALUE, nfeAccessKeyCheckDigit } from "@sl/contracts";
import { WEB_ORIGIN, useProfile } from "./support/env";
test.use({ reducedMotion: "reduce" });
async function axe(page: Page) {
  await page.mouse.move(0, 0);
  // Volta ao topo: o foco na mensagem de resultado rola a página, e o menu do estoque passa por baixo da barra fixa,
  // onde o axe (target-size) conta os botões da barra como obstrução (CI 46317021604, 375 px).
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
}
async function confirm(page: Page, label = "Confirmar", scope: Page | Locator = page.getByRole("dialog")) {
  await scope.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await axe(page);
  await scope.getByRole("button", { name: label, exact: true }).click();
}
async function nav(page: Page, name: string) {
  await page.getByRole("navigation", { name: "Estoque", exact: true }).getByRole("link", { name, exact: true }).click();
  await settled(page);
}
function xml() {
  const prefix = "2726111122233300018155001000001234100001234",
    accessKey = prefix + nfeAccessKeyCheckDigit(prefix);
  return `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${accessKey}" versao="4.00"><ide><mod>55</mod><serie>1</serie><nNF>1234</nNF><dhEmi>2026-11-13T09:00:00-03:00</dhEmi></ide><emit><CNPJ>11222333000181</CNPJ></emit><dest><CNPJ>11222333000181</CNPJ></dest><det nItem="1"><prod><cEAN>7891234567895</cEAN><xProd>Vacina sintética</xProd><uCom>CX</uCom><qCom>2.0000</qCom><vProd>300.00</vProd><rastro><nLote>E2E-A</nLote><qLote>1.000</qLote><dVal>2099-06-30</dVal></rastro><rastro><nLote>E2E-B</nLote><qLote>1.000</qLote><dVal>2099-08-31</dVal></rastro></prod></det><total><ICMSTot><vNF>300.00</vNF></ICMSTot></total></infNFe></NFe></nfeProc>`;
}
for (const theme of ["light", "dark"])
  for (const width of [375, 768, 1440]) {
    test.describe(`estoque ${theme} ${width}px`, () => {
      test.beforeEach(async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width, height: 1000 });
        await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      });
      test("recebe XML com dois lotes como Aplicador", async ({ page, context }) => {
        await useProfile(context, "aplicador");
        await page.goto("/estoque/recebimentos/novo");
        await page
          .getByLabel("Enviar a nota (XML, PDF ou foto)", { exact: true })
          .setInputFiles({ name: "sintetica.xml", mimeType: "text/xml", buffer: Buffer.from(xml()) });
        await expect(page.getByText(/Dados importados/)).toBeVisible();
        await expect(page.getByLabel("Fornecedor identificado pelo CNPJ", { exact: true })).toHaveValue(/.+/);
        const order = page.getByLabel("Item do pedido (opcional)", { exact: true });
        await expect(order.locator("option").filter({ hasText: /Pedido 3/ })).toHaveCount(1);
        const value = await order
          .locator("option")
          .filter({ hasText: /Pedido 3/ })
          .getAttribute("value");
        await order.selectOption(value!);
        await page.getByLabel("Temperatura de chegada (°C)", { exact: true }).fill("5");
        await expect(page.getByLabel("Doses do lote 1", { exact: true })).toHaveValue("10");
        await expect(page.getByLabel("Doses do lote 2", { exact: true })).toHaveValue("10");
        await confirm(page, "Confirmar recebimento", page);
        await expect(page.getByRole("heading", { name: "Detalhes do recebimento", exact: true })).toBeVisible();
        await expect(page.getByRole("cell", { name: "E2E-A", exact: true })).toBeVisible();
        await expect(page.getByRole("cell", { name: "E2E-B", exact: true })).toBeVisible();
        await axe(page);
        expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain(
          "nfeProc",
        );
      });
      test("lê a DANFE (foto ou PDF) e recebe como Aplicador", async ({ page, context }) => {
        await useProfile(context, "aplicador");
        await page.goto("/estoque/recebimentos/novo");
        await settled(page);
        // A API fictícia devolve uma nota sintética do fornecedor do pedido, com um lote de 2 caixas.
        await page
          .getByLabel("Enviar a nota (XML, PDF ou foto)", { exact: true })
          .setInputFiles({ name: "danfe.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 sintética") });
        await expect(page.getByText(/Nota lida\./)).toBeVisible();
        await expect(page.getByLabel("Fornecedor identificado pelo CNPJ", { exact: true })).toHaveValue(/.+/);
        const order = page.getByLabel("Item do pedido (opcional)", { exact: true });
        const value = await order
          .locator("option")
          .filter({ hasText: /Pedido 3/ })
          .getAttribute("value");
        await order.selectOption(value!);
        await page.getByLabel("Temperatura de chegada (°C)", { exact: true }).fill("5");
        await expect(page.getByLabel("Doses do lote 1", { exact: true })).toHaveValue("20");
        await axe(page);
        await confirm(page, "Confirmar recebimento", page);
        await expect(page.getByRole("heading", { name: "Detalhes do recebimento", exact: true })).toBeVisible();
        await expect(page.getByRole("cell", { name: /^DANFE\d+$/ })).toBeVisible();
      });
      test("arquivo que não é XML, PDF nem foto: o erro junto do botão, sem ler", async ({ page, context }) => {
        await useProfile(context, "aplicador");
        await page.goto("/estoque/recebimentos/novo");
        await settled(page);
        const reads: string[] = [];
        page.on("request", (r) => {
          if (new URL(r.url()).pathname.endsWith("/read-document")) reads.push(r.url());
        });
        await page
          .getByLabel("Enviar a nota (XML, PDF ou foto)", { exact: true })
          .setInputFiles({ name: "planilha.xlsx", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("x") });
        await expect(page.getByRole("alert").filter({ hasText: /XML, o PDF ou a foto/ })).toBeVisible();
        expect(reads).toEqual([]);
        await axe(page);
      });
      test("perda acima do limite e aprovação por outra pessoa", async ({ page, context }) => {
        await useProfile(context, "aplicador");
        // ADR-0045 (T-0075): os cartões de lote ficam em "Lotes e vencimentos".
        await page.goto("/estoque/lotes");
        await settled(page);
        const lot = page.locator("article").filter({ has: page.getByRole("heading", { name: /· DEMO-1$/ }) });
        await lot.getByRole("button", { name: /^Ações: Lote DEMO-1/ }).click();
        await page.getByRole("menuitem", { name: "Excluir" }).click();
        await page.getByLabel("Quantidade de doses", { exact: true }).fill("11");
        await confirm(page);
        await expect(page.getByText(/Acima do limite de 10 doses no dia/)).toBeVisible();
        await axe(page);
        await useProfile(context, "gerente");
        await nav(page, "Aprovações");
        const request = page.locator("article").filter({ hasText: "11 doses" });
        await request.getByRole("button", { name: /^Aprovar pedido / }).click();
        await confirm(page);
        await expect(page.getByText("Pedido aprovado e estoque atualizado", { exact: true })).toBeVisible();
        await axe(page);
      });
      test("bloqueia e libera doses manualmente", async ({ page, context }) => {
        await useProfile(context, "aplicador");
        // ADR-0045 (T-0075): os cartões de lote ficam em "Lotes e vencimentos".
        await page.goto("/estoque/lotes");
        await settled(page);
        const lot = page.locator("article").filter({ has: page.getByRole("heading", { name: /· DEMO-1$/ }) });
        await lot.getByRole("button", { name: "Bloquear", exact: true }).click();
        await page.getByLabel("Quantidade de doses", { exact: true }).fill("5");
        await page.getByLabel("Motivo", { exact: true }).fill("Conferência E2E");
        await confirm(page);
        await expect(page.getByText("Doses bloqueadas", { exact: true })).toBeVisible();
        await nav(page, "Bloqueios");
        await page
          .locator("article")
          .filter({ hasText: "Conferência E2E" })
          .getByRole("button", { name: /^Ações: / })
          .click();
        await page.getByRole("menuitem", { name: "Excluir" }).click();
        await page.getByLabel("Motivo da liberação", { exact: true }).fill("Conferência concluída");
        await confirm(page);
        await expect(page.locator("article").filter({ hasText: "Conferência E2E" })).toHaveCount(0);
        await expect(page.getByRole("status").filter({ hasText: "Doses liberadas" })).toBeFocused();
        await axe(page);
      });
      test("inventário cego até aprovação", async ({ page, context }) => {
        await useProfile(context, "aplicador");
        await page.goto("/estoque/inventarios");
        await page.getByRole("button", { name: "Abrir inventário", exact: true }).click();
        await confirm(page);
        await expect(page.getByText(/Contagem cega:/)).toBeVisible();
        await settled(page);
        const counts = page.getByRole("spinbutton", { name: /doses contadas/ });
        expect(await counts.count()).toBeGreaterThan(0);
        for (let i = 0; i < (await counts.count()); i++) {
          const name = await counts.nth(i).getAttribute("id");
          expect(name).toBeTruthy();
          // Sementes: lotes DEMO têm 100 doses (o DEMO-6, 98: a quebra de 2 doses da etapa 4 do ADR-0045);
          // recebimentos NF-DEMO têm 10.
          const label = await page.locator(`label[for="${name}"]`).textContent();
          await counts.nth(i).fill(label?.includes("NF-DEMO") ? "10" : label?.includes("Lote DEMO-6 ") ? "98" : "100");
        }
        await expect(page.getByRole("columnheader", { name: /Esperado|Diferença/ })).toHaveCount(0);
        await confirm(page, "Salvar contagem parcial", page);
        await expect(page.getByText("Contagem parcial salva", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Submeter contagem", exact: true }).click();
        await confirm(page);
        await expect(page.getByText("Inventário submetido para aprovação", { exact: true })).toBeVisible();
        await expect(page.getByRole("columnheader", { name: "Esperado", exact: true })).toHaveCount(0);
        await axe(page);
        await useProfile(context, "gerente");
        await nav(page, "Inventários");
        await page.getByRole("link", { name: /^Inventário .* — / }).click();
        await expect(page.getByRole("columnheader", { name: "Esperado", exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Aprovar inventário", exact: true }).click();
        await confirm(page);
        await expect(page.getByText("Inventário aprovado e ajustes registrados", { exact: true })).toBeVisible();
        await axe(page);
      });
      test("conferência do dia com os lotes do dia primeiro e o frasco multidose aberto (ADR-0038)", async ({
        page,
        context,
      }) => {
        await useProfile(context, "aplicador");
        await page.goto("/estoque/inventarios");
        await settled(page);
        await page.getByRole("button", { name: "Conferir o dia", exact: true }).click();
        await expect(page).toHaveURL(/\/estoque\/inventarios\/[^/#]+#contagem$/);
        await settled(page);
        const day = page.getByRole("region", { name: "Lotes do dia" });
        await expect(day.getByText("Conte todos os lotes do dia", { exact: true })).toBeVisible();
        // A semente tem um frasco aberto no DEMO-2.
        await expect(day.getByText("Frasco aberto", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Outros lotes (opcional)" })).toHaveAttribute(
          "aria-expanded",
          "false",
        );
        await expect(page.getByRole("columnheader", { name: /Esperado|Diferença/ })).toHaveCount(0);
        await page.screenshot({ path: test.info().outputPath("conferencia-do-dia.png"), fullPage: true });
        await axe(page);
        await page.getByRole("button", { name: "Submeter contagem", exact: true }).click();
        await confirm(page);
        await expect(page.getByRole("alert").filter({ hasText: /^Falta contar \d+ lotes? do dia\.$/ })).toBeVisible();
        await axe(page);

        await page.goto("/estoque/lotes#frascos-abertos");
        await settled(page);
        const vial = page.locator("#frascos-abertos article").filter({ hasText: "Lote DEMO-2" });
        await expect(vial.getByText("3 de 10 doses usadas", { exact: true })).toBeVisible();
        await expect(vial.getByText("Restam 7 doses", { exact: true })).toBeVisible();
        await expect(vial.getByText(/^Vence às \d{2}:\d{2}$/)).toBeVisible();
        await vial.scrollIntoViewIfNeeded();
        await page.screenshot({ path: test.info().outputPath("frascos-abertos.png"), fullPage: true });
        await axe(page);
      });
      test("leitura fora da faixa e bloqueio por excursão", async ({ page, context }) => {
        await useProfile(context, "gerente");
        await page.goto("/estoque/cadeia-de-frio");
        await page.getByRole("link", { name: "Câmara sintética 2", exact: true }).click();
        await page.getByRole("button", { name: "Registrar leitura", exact: true }).click();
        await page.getByLabel("Temperatura atual (°C)", { exact: true }).fill("9");
        await page.getByLabel("Temperatura mínima (°C)", { exact: true }).fill("3");
        await page.getByLabel("Temperatura máxima (°C)", { exact: true }).fill("10");
        await confirm(page);
        await expect(page.getByText("Leitura registrada fora da faixa", { exact: true })).toBeVisible();
        await page.reload();
        await page.locator("article").getByRole("button", { name: "Bloquear lotes por excursão", exact: true }).click();
        await page
          .getByRole("dialog")
          .getByLabel(/^DEMO-1 ·/)
          .check();
        await confirm(page);
        await expect(page.getByText("1 lote bloqueado por excursão", { exact: true })).toBeVisible();
        await nav(page, "Bloqueios");
        await expect(page.locator("article").filter({ hasText: "DEMO-1" })).toContainText("Excursão de temperatura");
        await axe(page);
      });
      test("Aplicador corrige leitura fora da faixa e Gerente confirma a correção", async ({ page, context }) => {
        await useProfile(context, "aplicador");
        await page.goto("/estoque/cadeia-de-frio");
        await page.getByRole("link", { name: "Câmara sintética 1", exact: true }).click();
        await page
          .getByRole("button", { name: /^Ações: Leitura/ })
          .first()
          .click();
        await page.getByRole("menuitem", { name: "Alterar" }).click();
        await page.getByLabel("Temperatura atual (°C)", { exact: true }).fill("5");
        await page.getByLabel("Temperatura máxima (°C)", { exact: true }).fill("7");
        await page.getByLabel("Motivo da correção", { exact: true }).fill("Erro de digitação na leitura");
        await confirm(page);
        await expect(page.getByText("Aguardando confirmação de outra pessoa", { exact: true })).toBeVisible();
        await expect(
          page.getByText("A confirmação é de outra pessoa com permissão de liberar a qualidade", { exact: true }),
        ).toBeVisible();
        await expect(page.getByRole("button", { name: "Confirmar correção", exact: true })).toHaveCount(0);
        await axe(page);
        await useProfile(context, "gerente");
        await page.reload();
        await page.getByRole("button", { name: "Confirmar correção", exact: true }).click();
        await expect(page.getByRole("dialog")).toContainText("Erro de digitação na leitura");
        await confirm(page);
        await expect(page.getByRole("status").filter({ hasText: "Correção confirmada" })).toBeFocused();
        await expect(page.getByText("Aguardando confirmação de outra pessoa", { exact: true })).toHaveCount(0);
        const confirmed = page.locator("article p").filter({ hasText: /^Confirmada por/ });
        await expect(confirmed).toContainText("Bruno Modelo");
        await expect(confirmed).toContainText(/\d{2}\/\d{2}\/\d{4}/);
        await expect(page.getByRole("button", { name: "Confirmar correção", exact: true })).toHaveCount(0);
        await axe(page);
        await page.reload();
        await expect(confirmed).toBeVisible();
        await expect(page.getByRole("link", { name: "Leitura corrigida — ver correção", exact: true })).toBeVisible();
      });
      test("central do estoque: painel, estoque atual com o painel lateral e lotes (ADR-0045)", async ({
        page,
        context,
      }) => {
        await useProfile(context, "admin");
        // O nome da vacina dos lotes DEMO, pelo título do cartão do lote ("<vacina> · DEMO-1").
        await page.goto("/estoque/lotes");
        await settled(page);
        const demo = page.getByRole("heading", { name: /· DEMO-1$/ }).first();
        await expect(demo).toBeVisible();
        const vaccine = (await demo.innerText()).replace(/ · DEMO-1$/, "");
        await page.screenshot({ path: test.info().outputPath("central-lotes.png"), fullPage: true });
        await axe(page);

        await page.goto("/estoque");
        await settled(page);
        await expect(page.getByRole("heading", { name: "Quantidades" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Valores" })).toBeVisible();
        await expect(page.getByText(/^Atualizado às \d{2}:\d{2}$/)).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("central-painel.png"), fullPage: true });
        await axe(page);
        // O cartão leva à lista filtrada.
        await page.getByRole("link", { name: /^Doses físicas/ }).click();
        await expect(page).toHaveURL(/\/estoque\/atual\?/);
        await settled(page);
        await page
          .getByRole("button", { name: new RegExp(`^${vaccine.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) })
          .filter({ visible: true })
          .first()
          .click();
        const sheet = page.getByRole("dialog");
        await expect(sheet.getByRole("heading", { name: vaccine, exact: true })).toBeVisible();
        await expect(sheet.getByText(/DEMO-1/).first()).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("central-estoque-atual.png"), fullPage: true });
        await axe(page);
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);

        // O aplicador não vê dinheiro.
        await useProfile(context, "aplicador");
        await page.goto("/estoque");
        await settled(page);
        await expect(page.getByRole("heading", { name: "Quantidades" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Valores" })).toHaveCount(0);
        await expect(page.locator("main")).not.toContainText("R$");
      });
      test("automação do estoque: consulta pelo leitor, reservas, saídas e códigos do fornecedor (ADR-0045, etapa 2)", async ({
        page,
        context,
      }) => {
        await useProfile(context, "admin");
        // Uma perda pequena pela própria API (fora do limite de aprovação), para a tela de saídas ter um lançamento.
        const headers = { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: WEB_ORIGIN };
        const me = await (await context.request.get("/api/v1/me", { headers })).json();
        const unitId = me.activeUnitId as string;
        const balances = await (
          await context.request.get(`/api/v1/stock/balances?unitId=${unitId}`, { headers })
        ).json();
        const demo1 = (balances.items as { lot: { id: string; lotNumber: string }; available: number }[]).find(
          (b) => b.lot.lotNumber === "DEMO-1" && b.available > 0,
        )!;
        const loss = await context.request.post("/api/v1/stock/losses", {
          headers: { ...headers, "Idempotency-Key": `e2e-${test.info().testId}-${Date.now()}` },
          data: { unitId, lotId: demo1.lot.id, doses: 1, reason: "broken" },
        });
        expect(loss.status()).toBe(201);

        // A consulta pelo código na lista de lotes: o leitor digita e manda Enter; o código não vai para a URL.
        await page.goto("/estoque/lotes");
        await settled(page);
        const reader = page.getByLabel("Código do frasco ou da caixa", { exact: true });
        await reader.fill("DEMO-1");
        await reader.press("Enter");
        const result = page.getByLabel("Resultado da consulta pelo código", { exact: true });
        await expect(result.getByRole("heading", { name: /Lote DEMO-1$/ }).first()).toBeVisible();
        await expect(reader).toHaveValue("");
        expect(page.url()).not.toContain("DEMO-1");
        await page.screenshot({ path: test.info().outputPath("automacao-consulta.png"), fullPage: true });
        await axe(page);

        // Reservas: o resumo, os avisos e o link para a agenda (a reserva não é saída física).
        await nav(page, "Reservas");
        await expect(page.getByRole("heading", { name: "Reservas ativas", exact: true })).toBeVisible();
        await expect(page.getByText("Maria Sintética da Silva")).toBeVisible();
        await expect(page.getByRole("link", { name: "Abrir na agenda" }).first()).toHaveAttribute(
          "href",
          /^\/agendamentos\/[0-9a-f-]{36}$/,
        );
        await page.screenshot({ path: test.info().outputPath("automacao-reservas.png"), fullPage: true });
        await axe(page);

        // Saídas: o período padrão vai para a URL; a perda aparece com o motivo e o custo (o admin vê valores).
        await nav(page, "Saídas");
        await expect(page.getByLabel("De", { exact: true })).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
        await expect(page.getByText(/^Estornos de aplicação:/)).toBeVisible();
        await page.getByRole("combobox", { name: "Tipo", exact: true }).selectOption("loss");
        await expect(page).toHaveURL(/tipo=loss/);
        await expect(page.getByRole("heading", { name: /· Quebra/ }).first()).toBeVisible();
        await expect(page.getByText(/Custo por dose:/).first()).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("automacao-saidas.png"), fullPage: true });
        await axe(page);

        // Códigos do fornecedor: só com a permissão de catálogo da rede.
        await nav(page, "Códigos do fornecedor");
        await expect(page.getByRole("heading", { name: "Vínculos memorizados", exact: true })).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("automacao-codigos.png"), fullPage: true });
        await axe(page);

        // O aplicador não vê o link dos códigos nem valores nas saídas.
        await useProfile(context, "aplicador");
        await page.goto("/estoque/saidas");
        await settled(page);
        await expect(page.getByText(/^Estornos de aplicação:/)).toBeVisible();
        await expect(page.locator("main")).not.toContainText("R$");
        await expect(
          page
            .getByRole("navigation", { name: "Estoque", exact: true })
            .getByRole("link", { name: "Códigos do fornecedor" }),
        ).toHaveCount(0);
      });
      test("resultados: margens do CNPJ, rentabilidade, simulador de preço e curva ABC (ADR-0045, etapa 3)", async ({
        page,
        context,
      }) => {
        await useProfile(context, "admin");
        // Sem margens cadastradas, a contribuição fica vazia ("—" com o motivo para leitor de tela), sem alargar a
        // página.
        await page.goto("/estoque/rentabilidade");
        await settled(page);
        await expect(page.getByRole("heading", { name: "Resumo do período", exact: true })).toBeVisible();
        await axe(page);
        // Margens e tributos: sem cadastro, a contribuição fica vazia; o cadastro não muda preço nenhum.
        await page.goto("/estoque/margens");
        await settled(page);
        await expect(
          page.getByText("Não cadastrado: a margem de contribuição fica vazia até cadastrar").first(),
        ).toBeVisible();
        await page.getByRole("button", { name: "Cadastrar · Saúde Livre Alagoas · CNPJ demo 01" }).click();
        const form = page.getByRole("dialog");
        await form.getByLabel("Tributos sobre a venda (%)", { exact: true }).fill("10");
        await form.getByLabel("Comissões (%)", { exact: true }).fill("5");
        await form.getByLabel("Meta de margem de contribuição (%)", { exact: true }).fill("40");
        await form.getByLabel("Margem mínima (%)", { exact: true }).fill("30");
        await axe(page);
        await form.getByRole("button", { name: "Salvar", exact: true }).click();
        await expect(page.getByText("Parâmetros salvos. Nenhum preço foi alterado.")).toBeVisible();
        await expect(page.getByRole("button", { name: "Alterar · Saúde Livre Alagoas · CNPJ demo 01" })).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("resultados-margens.png"), fullPage: true });
        await axe(page);

        // Rentabilidade: estimativas marcadas, tabela por vacina e o simulador (não grava preço).
        await nav(page, "Rentabilidade");
        await expect(page.getByRole("heading", { name: "Resumo do período", exact: true })).toBeVisible();
        await expect(page.getByText("Estimativa").first()).toBeVisible();
        await expect(page.getByRole("region", { name: "Rentabilidade por vacina" })).toBeVisible();
        await expect(page.getByRole("link", { name: "Alterar na tabela de preços" }).first()).toHaveAttribute(
          "href",
          "/vendas/precos",
        );
        await page.screenshot({ path: test.info().outputPath("resultados-rentabilidade.png"), fullPage: true });
        await axe(page);
        await page.getByRole("button", { name: "Simular preço · Influenza sintética" }).click();
        const simulator = page.getByRole("dialog");
        await expect(simulator.getByText("Simulação: não altera o preço")).toBeVisible();
        const result = simulator.getByRole("region", { name: "Resultado da simulação" });
        await expect(result).toBeVisible();
        await expect(simulator.getByRole("combobox", { name: "Crédito parcelado", exact: true })).toHaveValue(
          "installment_merchant",
        );
        await simulator.getByLabel("Desconto a simular (%)", { exact: true }).fill("10");
        await expect(result.getByText("Preço com desconto")).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("resultados-simulador.png"), fullPage: true });
        await axe(page);
        await page.keyboard.press("Escape");
        await expect(simulator).toHaveCount(0);

        // Curva ABC: critério em dinheiro para quem vê custos; classes e a tabela do Pareto.
        await nav(page, "Curva ABC");
        await page.getByRole("combobox", { name: "Critério", exact: true }).selectOption("capital");
        await expect(page.getByRole("table", { name: "Curva ABC por vacina" })).toBeVisible();
        await expect(page.getByText("1 vacina", { exact: true }).first()).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("resultados-curva-abc.png"), fullPage: true });
        await axe(page);

        // O Aplicador não vê a rentabilidade nem as margens, e a curva dele só tem critérios em doses.
        await useProfile(context, "aplicador");
        await page.goto("/estoque/curva-abc");
        await settled(page);
        const nav2 = page.getByRole("navigation", { name: "Estoque", exact: true });
        await expect(nav2.getByRole("link", { name: "Rentabilidade" })).toHaveCount(0);
        await expect(nav2.getByRole("link", { name: "Margens e tributos" })).toHaveCount(0);
        await expect(page.getByRole("option", { name: "Capital investido" })).toHaveCount(0);
        await expect(page.locator("main")).not.toContainText("R$");
      });
      test("subnavegação, estados e formulários", async ({ page, context }) => {
        await useProfile(context, "admin");
        await page.goto("/estoque");
        await settled(page);
        await axe(page);
        for (const label of [
          "Estoque atual",
          "Lotes e vencimentos",
          "Recebimentos",
          "Saídas",
          "Reservas",
          "Aprovações",
          "Bloqueios",
          "Recolhimentos",
          "Inventários",
          "Saldo inicial",
          "Mínimo, ideal e máximo",
          "Códigos do fornecedor",
          "Cadeia de frio",
        ]) {
          await nav(page, label);
          await axe(page);
        }
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      });
    });
  }
