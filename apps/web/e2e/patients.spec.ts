import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { formatCpf } from "@sl/contracts";
import { generatedCpf, patientId } from "../src/mocks/patients/store";
import { useProfile } from "./support/env";

test.beforeEach(async ({ context }) => {
  await useProfile(context, "admin");
});
for (const width of [375, 768, 1440])
  for (const theme of ["light", "dark"]) {
    test(`pacientes: telas, axe e largura em ${width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
      await page.emulateMedia({ reducedMotion: "reduce" });
      for (const [route, title] of [
        ["/pacientes", "Pacientes"],
        ["/pacientes/novo", "Novo cadastro"],
        [`/pacientes/${patientId(4)}`, "Detalhes do cadastro"],
        [`/pacientes/${patientId(1)}/editar`, "Editar cadastro"],
      ]) {
        await page.goto(route!);
        await expect(page.getByRole("heading", { name: title!, exact: true })).toBeVisible();
        await expect(page.getByText("Carregando cadastro…")).toHaveCount(0);
        await expect(page.getByText("Buscando cadastros…")).toHaveCount(0);
        await expect(page.locator("html")).toHaveClass(new RegExp(theme));
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
          .toBe(true);
        // Ajuste do Claude (integração da T-0009): o axe às vezes media o contraste dos botões de
        // consentimento no meio de uma transição. Espera as animações e repete até passar; uma
        // violação que persiste continua falhando (mesmo padrão de e2e/supplies.spec.ts).
        await expect(async () => {
          await page.evaluate(
            () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          );
          await page.waitForFunction(() =>
            document.getAnimations().every((a) => a.playState !== "running" && !a.pending),
          );
          const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
          expect(
            axe.violations
              .filter((v) => ["serious", "critical"].includes(v.impact ?? ""))
              .map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
          ).toEqual([]);
        }).toPass({ intervals: [250, 500, 1000], timeout: 8000 });
      }
    });
  }
test("busca e abre; revela, oculta, edita; nenhum termo ou CPF em URLs", async ({ page }) => {
  const urls: string[] = [];
  page.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  await page.goto("/pacientes");
  await page.getByLabel("Buscar pessoa").fill(generatedCpf(1));
  await page.getByRole("button", { name: "Buscar", exact: true }).click();
  await page.getByRole("link", { name: "Ana Família Exemplo" }).click();
  await page.getByRole("button", { name: "Mostrar completo" }).click();
  await expect(page.getByText(formatCpf(generatedCpf(1)), { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Ocultar" }).click();
  await expect(page.getByText(formatCpf(generatedCpf(1)), { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Alterar", exact: true }).click();
  await expect(page.getByLabel("Novo CPF", { exact: true })).toHaveValue("");
  await page.getByLabel("Observações administrativas").fill("Contato conferido na recepção");
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(page.getByText("Contato conferido na recepção", { exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Alex Exemplo");
  await page.getByRole("option", { name: /Buscar pessoas por/ }).click();
  await page.getByRole("option", { name: /Alex Exemplo/ }).click();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${patientId(7)}$`));
  expect(
    urls.every(
      (url) =>
        ![generatedCpf(1), formatCpf(generatedCpf(1)), "Alex Exemplo", "Ana Família"].some((term) =>
          url.includes(term),
        ),
    ),
  ).toBe(true);
  const stored = await page.evaluate(() =>
    JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
  );
  expect(stored).not.toContain(generatedCpf(1));
  expect(stored).not.toContain(formatCpf(generatedCpf(1)));
});
test("cadastra criança com mãe e mostra dependentes", async ({ page }) => {
  await page.goto("/pacientes/novo");
  await page.getByLabel(/^Nome civil/).fill("Criança Sintética Atendimento");
  await page.getByLabel(/^Data de nascimento/).fill("2020-01-01");
  await expect(page.getByRole("heading", { name: "Responsável legal obrigatório" })).toBeVisible();
  await page.getByLabel(/^Sexo/).first().selectOption("female");
  await page.getByLabel("Ainda sem CPF").check();
  const mother = page.getByRole("group", { name: "Responsável 1", exact: true });
  await mother.getByLabel(/^Nome civil/).fill("Mãe Sintética Atendimento");
  await mother.getByLabel(/^Data de nascimento/).fill("1990-01-01");
  await mother.getByLabel(/^CPF/).fill(generatedCpf(100));
  await mother.getByLabel(/^Telefone 1 \*/).fill("82999998888");
  await page.getByRole("button", { name: "Cadastrar pessoa" }).click();
  await expect(page.getByRole("heading", { name: "Criança Sintética Atendimento", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Mãe Sintética Atendimento", exact: true }).click();
  await expect(page.getByRole("link", { name: "Criança Sintética Atendimento", exact: true })).toBeVisible();
});
test("provável duplicidade e cadastrar mesmo assim", async ({ page }) => {
  await page.goto("/pacientes/novo");
  await page.getByLabel(/^Nome civil/).fill("Ana Família Exemplo");
  await page.getByLabel(/^Data de nascimento/).fill("1980-03-12");
  await page.getByLabel(/^Sexo/).selectOption("female");
  await page.getByLabel(/^CPF/).fill(generatedCpf(101));
  await page.getByRole("button", { name: "Adicionar telefone" }).click();
  await page.getByLabel(/^Telefone 1 \*/).fill("82999998888");
  await page.getByRole("button", { name: "Cadastrar pessoa" }).click();
  await expect(page.getByRole("dialog", { name: "Provável duplicidade" })).toBeVisible();
  await page.getByRole("button", { name: "É outra pessoa, cadastrar mesmo assim" }).click();
  await expect(page.getByRole("heading", { name: "Detalhes do cadastro", exact: true })).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(patientId(1)));
});

test("navegação global não busca pessoas ao digitar Configurações", async ({ page }) => {
  const searches: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/patients/search")) searches.push(request.url());
  });
  await page.goto("/pacientes");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Configurações");
  await expect(page.getByRole("option", { name: "Configurações", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "Configurações", exact: true }).click();
  await expect(page).toHaveURL(/\/configuracoes$/);
  expect(searches).toEqual([]);
});
test("reutiliza mãe já cadastrada e abre auditoria pelo UUID da criança", async ({ page }) => {
  await page.goto("/pacientes/novo");
  await page.getByLabel(/^Nome civil/).fill("Criança Sintética Reutilização");
  await page.getByLabel(/^Data de nascimento/).fill("2020-01-01");
  await page.getByLabel(/^Sexo/).first().selectOption("female");
  await page.getByLabel("Ainda sem CPF").check();
  await page.getByLabel("Observações administrativas").fill("Nota preservada ao escolher responsável");
  const mother = page.getByRole("group", { name: "Responsável 1", exact: true });
  await mother.getByLabel(/^Nome civil/).fill("Ana Família Exemplo");
  await mother.getByLabel(/^Data de nascimento/).fill("1980-03-12");
  await mother.getByLabel(/^CPF/).fill(generatedCpf(1));
  await mother.getByLabel(/^Telefone 1 \*/).fill("82999998888");
  await page.getByRole("button", { name: "Cadastrar pessoa" }).click();
  await page.getByRole("button", { name: "Usar este cadastro como responsável" }).click();
  await expect(page.getByLabel(/^Nome civil/)).toHaveValue("Criança Sintética Reutilização");
  await expect(page.getByLabel("Observações administrativas")).toHaveValue("Nota preservada ao escolher responsável");
  await page.getByRole("button", { name: "Cadastrar pessoa" }).click();
  await expect(page.getByRole("link", { name: "Ana Família Exemplo", exact: true })).toHaveAttribute(
    "href",
    `/pacientes/${patientId(1)}`,
  );
  const id = new URL(page.url()).pathname.split("/").pop()!;
  await page.getByRole("link", { name: "Quem abriu este cadastro" }).click();
  await expect(page.getByLabel("Registro", { exact: true })).toHaveValue(id);
  await expect(page.getByLabel("Tipo de entidade")).toHaveValue("patient");
});
