import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { supplyId } from "../src/mocks/supplies/store";
import { openClassicCatalog } from "./support/catalog";
import { useProfile } from "./support/env";
test.use({ reducedMotion: "reduce" });
async function axe(page: Page) {
  await page.mouse.move(0, 0);
  // Ajuste do Claude na aprovação: o botão de enviar dos formulários de pedido passa de desabilitado
  // (opacidade) para habilitado quando o catálogo termina de carregar, sem texto de carregamento, e o
  // axe às vezes media no meio dessa transição (contraste 2,94 por ~150 ms). A análise se repete até
  // passar; uma violação que persiste continua falhando.
  await expect(async () => {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ intervals: [250, 500, 1000], timeout: 8000 });
}
async function settled(page: Page) {
  await expect(page.getByText(/Carregando (registros|pedido|fornecedor|alçadas)…/)).toHaveCount(0);
}
for (const theme of ["light", "dark"])
  for (const width of [375, 768, 1440]) {
    test(`suprimentos: axe e responsividade em ${width}px ${theme}`, async ({ page, context }) => {
      test.setTimeout(120_000);
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      await page.emulateMedia({ reducedMotion: "reduce" });
      for (const [url, title] of [
        ["/catalogo", "Catálogo de vacinas e insumos"],
        ["/fornecedores", "Fornecedores"],
        [`/fornecedores/${supplyId(203)}`, "Detalhes do fornecedor"],
        ["/compras", "Pedidos de compra"],
        ["/compras/novo", "Novo pedido"],
        [`/compras/${supplyId(302)}`, "Detalhes do pedido"],
        [`/compras/${supplyId(301)}/editar`, "Editar rascunho"],
        ["/compras/alcadas", "Alçadas de aprovação"],
      ]) {
        if (url === "/catalogo") await openClassicCatalog(page);
        else await page.goto(url!);
        await expect(page.getByRole("heading", { name: title!, exact: true })).toBeVisible();
        await settled(page);
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await axe(page);
        if (url === "/catalogo") {
          await page.getByRole("tab", { name: "Apresentações" }).click();
          await settled(page);
          await axe(page);
          await page.getByRole("button", { name: "Nova apresentação" }).click();
          await axe(page);
          await page.keyboard.press("Escape");
        }
      }
    });
  }
