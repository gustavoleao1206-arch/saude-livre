import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { PRODUCTION_BUILD, useProfile } from "./support/env";
// Telas de administração sobre a API fictícia (e2e/support/fake-admin-api.ts): a massa fictícia é
// por sessão, então cada teste abre a própria sessão de administrador (massa limpa e sem
// interferência entre testes em paralelo). O fluxo contra a API real está em admin-real.spec.ts.
test.beforeEach(async ({ context }) => {
  await useProfile(context, "admin");
});
const routes = [
  ["/unidades", "Unidades e CNPJs"],
  ["/usuarios", "Usuários"],
  ["/usuarios/10000000-0000-4000-8000-000000000004", "Detalhes do usuário"],
  ["/papeis", "Papéis e permissões"],
  ["/auditoria", "Auditoria"],
  ["/configuracoes", "Configurações de segurança"],
] as const;
for (const width of [375, 768, 1440])
  for (const theme of ["light", "dark"])
    for (const [route, title] of routes) {
      test(`${title}: ${width}px, ${theme}, axe e largura`, async ({ page }) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
        await page.emulateMedia({ reducedMotion: "reduce" });
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(route);
        await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
        await expect(page.getByText("Carregando registros…")).toHaveCount(0);
        if (route.includes("/usuarios/"))
          await expect(page.getByRole("heading", { name: "Davi Exemplo" })).toBeVisible();
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
          .toBe(true);
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze();
        expect(
          results.violations
            .filter((v) => ["serious", "critical"].includes(v.impact ?? ""))
            .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
        ).toEqual([]);
        expect(errors).toEqual([]);
      });
    }
