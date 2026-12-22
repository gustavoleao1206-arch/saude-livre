// ADR-0039 (T-0067): E2E com mocks da consulta do CEP nos cadastros de endereço, pela API fictícia
// (`src/mocks/addresses/data.ts` atrás de e2e/support/fake-api.ts): o CEP preenche logradouro, bairro, cidade e UF;
// o CEP vai só no corpo do POST; os avisos de CEP inexistente e de consulta fora do ar; acessibilidade (axe) e sem
// rolagem horizontal a 375 px.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { useProfile } from "./support/env";

test.use({ reducedMotion: "reduce" });

async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await expect(async () => {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
    expect(
      (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map(
        (v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }),
      ),
    ).toEqual([]);
  }).toPass({ timeout: 8000, intervals: [200, 500, 1000] });
}

const cepRequest = (page: Page) =>
  page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/v1/addresses/cep-lookup");

for (const width of [375, 1440])
  test(`paciente (${String(width)}px): o CEP preenche o endereço, vai só no corpo e o foco vai para o Número`, async ({
    page,
    context,
  }) => {
    await useProfile(context, "recepcao");
    const urls: string[] = [];
    page.on("request", (request) => urls.push(decodeURIComponent(request.url())));
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/pacientes/novo");
    await expect(page.getByRole("heading", { name: "Novo cadastro", exact: true })).toBeVisible();

    const sent = cepRequest(page);
    await page.getByLabel("CEP", { exact: true }).fill("57035-123");
    expect((await sent).postDataJSON()).toEqual({ cep: "57035123" });
    await expect(page.getByLabel("Logradouro", { exact: true })).toHaveValue("Rua Simulada 123");
    await expect(page.getByLabel("Bairro", { exact: true })).toHaveValue("Bairro Simulado");
    await expect(page.getByLabel("Cidade", { exact: true })).toHaveValue("Maceió");
    await expect(page.getByLabel("UF", { exact: true })).toHaveValue("AL");
    await expect(page.getByText("Endereço do CEP preenchido. Confira e informe o número.")).toBeVisible();
    await expect(page.getByLabel("Número", { exact: true })).toBeFocused();

    // CEP que não existe: a mensagem do catálogo, e o endereço continua editável.
    await page.getByLabel("CEP", { exact: true }).fill("00123-456");
    await expect(page.getByText("CEP não encontrado. Confira o número ou preencha o endereço à mão.")).toBeVisible();
    await page.getByLabel("Logradouro", { exact: true }).fill("Rua Digitada à Mão");
    await expect(page.getByLabel("Logradouro", { exact: true })).toHaveValue("Rua Digitada à Mão");

    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await axe(page);
    // Nenhum CEP em URL (nem do web, nem da API).
    expect(urls.filter((url) => /57035|00123/.test(url))).toEqual([]);
  });

for (const width of [375, 768, 1280])
  test(`paciente (${String(width)}px): o botão "Buscar endereço" cabe ao lado do CEP e traz o endereço`, async ({
    page,
    context,
  }) => {
    await useProfile(context, "recepcao");
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/pacientes/novo");
    const cep = page.getByLabel("CEP", { exact: true });
    const search = page.getByRole("button", { name: "Buscar endereço", exact: true });
    await search.click();
    await expect(page.getByText("Digite os 8 números do CEP para buscar o endereço.")).toBeVisible();
    await expect(cep).toBeFocused();
    await cep.fill("57035-123");
    await expect(page.getByLabel("Logradouro", { exact: true })).toHaveValue("Rua Simulada 123");
    // O campo apagado volta com um clique, sem digitar o CEP outra vez.
    await page.getByLabel("Logradouro", { exact: true }).fill("");
    await search.click();
    await expect(page.getByLabel("Logradouro", { exact: true })).toHaveValue("Rua Simulada 123");
    await expect(page.getByLabel("Número", { exact: true })).toBeFocused();
    // Lado a lado, com os 9 caracteres do CEP inteiros, sem rolagem lateral.
    const [field, action] = [await cep.boundingBox(), await search.boundingBox()];
    expect(Math.abs(field!.y - action!.y)).toBeLessThanOrEqual(1);
    expect(action!.x).toBeGreaterThanOrEqual(field!.x + field!.width);
    expect(await cep.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await axe(page);
  });

test("paciente: a consulta fora do ar avisa e não trava o cadastro", async ({ page, context }) => {
  await useProfile(context, "recepcao");
  await page.goto("/pacientes/novo");
  await page.getByLabel("CEP", { exact: true }).fill("99123-456");
  await expect(page.getByText("A consulta do CEP não respondeu agora. Preencha o endereço à mão.")).toBeVisible();
  await page.getByLabel("Logradouro", { exact: true }).fill("Rua Sem Consulta");
  await expect(page.getByLabel("Logradouro", { exact: true })).toHaveValue("Rua Sem Consulta");
});

test("unidade nova: o CEP geral preenche a cidade e a UF; o CEP da rua preenche o logradouro e o bairro", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  await page.goto("/unidades");
  await page.getByRole("tab", { name: "Unidades", exact: true }).click();
  await page.getByRole("button", { name: "Nova unidade" }).click();
  const unit = page.getByRole("dialog", { name: "Nova unidade" });
  await unit.getByLabel("CEP (opcional)").fill("57000-000");
  await expect(unit.getByLabel("Cidade", { exact: true })).toHaveValue("Maceió");
  await expect(unit.getByLabel("UF", { exact: true })).toHaveValue("AL");
  await expect(unit.getByText("CEP geral de Maceió/AL. Informe o logradouro e o bairro.")).toBeVisible();
  await unit.getByLabel("CEP (opcional)").fill("57035-470");
  await expect(unit.getByLabel("Logradouro (opcional)")).toHaveValue("Rua Simulada 470");
  await expect(unit.getByLabel("Bairro (opcional)")).toHaveValue("Bairro Simulado");
  await expect(unit.getByLabel("Número (opcional)")).toBeFocused();
  await axe(page);
});