for (const theme of ["light", "dark"]) {
  test(`cria vacina e apresentação com validações e axe ${theme}`, async ({ page, context }) => {
    await useProfile(context, "admin");
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    await openClassicCatalog(page);
    await page.getByRole("button", { name: "Nova vacina" }).click();
    await page.getByLabel("Nome da vacina", { exact: true }).fill("Vacina sintética E2E");
    await page.getByLabel("Sigla", { exact: true }).fill("E2E");
    await page.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(page.getByText("Vacina salva com sucesso.")).toBeVisible();
    await page.getByRole("tab", { name: "Apresentações" }).click();
    await page.getByRole("button", { name: "Nova apresentação" }).click();
    await page.getByLabel("Vacina", { exact: true }).selectOption({ label: "Vacina sintética E2E" });
    await page.getByLabel("Fabricante", { exact: true }).fill("Laboratório Sintético E2E");
    await page.getByLabel("Nome comercial", { exact: true }).fill("Apresentação E2E");
    await page.getByLabel("Registro ANVISA", { exact: true }).fill("1234567890123");
    await page.getByLabel("Doses por frasco", { exact: true }).fill("10");
    await page.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(page.getByLabel("Validade depois de aberto (horas)", { exact: true })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await axe(page);
    await page.getByLabel("Validade depois de aberto (horas)", { exact: true }).fill("6");
    await page.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(page.getByText("Apresentação salva com sucesso.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Apresentação E2E" })).toBeVisible();
  });
  test(`cria fornecedor e mantém contato fora da lista e storage ${theme}`, async ({ page, context }) => {
    await useProfile(context, "admin");
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    await page.goto("/fornecedores");
    await page.getByRole("button", { name: "Novo fornecedor" }).click();
    await page.getByLabel("CNPJ", { exact: true }).fill("60.701.190/0001-04");
    await page.getByLabel("Razão social", { exact: true }).fill("Fornecedor sintético E2E");
    await page.getByLabel("Nome do contato", { exact: true }).fill("Contato Sintético E2E");
    await page.getByLabel("E-mail do contato", { exact: true }).fill("contato-e2e@example.test");
    await page.getByLabel("Telefone do contato", { exact: true }).fill("82999997777");
    // 0.13.1: o cadastro não tem mais AFE nem licença sanitária.
    await expect(page.getByLabel("Validade da licença", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Número da AFE", { exact: true })).toHaveCount(0);
    await axe(page);
    await page.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(page.getByText("Fornecedor cadastrado com sucesso.")).toBeVisible();
    await expect(page.getByText("Contato Sintético E2E")).toHaveCount(0);
    await page.getByRole("link", { name: "Fornecedor sintético E2E" }).click();
    await expect(page.getByText("contato-e2e@example.test")).toBeVisible();
    expect(page.url()).not.toContain("Contato");
    expect(
      await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } })),
    ).not.toContain("contato-e2e@example.test");
    await axe(page);
  });
  test(`cria, submete, troca perfil, vê fila e aprova ${theme}`, async ({ page, context }) => {
    await useProfile(context, "gerente");
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    await page.goto("/compras/novo");
    await page.getByLabel("Fornecedor", { exact: true }).selectOption({ label: "Fornecedor Exemplo 1" });
    await page
      .getByLabel("Apresentação do item 1", { exact: true })
      .selectOption({ label: "Apresentação sintética 1 · Laboratório Exemplo 1" });
    await page.getByLabel("Embalagens do item 1", { exact: true }).fill("2");
    await page.getByLabel("Preço por embalagem do item 1", { exact: true }).fill("100,25");
    await expect(page.getByText("Total do pedido: R$ 200,50")).toBeVisible();
    await page.getByRole("button", { name: "Criar pedido" }).click();
    await page.getByRole("button", { name: "Submeter para aprovação" }).click();
    await page.getByRole("button", { name: "Confirmar" }).click();
    await expect(page.getByRole("button", { name: "Aprovar", exact: true })).toBeDisabled();
    await axe(page);
    // Navegação RSC preserva a loja em memória e atualiza a sessão pelo SessionSync da página.
    await useProfile(context, "admin");
    await page.getByRole("link", { name: "Voltar aos pedidos" }).click();
    await page.getByRole("button", { name: "Aguardando minha aprovação", exact: true }).click();
    await expect(page.getByRole("button", { name: /Aguardando minha aprovação \(2 nesta página\)/ })).toBeVisible();
    await page.getByRole("link", { name: "Pedido 9", exact: true }).click();
    await page.getByRole("button", { name: "Aprovar", exact: true }).click();
    await axe(page);
    await page.getByRole("button", { name: "Confirmar" }).click();
    await expect(page.getByText("Aprovado", { exact: true }).first()).toBeVisible();
  });
  test(`rejeita com motivo e edita alçadas ${theme}`, async ({ page, context }) => {
    await useProfile(context, "admin");
    await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
    await page.goto(`/compras/${supplyId(302)}`);
    await page.getByRole("button", { name: "Rejeitar", exact: true }).click();
    await page.getByLabel("Motivo", { exact: true }).fill("Conferir quantidades solicitadas");
    await axe(page);
    await page.getByRole("button", { name: "Confirmar" }).click();
    await expect(page.getByText("Conferir quantidades solicitadas")).toBeVisible();
    await expect(page.getByText("Rascunho", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Voltar aos pedidos" }).click();
    await page.getByRole("link", { name: "Alçadas de aprovação", exact: true }).click();
    await page.getByLabel("Alçada de Gerente", { exact: true }).selectOption("none");
    await page.getByLabel("Alçada de Financeiro", { exact: true }).selectOption("limited");
    await page.getByLabel("Valor máximo de Financeiro", { exact: true }).fill("50.000,00");
    await page.getByRole("button", { name: "Salvar alçadas" }).click();
    await expect(page.getByText("Alterações salvas com sucesso.")).toBeVisible();
    await axe(page);
  });
}

// Etapa 3 do estoque (ADR-0045, T-0078): compras e reposição. Nada é gravado sem a confirmação da pessoa.
async function loaded(page: Page) {
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
}
for (const theme of ["light", "dark"])
  for (const width of [375, 768, 1440]) {
    test(`etapa 3: compras e reposição — axe e responsividade em ${width}px ${theme}`, async ({ page, context }) => {
      test.setTimeout(120_000);
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      for (const [url, title] of [
        ["/compras/cotacoes", "Cotações"],
        ["/compras/cotacoes/nova", "Nova cotação"],
        ["/compras/comparativo", "Comparativo de fornecedores"],
        ["/estoque/transferencias/sugestoes", "Sugestões de transferência"],
        ["/estoque/minimos", "Mínimo, ideal e máximo"],
      ]) {
        await page.goto(url!);
        await expect(page.getByRole("heading", { name: title!, exact: true })).toBeVisible();
        await loaded(page);
        // A tela carregou os dados de verdade (nenhum estado de erro com "Tentar novamente").
        await expect(page.getByRole("button", { name: "Tentar novamente" })).toHaveCount(0);
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await axe(page);
        await page.screenshot({
          path: test.info().outputPath(`etapa3-${url!.replaceAll("/", "_")}.png`),
          fullPage: true,
        });
      }
      // Mínimos: a sugestão só copia os números para o formulário; quem grava é o Salvar.
      await expect(page.getByRole("heading", { name: "Sugestão do sistema", exact: true })).toBeVisible();
      await page.getByLabel("Prazo de entrega informado (dias, opcional)").fill("7");
      await page.getByLabel("Usar este prazo para todas as vacinas").check();
      const use = page.getByRole("button", { name: "Usar a sugestão de Hepatite B sintética" });
      await expect(use).toBeVisible();
      await use.click();
      await expect(page.getByLabel("Hepatite B sintética — mínimo em doses")).not.toHaveValue("");
      await expect(page.getByRole("button", { name: "Salvar", exact: true })).toBeVisible();
      await axe(page);
    });
  }
for (const width of [375, 1440])
  test(`etapa 3: da cotação aos rascunhos dos pedidos em ${width}px`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height: 1000 });
    // A sugestão de compra não tem rota na API fictícia: o "Pedir cotação" dela é coberto pelo E2E completo.
    await page.goto("/compras/cotacoes/nova");
    await expect(page.getByRole("heading", { name: "Nova cotação", exact: true })).toBeVisible();
    await loaded(page);
    const create = page.locator("main");
    const product = create.getByRole("combobox", { name: "Apresentação 1", exact: true });
    await product.selectOption({ index: 1 });
    await expect(product).not.toHaveValue("");
    await create.getByLabel("Embalagens 1", { exact: true }).fill("2");
    await create.getByRole("checkbox").first().check();
    await axe(page);
    await create.getByRole("button", { name: "Criar cotação", exact: true }).click();
    await expect(page).toHaveURL(/\/compras\/cotacoes\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { name: "Detalhes da cotação", exact: true })).toBeVisible();
    await loaded(page);
    await expect(
      page.getByText("O envio aos fornecedores é feito por você (e-mail ou WhatsApp): o sistema não envia."),
    ).toBeVisible();
    await axe(page);

    await page
      .getByRole("button", { name: /^Registrar proposta de / })
      .first()
      .click();
    const response = page.getByRole("dialog");
    const prices = response.getByLabel(/— preço da embalagem \(R\$\)$/);
    for (let i = 0; i < (await prices.count()); i++) await prices.nth(i).fill("45,00");
    await axe(page);
    await response.getByRole("button", { name: "Salvar proposta", exact: true }).click();
    await expect(response).toHaveCount(0);

    await page.getByRole("button", { name: "Menor preço de cada item", exact: true }).click();
    await page.getByRole("button", { name: "Gerar rascunhos dos pedidos", exact: true }).click();
    const confirm = page.getByRole("dialog");
    await expect(confirm).toContainText("nada é enviado ao fornecedor");
    await axe(page);
    await page.screenshot({ path: test.info().outputPath("etapa3-cotacao-confirmacao.png"), fullPage: true });
    await confirm.getByRole("button", { name: "Confirmar e gerar rascunhos", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Pedidos gerados", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Gerar rascunhos dos pedidos" })).toHaveCount(0);
    await axe(page);
    await page.screenshot({ path: test.info().outputPath("etapa3-cotacao-pedidos.png"), fullPage: true });
    await page
      .getByRole("link", { name: /^Pedido #\d+$/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/compras\/[0-9a-f-]{36}$/);
    await expect(page.getByText("Rascunho", { exact: true }).first()).toBeVisible();
  });