test("cria CNPJ alfanumérico e unidade, com seleção de UF e fuso", async ({ page }) => {
  await page.goto("/unidades");
  await page.getByRole("tab", { name: "Pessoas jurídicas (CNPJ)" }).click();
  await page.getByRole("button", { name: "Novo CNPJ" }).click();
  const sheet = page.getByRole("dialog", { name: "Novo CNPJ" });
  // CNPJ fictício gerado e validado por isValidCnpj; distinto da massa inicial.
  await sheet.getByLabel("CNPJ", { exact: true }).fill("AB.123.456/0001-10");
  await sheet.getByLabel("Razão social").fill("Clínica Exemplo E2E");
  await sheet.getByLabel("Nome fantasia (opcional)").fill("Unidade Teste E2E");
  await sheet.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(sheet).not.toBeVisible();
  await expect(page.getByText("Clínica Exemplo E2E", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Unidades", exact: true }).click();
  await page.getByRole("button", { name: "Nova unidade" }).click();
  const unit = page.getByRole("dialog", { name: "Nova unidade" });
  await unit.getByLabel("Pessoa jurídica (CNPJ)").selectOption({ label: "AB.123.456/0001-10 · Unidade Teste E2E" });
  await unit.getByLabel("Nome da unidade").fill("Maceió E2E");
  await unit.getByLabel("Código", { exact: true }).fill("MCZ-E2E");
  await unit.getByLabel("Cidade").fill("Maceió");
  await unit.getByLabel("UF", { exact: true }).selectOption("AL");
  await unit.getByLabel("Fuso horário").selectOption("America/Maceio");
  await unit.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(unit).not.toBeVisible();
  await expect(page.getByText("Maceió E2E", { exact: true })).toBeVisible();
});
test("cria usuário, entrega senha uma vez, edita vínculos e redefine senha", async ({ page }) => {
  await page.goto("/usuarios");
  await page.getByRole("button", { name: "Novo usuário" }).click();
  const sheet = page.getByRole("dialog", { name: "Novo usuário" });
  await sheet.getByLabel("Nome completo").fill("Pessoa Exemplo E2E");
  await sheet.getByLabel("E-mail", { exact: true }).fill("pessoa-e2e@example.test");
  await sheet.getByLabel("Papel do vínculo 1").selectOption({ label: "Recepção" });
  await sheet.getByLabel("Unidade do vínculo 1").selectOption({ label: "Ponta Verde" });
  await sheet.getByRole("button", { name: "Criar usuário" }).click();
  const password = page.getByRole("dialog", { name: "Senha provisória" });
  await expect(password).toBeVisible();
  await expect(password.getByRole("button", { name: "Concluir" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(password).toBeVisible();
  await password.getByLabel("Anotei a senha").check();
  await password.getByRole("button", { name: "Concluir" }).click();
  await expect(password).not.toBeVisible();
  await page.getByLabel("Buscar usuários").fill("Pessoa Exemplo E2E");
  // Recepção não exige MFA: o selo é "MFA opcional", nunca "MFA pendente".
  const row = page.getByRole("row").filter({ hasText: "Pessoa Exemplo E2E" });
  await expect(row.getByText("MFA opcional", { exact: true })).toBeVisible();
  await expect(row.getByText("MFA pendente", { exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Pessoa Exemplo E2E", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pessoa Exemplo E2E", exact: true })).toBeVisible();
  await page.getByLabel("Papel do vínculo 1").selectOption({ label: "Auditor" });
  await expect(page.getByLabel("Unidade do vínculo 1")).toHaveCount(0);
  await page.getByRole("button", { name: "Salvar vínculos" }).click();
  await expect(page.getByText("MFA obrigatório", { exact: true })).toBeVisible();
  await expect(page.getByText("MFA pendente", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Redefinir senha", exact: true }).click();
  await page.getByRole("dialog", { name: "Redefinir senha" }).getByRole("button", { name: "Confirmar" }).click();
  await expect(password).toBeVisible();
  await password.getByLabel("Anotei a senha").check();
  await password.getByRole("button", { name: "Concluir" }).click();
  await expect(password).not.toBeVisible();
});
test("cria papel de unidade com networkOnly desabilitada", async ({ page }) => {
  await page.goto("/papeis");
  await page.getByRole("button", { name: "Novo papel" }).click();
  const sheet = page.getByRole("dialog", { name: "Novo papel" });
  await sheet.getByLabel("Nome do papel").fill("Consulta E2E");
  await expect(sheet.getByRole("checkbox", { name: /Gerenciar papéis e permissões/ })).toBeDisabled();
  await sheet.getByRole("checkbox", { name: "Ver o painel inicial" }).check();
  await sheet.getByRole("button", { name: "Criar papel" }).click();
  await expect(sheet).not.toBeVisible();
  await expect(page.getByText("Consulta E2E", { exact: true })).toBeVisible();
});
test("filtra e pagina a auditoria, consulta detalhe e recusa período excessivo", async ({ page }) => {
  await page.goto("/auditoria");
  const table = page.getByRole("region", { name: "Eventos de auditoria" });
  await expect(table).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("textbox", { name: "Buscar em Eventos de auditoria" })).toHaveCount(0);
  const first = await table.innerText();
  await page.getByRole("button", { name: "Próxima página" }).click();
  await expect(table).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => table.innerText()).not.toBe(first);
  await expect(page.getByText("Página 2", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Página anterior" }).click();
  await expect(table).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => table.innerText()).toBe(first);
  await page.getByLabel("Ação", { exact: true }).selectOption("auth.login_succeeded");
  await page.getByRole("button", { name: "Aplicar filtros" }).click();
  await page.getByRole("button", { name: "Login realizado", exact: true }).first().click();
  const details = page.getByRole("dialog", { name: "Detalhes do evento" });
  await expect(details).toBeVisible();
  // Detalhes em português (o `{"via":"password"}` gravado pela API), sem JSON técnico.
  await expect(details.getByText("Forma de acesso", { exact: true })).toBeVisible();
  await expect(details.getByText("Senha", { exact: true })).toBeVisible();
  await expect(details).not.toContainText(/"via"|\{/);
  await page.keyboard.press("Escape");
  await page.getByLabel("De", { exact: true }).fill("2020-01-01");
  await page.getByLabel("Até", { exact: true }).fill("2026-01-01");
  await page.getByRole("button", { name: "Aplicar filtros" }).click();
  await expect(page.getByText("O período deve ter no máximo 366 dias")).toBeVisible();
});
test("perfis gerente e auditor respeitam menus e acesso direto", async ({ page, context }) => {
  // O perfil vem da sessão (GET /me na API fictícia), não mais da URL.
  await useProfile(context, "gerente");
  await page.goto("/usuarios");
  const nav = page.getByRole("navigation", { name: "Navegação principal" });
  await expect(nav.getByRole("link", { name: "Usuários", exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Papéis e permissões" })).toHaveCount(0);
  await page.goto("/papeis");
  await expect(page.getByText("Você não tem acesso a esta área")).toBeVisible();
  await useProfile(context, "auditor");
  await page.goto("/auditoria");
  await expect(nav.getByRole("link", { name: "Auditoria", exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Usuários", exact: true })).toHaveCount(0);
});

test("usuários têm busca única e navegam por cursor até o último lote", async ({ page }) => {
  await page.goto("/usuarios");
  const table = page.getByRole("region", { name: "Usuários da rede" });
  await expect(table).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("textbox", { name: "Buscar usuários" })).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "Buscar em Usuários da rede" })).toHaveCount(0);
  await expect(table.getByRole("row")).toHaveCount(11);
  const first = await table.innerText();
  await page.getByRole("button", { name: "Próxima página" }).click();
  await expect(table).toHaveAttribute("aria-busy", "false");
  await expect(page.getByText("Página 2", { exact: true })).toBeVisible();
  await expect.poll(() => table.innerText()).not.toBe(first);
  await page.getByRole("button", { name: "Próxima página" }).click();
  await expect(table).toHaveAttribute("aria-busy", "false");
  await expect(table.getByRole("row")).toHaveCount(6);
  await expect(page.getByRole("button", { name: "Próxima página" })).toBeDisabled();
  await page.getByRole("button", { name: "Página anterior" }).click();
  await expect(table).toHaveAttribute("aria-busy", "false");
  await expect(page.getByText("Página 2", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Página anterior" }).click();
  await expect(table).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => table.innerText()).toBe(first);
  await expect(page.getByRole("button", { name: "Página anterior" })).toBeDisabled();
});

test("usuários: papéis concedíveis em lote — uma chamada por carregamento (lista, criação e detalhe)", async ({
  page,
}) => {
  // No `next dev` o React (modo estrito) monta os efeitos duas vezes; o build de produção (CI=1), uma.
  const perLoad = PRODUCTION_BUILD ? 1 : 2;
  const calls: { path: string; unitIds: string | null }[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/v1/lookups/assignable-roles"))
      calls.push({ path: url.pathname, unitIds: url.searchParams.get("unitIds") });
  });
  const expectBatches = async (count: number) => {
    await expect.poll(() => calls.length).toBeGreaterThanOrEqual(count);
    // Só a rota do lote, sempre com a rede e as unidades da sessão numa chamada.
    for (const call of calls) {
      expect(call.path).toBe("/api/v1/lookups/assignable-roles/by-unit");
      expect(call.unitIds?.split(",")[0]).toBe("network");
      expect(call.unitIds?.split(",").length).toBeGreaterThan(1);
    }
  };

  await page.goto("/usuarios");
  await expect(page.getByRole("region", { name: "Usuários da rede" })).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("combobox", { name: "Papel", exact: true })).toContainText("Recepção");
  await expectBatches(1);
  expect(calls.length).toBeLessThanOrEqual(perLoad);

  const before = calls.length;
  await page.getByRole("button", { name: "Novo usuário" }).click();
  const sheet = page.getByRole("dialog", { name: "Novo usuário" });
  await expect(sheet.getByRole("combobox", { name: "Papel do vínculo 1" })).toContainText("Recepção");
  await expectBatches(before + 1);
  expect(calls.length - before).toBeLessThanOrEqual(perLoad);

  calls.length = 0;
  await page.goto("/usuarios/10000000-0000-4000-8000-000000000004");
  await expect(page.getByRole("heading", { name: "Davi Exemplo" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Papel do vínculo 1" })).toContainText("Recepção");
  await expectBatches(1);
  expect(calls.length).toBeLessThanOrEqual(perLoad);
});
