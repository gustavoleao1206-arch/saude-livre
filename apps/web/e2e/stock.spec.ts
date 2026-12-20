import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { CSRF_HEADER, CSRF_HEADER_VALUE, nfeAccessKeyCheckDigit } from "@sl/contracts";
import { PRODUCTION_BUILD, WEB_ORIGIN, useProfile } from "./support/env";
const newCenter = (process.env.STOCK_CENTRAL_UNITS ?? (PRODUCTION_BUILD ? "" : "*")) === "*";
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
  const navigation = page.getByRole("navigation", { name: "Estoque", exact: true });
  if (newCenter) {
    const groups: Record<string, string[]> = {
      Estoque: ["Visão geral", "Estoque atual", "Lotes e vencimentos", "Cadastro pendente", "Alertas"],
      Movimentações: ["Recebimentos", "Transferências", "Reservas", "Saídas", "Histórico"],
      Inteligência: [
        "Indicadores e resumo diário",
        "Gráficos",
        "Curva ABC",
        "Custo médio",
        "Rentabilidade",
        "Margens e tributos",
        "Relatórios programados",
        "Assistente",
      ],
      Configurações: [
        "Saldo inicial",
        "Códigos do fornecedor",
        "Mínimo, ideal e máximo",
        "Regras dos alertas",
        "Rotinas automáticas",
      ],
    };
    const tab = Object.keys(groups).find((label) => groups[label]!.includes(name)) ?? "Controle";
    // O fim da navegação anterior pode fechar o menu recém-aberto (a troca de rota o recolhe): nesse caso, abre de novo.
    await expect(async () => {
      const item = page.getByRole("menuitem", { name, exact: true });
      if (!(await item.isVisible()))
        await navigation.getByRole("button", { name: tab, exact: true }).click({ timeout: 2000 });
      await item.click({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
  } else await navigation.getByRole("link", { name, exact: true }).click();
  await settled(page);
}
function xml() {
  const prefix = "2726115566778800018655001000001234100001234",
    accessKey = prefix + nfeAccessKeyCheckDigit(prefix);
  return `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${accessKey}" versao="4.00"><ide><mod>55</mod><serie>1</serie><nNF>1234</nNF><dhEmi>2026-11-13T09:00:00-03:00</dhEmi></ide><emit><CNPJ>55667788000186</CNPJ></emit><dest><CNPJ>11222333000181</CNPJ></dest><det nItem="1"><prod><cEAN>7891234567895</cEAN><xProd>Vacina sintética</xProd><uCom>CX</uCom><qCom>2.0000</qCom><vProd>300.00</vProd><rastro><nLote>E2E-A</nLote><qLote>1.000</qLote><dVal>2099-06-30</dVal></rastro><rastro><nLote>E2E-B</nLote><qLote>1.000</qLote><dVal>2099-08-31</dVal></rastro></prod></det><total><ICMSTot><vNF>300.00</vNF></ICMSTot></total></infNFe></NFe><protNFe versao="4.00"><infProt><chNFe>${accessKey}</chNFe><cStat>100</cStat></infProt></protNFe></nfeProc>`;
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
      test("leitura fora da faixa: os lotes do equipamento em quarentena e a avaliação técnica com o laudo (ADR-0045, etapa 4)", async ({
        page,
        context,
      }) => {
        await useProfile(context, "gerente");
        await page.goto("/estoque/cadeia-de-frio");
        await page.getByRole("link", { name: "Câmara sintética 2", exact: true }).click();
        // Sem sensor: o registro é manual, e a tela diz isso (seção 37).
        await expect(page.getByText(/^Registro manual — /).first()).toBeVisible();
        await expect(page.locator("main")).not.toContainText(/tempo real/i);
        // O DEMO-1 passa a ficar neste equipamento.
        await page.getByRole("button", { name: "Guardar lote neste equipamento", exact: true }).click();
        const where = page.getByRole("dialog").getByLabel("Lote com saldo na unidade", { exact: true });
        const demo1 = await where
          .locator("option")
          .filter({ hasText: /^DEMO-1 · / })
          .getAttribute("value");
        await where.selectOption(demo1!);
        await confirm(page, "Guardar lote");
        await expect(page.getByText("Localização do lote registrada", { exact: true })).toBeVisible();

        await page.getByRole("button", { name: "Registrar leitura", exact: true }).click();
        await page.getByLabel("Temperatura atual (°C)", { exact: true }).fill("9");
        await page.getByLabel("Temperatura mínima (°C)", { exact: true }).fill("3");
        await page.getByLabel("Temperatura máxima (°C)", { exact: true }).fill("10");
        await confirm(page);
        await expect(page.getByText("Leitura registrada fora da faixa", { exact: true })).toBeVisible();
        // A tela oferece a quarentena com os lotes do equipamento já marcados; nada é bloqueado antes de confirmar.
        await page
          .getByRole("button", { name: "Pôr em quarentena os lotes deste equipamento", exact: true })
          .first()
          .click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByLabel(/^DEMO-1 · /)).toBeChecked();
        await confirm(page, "Confirmar quarentena");
        await expect(
          page.getByText("1 lote posto em quarentena. Aguardando avaliação técnica.", { exact: true }),
        ).toBeVisible();

        await nav(page, "Bloqueios");
        const card = page
          .locator("article")
          .filter({ hasText: "Excursão de temperatura" })
          .filter({ hasText: "DEMO-1" });
        await expect(card).toContainText("Aguardando avaliação técnica");
        // Nas origens de qualidade, nada de liberação simples nem de perda direta: só a avaliação.
        await expect(card.getByRole("button", { name: /^Ações: / })).toHaveCount(0);
        await axe(page);
        await card.getByRole("link", { name: "Avaliar", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Detalhe do bloqueio", level: 1 })).toBeVisible();
        await settled(page);
        await page.getByRole("button", { name: "Avaliar", exact: true }).click();
        // A decisão não vem marcada; liberar pede o aceite próprio.
        await expect(dialog.getByLabel("Decisão técnica", { exact: true })).toHaveValue("");
        await dialog.getByLabel("Decisão técnica", { exact: true }).selectOption("release");
        await dialog.getByLabel("Doses avaliadas", { exact: true }).fill("1");
        await dialog
          .getByLabel("Justificativa técnica", { exact: true })
          .fill("Estabilidade confirmada pelo fabricante para a excursão registrada.");
        await dialog.getByLabel("Documento que sustenta a decisão", { exact: true }).fill("Parecer sintético 42");
        await dialog
          .getByLabel(
            "A liberação é uma decisão técnica sua, registrada com a sua justificativa. O sistema não avalia a dose.",
            { exact: true },
          )
          .check();
        await confirm(page, "Registrar avaliação");
        await expect(page.getByText("Avaliação técnica registrada", { exact: true })).toBeVisible();
        const evaluation = page.locator("article").filter({ hasText: "Parecer sintético 42" });
        await expect(evaluation).toContainText("Liberar para uso");
        // O laudo vai como arquivo da avaliação (os bytes; o tipo é conferido pelo conteúdo).
        await evaluation.getByRole("button", { name: /^Arquivos/ }).click();
        await evaluation
          .getByLabel("Escolher comprovante ou documento", { exact: true })
          .setInputFiles({ name: "parecer.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 parecer") });
        await evaluation.getByRole("button", { name: "Enviar arquivo", exact: true }).click();
        await expect(evaluation.getByText("Arquivo enviado.", { exact: true })).toBeVisible();
        await expect(evaluation.getByRole("cell", { name: "parecer.pdf", exact: true })).toBeVisible();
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
        if (newCenter) await nav(page, "Indicadores e resumo diário");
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
        if (newCenter) await nav(page, "Indicadores e resumo diário");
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
        // A perda da semente é de um lote sem custo: a tela avisa, sem inventar valor (ADR-0053).
        await expect(page.getByText("Sem custo gravado", { exact: true }).first()).toBeVisible();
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

        // (ADR-0053) Custo médio: a dose sem custo fica à parte até alguém informar; depois, entra na média do CNPJ.
        await nav(page, "Custo médio");
        await expect(page.getByRole("heading", { name: "Custo médio por vacina", exact: true })).toBeVisible();
        const uncosted = page.getByRole("button", { name: /^Informar custo · / });
        const before = await uncosted.count();
        expect(before).toBeGreaterThan(0);
        await page.screenshot({ path: test.info().outputPath("resultados-custo-medio.png"), fullPage: true });
        await axe(page);
        await uncosted.first().click();
        const inform = page.getByRole("dialog");
        await inform.getByLabel("Custo por dose (R$)", { exact: true }).fill("169,1234");
        await inform.getByLabel("De onde vem este custo", { exact: true }).fill("Nota fiscal sintética 123");
        await axe(page);
        await page.screenshot({ path: test.info().outputPath("resultados-custo-informar.png"), fullPage: true });
        await inform.getByRole("button", { name: "Confirmar custo", exact: true }).click();
        await expect(page.getByText(/^Custo informado\. Custo médio de .+ por dose\.$/)).toBeVisible();
        await expect(uncosted).toHaveCount(before - 1);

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
        await expect(nav2.getByRole("link", { name: "Custo médio" })).toHaveCount(0);
        await expect(page.getByRole("option", { name: "Capital investido" })).toHaveCount(0);
        await expect(page.locator("main")).not.toContainText("R$");
      });
      test("gestão sanitária: perdas, descarte com o comprovante, rastreio do lote e relatório do recolhimento (ADR-0045, etapa 4)", async ({
        page,
        context,
      }) => {
        await useProfile(context, "admin");
        await page.goto("/estoque");
        await settled(page);
        await nav(page, "Perdas");
        await expect(page.getByRole("heading", { name: "Resumo das perdas" })).toBeVisible();
        await axe(page);

        // A quebra de 2 doses do DEMO-6 espera a destinação; o descarte só existe depois de registrado.
        await nav(page, "Descartes");
        await page.getByLabel("Selecionar perda do lote DEMO-6", { exact: true }).check();
        await expect(page.getByText("1 perda selecionada · 2 doses", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Registrar descarte", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Destino", { exact: true }).selectOption("healthcare_waste_collection");
        await dialog.getByLabel("Empresa", { exact: true }).fill("Coleta Sintética Ltda");
        await dialog.getByLabel("Número do manifesto ou certificado", { exact: true }).fill("MTR-0001");
        await confirm(page, "Confirmar descarte");
        await expect(
          page.getByText("Descarte registrado. Anexe o comprovante nos arquivos do detalhe.", { exact: true }),
        ).toBeVisible();
        await dialog
          .getByLabel("Escolher comprovante ou documento", { exact: true })
          .setInputFiles({ name: "manifesto.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 mtr") });
        await dialog.getByLabel("O que este arquivo comprova", { exact: true }).selectOption("destruction_proof");
        await dialog.getByRole("button", { name: "Enviar arquivo", exact: true }).click();
        await expect(dialog.getByText("Arquivo enviado.", { exact: true })).toBeVisible();
        await expect(dialog.getByRole("cell", { name: "manifesto.pdf", exact: true })).toBeVisible();
        await axe(page);
        await page.keyboard.press("Escape");
        await expect(page.getByText("Nenhuma perda aguardando destinação.", { exact: true })).toBeVisible();

        // Rastreio do lote: da compra ao destino.
        await page.goto("/estoque/lotes");
        await settled(page);
        await page.getByRole("link", { name: "Rastrear lote DEMO-6", exact: true }).click();
        await expect(page.getByRole("heading", { name: /^Lote DEMO-6 · / })).toBeVisible();
        await expect(page.getByText("Esta consulta fica registrada na auditoria.", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Imprimir", exact: true })).toBeVisible();
        await axe(page);

        // Recolhimento (pela API fictícia) e o relatório para o responsável técnico; o aviso é da equipe.
        const headers = { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: WEB_ORIGIN };
        const me = await (await context.request.get("/api/v1/me", { headers })).json();
        const balances = await (
          await context.request.get(`/api/v1/stock/balances?unitId=${me.activeUnitId as string}`, { headers })
        ).json();
        const demo2 = (balances.items as { lot: { lotNumber: string; product: { vaccineId: string } } }[]).find(
          (b) => b.lot.lotNumber === "DEMO-2",
        )!;
        const recall = await context.request.post("/api/v1/stock/recalls", {
          headers: { ...headers, "Idempotency-Key": `e2e-${test.info().testId}-${Date.now()}` },
          data: {
            vaccineId: demo2.lot.product.vaccineId,
            lotNumber: "DEMO-2",
            reason: "Alerta sintético do fabricante",
          },
        });
        expect(recall.status()).toBe(201);
        await nav(page, "Recolhimentos");
        await page
          .locator("article")
          .filter({ hasText: "Alerta sintético do fabricante" })
          .getByRole("link", { name: "Relatório", exact: true })
          .click();
        await expect(page.getByRole("heading", { name: "Relatório do recolhimento", level: 1 })).toBeVisible();
        await expect(
          page.getByText("O aviso aos pacientes é feito pela equipe. O sistema não envia mensagens.", { exact: true }),
        ).toBeVisible();
        await axe(page);
      });
      test("inteligência gerencial: alertas, regras, rotinas, relatórios programados e histórico (ADR-0045, etapa 5)", async ({
        page,
        context,
      }) => {
        await useProfile(context, "admin");
        await page.goto("/estoque");
        await settled(page);
        if (newCenter) await nav(page, "Indicadores e resumo diário");
        await expect(page.getByRole("heading", { name: "Resumo do dia", exact: true })).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("resumo-do-dia.png"), fullPage: true });

        await nav(page, "Alertas");
        await expect(page.getByRole("heading", { name: "Central de alertas", exact: true })).toBeVisible();
        await expect(page.getByLabel("Contadores por prioridade", { exact: true })).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("alertas.png"), fullPage: true });
        await axe(page);

        // Regras: a de segurança fica travada; a editável abre o formulário (sem salvar: só leitura neste teste).
        await nav(page, "Regras dos alertas");
        await expect(page.getByRole("heading", { name: "Regras dos alertas", exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Editar Lote perto do vencimento", exact: true }).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog.getByText("A regra vale para toda a rede.", { exact: true })).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("regra.png"), fullPage: true });
        await axe(page);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);

        // Rotinas: rodam no próprio sistema e não enviam nada; o reprocessamento pede confirmação (teste de tela).
        await nav(page, "Rotinas automáticas");
        await expect(page.getByRole("heading", { name: "Rotinas automáticas", exact: true })).toBeVisible();
        await expect(page.getByText(/não enviam nada/)).toBeVisible();
        await expect(page.getByRole("button", { name: /^enviar/i })).toHaveCount(0);
        await page.screenshot({ path: test.info().outputPath("rotinas.png"), fullPage: true });
        await axe(page);

        await nav(page, "Relatórios programados");
        await expect(page.getByRole("heading", { name: "Relatórios programados", exact: true })).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("relatorios-programados.png"), fullPage: true });
        await axe(page);

        // Histórico: só leitura, com o saldo antes e depois; o filtro do tipo vai para a URL.
        await nav(page, "Histórico");
        await expect(page.getByRole("heading", { name: "Histórico das movimentações", level: 1 })).toBeVisible();
        await expect(
          page
            .getByLabel(/^Detalhes do movimento de /)
            .filter({ visible: true })
            .first(),
        ).toBeVisible();
        await expect(page.getByRole("button", { name: /^(Estornar|Excluir|Ajustar)/ })).toHaveCount(0);
        await page.screenshot({ path: test.info().outputPath("historico.png"), fullPage: true });
        await axe(page);
      });
      test("gráficos gerenciais e assistente sem IA (ADR-0045, etapa 5, seções 44 e 45)", async ({ page, context }) => {
        await useProfile(context, "admin");
        await page.goto("/estoque");
        await settled(page);

        // Gráficos: cada um com a tabela e o papel de imagem rotulado; a previsão é uma estimativa com o método.
        await nav(page, "Gráficos");
        await expect(page.getByRole("heading", { name: "Gráficos do estoque", level: 1 })).toBeVisible();
        await expect(page.getByRole("table", { name: "Entradas e saídas por mês" })).toBeVisible();
        await expect(page.getByRole("img", { name: /^Entradas e saídas por mês, / })).toBeVisible();
        await expect(page.getByRole("table", { name: "Valor do estoque e custo médio" })).toBeVisible();
        await expect(
          page.getByRole("heading", { name: /^Previsão para os próximos \d+ dias — estimativa$/ }),
        ).toBeVisible();
        await expect(page.getByText(/Estimativa, não número certo\./).first()).toBeVisible();
        await page.screenshot({ path: test.info().outputPath("graficos.png"), fullPage: true });
        await axe(page);
        // O clique na linha leva ao detalhe do mês (o histórico com o período na URL).
        await page.getByRole("table", { name: "Entradas e saídas por mês" }).getByRole("link").last().click();
        await expect(page).toHaveURL(/\/estoque\/historico\?unitId=[^&]+&from=\d{4}-\d{2}-01&to=\d{4}-\d{2}-\d{2}/);
        await expect(page.getByRole("heading", { name: "Histórico das movimentações", level: 1 })).toBeVisible();

        // Assistente: lista fechada, sem campo de texto; a resposta mostra a fonte, o período e a unidade e só leva à
        // tela de origem.
        await page.goto("/estoque/assistente");
        await expect(page.getByRole("heading", { name: "Assistente do estoque", level: 1 })).toBeVisible();
        await expect(
          page.getByText(/sem IA externa ou texto livre\. O assistente apenas consulta dados\./),
        ).toBeVisible();
        await expect(page.getByRole("textbox")).toHaveCount(0);
        const questions = page.getByRole("group", { name: "Perguntas do estoque", exact: true });
        await expect(questions.getByRole("button")).toHaveCount(15);
        await questions
          .getByRole("button", { name: "Quais vacinas estão paradas há mais de 60 dias?", exact: true })
          .click();
        await expect(page).toHaveURL(/pergunta=idle_over_60d/);
        await expect(
          page.getByText(/Por unidade, doses físicas em lote sem saída há mais de 60 dias completos/),
        ).toBeVisible();
        await expect(
          questions.getByRole("button", { name: "Quais vacinas estão sem movimentação?", exact: true }),
        ).toBeVisible();
        await questions
          .getByRole("button", { name: "Quanto dinheiro tenho investido em estoque?", exact: true })
          .click();
        await expect(page).toHaveURL(/pergunta=stock_investment/);
        await expect(
          page.getByText(
            /Investimento parcial de R\$ [\d.,]+\. Faltam os custos de [\d.]+ doses das [\d.]+ doses no físico\./,
          ),
        ).toBeVisible();
        await expect(page.getByText("Fonte:", { exact: true })).toBeVisible();
        await expect(page.getByText("Período:", { exact: true })).toBeVisible();
        await expect(page.getByText("Unidades:", { exact: true })).toBeVisible();
        await expect(page.getByRole("link", { name: "Abrir Central do estoque", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: /^(Comprar|Transferir|Ajustar|Descartar|Enviar)/ })).toHaveCount(
          0,
        );
        await page.screenshot({ path: test.info().outputPath("assistente.png"), fullPage: true });
        await axe(page);

        // Sem custos (Aplicador): as perguntas de custo somem e os gráficos não mostram reais.
        await useProfile(context, "aplicador");
        await page.goto("/estoque/assistente");
        await expect(page.getByRole("heading", { name: "Assistente do estoque", level: 1 })).toBeVisible();
        await expect(page.getByRole("button", { name: "Quanto dinheiro tenho investido em estoque?" })).toHaveCount(0);
        await expect(page.getByText("As perguntas sobre custo aparecem só para quem vê os custos.")).toBeVisible();
        await page.goto("/estoque/graficos");
        await expect(page.getByRole("table", { name: "Entradas e saídas por mês" })).toBeVisible();
        await expect(page.getByRole("table", { name: "Valor do estoque e custo médio" })).not.toContainText("R$");
        await axe(page);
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
          "Perdas",
          "Descartes",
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
