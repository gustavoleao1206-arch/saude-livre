import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  VaccinePackageDetailSchema,
  VaccinePackagePageSchema,
  VaccinePackagePricingSchema,
  type VaccinePackage,
} from "@sl/contracts";
import { catalogFixture, packageFixture } from "../tests/packages/catalog-fixture";
import { useProfile } from "./support/env";

test.skip(process.env.PACKAGE_WORKSPACE_UNITS !== "*", "Ativar o catálogo nas unidades de demonstração");
test.use({ reducedMotion: "reduce" });

async function capture(page: Page, key: string) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  if (process.env.CCA_EVIDENCE)
    await page.screenshot({ path: process.env.CCA_EVIDENCE + "/pacotes-" + key + ".png", animations: "disabled" });
}
async function check(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(async () => {
    const check = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(check.violations.map((v) => [v.id, v.nodes.slice(0, 4).map((n) => [n.target, n.failureSummary])])).toEqual(
      [],
    );
  }).toPass({ timeout: 8000, intervals: [250, 500, 1000] });
}
function models() {
  const items = [
    packageFixture(1, "Proteção de férias"),
    packageFixture(2, "Família em viagem"),
    packageFixture(3, "Primeiros cuidados"),
    packageFixture(4, "Campanha de inverno"),
  ];
  items[1]!.current.usageMonths = null;
  items[1]!.ageToMonths = null;
  items[1]!.current.items[1]!.doses = 1;
  items[1]!.current.totalDoses = 4;
  items[2]!.current.usageMonths = 6;
  items[3]!.ageFromMonths = 6;
  return items;
}
async function catalogue(page: Page, items: VaccinePackage[]) {
  const state = { problem: false, term: true, price: "900.00" };
  await page.route("**/api/v1/vaccine-packages**", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const url = new URL(route.request().url());
    const unitId = url.searchParams.get("unitId")!;
    const suffix = url.pathname.split("/vaccine-packages")[1];
    if (!suffix) {
      if (state.problem) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: VaccinePackagePageSchema.parse({ items, nextCursor: null }) });
    }
    if (suffix === "/offers") {
      const book = catalogFixture(unitId, items);
      if (!state.term) book.termId = null;
      book.packages.forEach((p, i) => {
        p.price = [state.price, "720.00", "850.00", null][i] ?? null;
      });
      return route.fulfill({ json: book });
    }
    const p = items.find((item) => suffix.startsWith("/" + item.id));
    if (!p) return route.fallback();
    if (suffix.endsWith("/pricing"))
      return route.fulfill({
        json: VaccinePackagePricingSchema.parse({
          packageId: p.id,
          unitId,
          versionNumber: p.current.number,
          items: p.current.items.map((i) => ({ ...i, unitPrice: "200.00", subtotal: (200 * i.doses).toFixed(2) })),
          listTotal: "1000.00",
          packagePrice: "900.00",
          discount: "100.00",
          discountPercent: "10.00",
        }),
      });
    return route.fulfill({ json: VaccinePackageDetailSchema.parse({ ...p, versions: [p.current] }) });
  });
  return state;
}

test("distingue ausência de modelo, filtro e falha sem liberar venda sem termo", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1280, height: 800 });
  const items: VaccinePackage[] = [];
  const state = await catalogue(page, items);
  state.term = false;
  await page.goto("/pacotes");
  await expect(page.getByRole("heading", { name: "Monte seu primeiro pacote" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Criar pacote" })).toHaveAttribute("href", "/pacotes/novo");
  await expect(page.getByRole("link", { name: "Abrir termo" })).toBeVisible();
  await capture(page, "primeiro-acesso");
  await check(page);
  state.problem = true;
  await page.reload();
  await expect(page.getByRole("button", { name: "Tentar novamente" })).toBeVisible();
  await expect(page.getByText("Monte seu primeiro pacote")).toHaveCount(0);
  state.problem = false;
  items.push({ ...packageFixture(), status: "inactive" });
  await page.getByRole("button", { name: "Tentar novamente" }).click();
  await page.getByRole("button", { name: "Ver todos" }).click();
  await expect(page.getByRole("button", { name: "Proteção de férias", exact: true })).toBeVisible();
  items[0]!.status = "active";
  await page.reload();
  await expect(page.getByText("Termo sem publicação")).toBeVisible();
  await expect(page.getByRole("link", { name: /Vender pacote/ })).toHaveCount(0);
  await useProfile(context, "recepcao");
  await page.goto("/pacotes");
  await expect(page.getByText(/administrador precisa publicar o termo/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Novo pacote|Abrir termo/ })).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const)
  for (const width of [1280, 768, 390]) {
    test(`catálogo, busca e teclado · ${width}px · ${theme}`, async ({ page, context }) => {
      test.setTimeout(120000);
      await useProfile(context, "admin");
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 900 });
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      const items = models();
      await catalogue(page, items);
      await page.goto("/pacotes");
      const entry = page.getByRole("button", { name: "Proteção de férias", exact: true });
      await expect(entry).toBeVisible();
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      if (width === 1280) await expect(entry).toBeInViewport();
      await capture(page, `catalogo-${theme}-${width}`);
      await check(page);
      const search = page.getByLabel("Buscar pacote por nome, código ou vacina");
      await search.fill("sem correspondência");
      await page.getByRole("button", { name: "Limpar busca" }).click();
      await search.fill("protecao influenza");
      await expect(page.getByText("1 resultado", { exact: true })).toBeVisible();
      await entry.focus();
      await page.keyboard.press("Enter");
      const sheet = page.getByRole("dialog", { name: "Detalhes do pacote" });
      await expect(sheet.getByRole("button", { name: "Visualizar como cliente" })).toBeVisible();
      await expect(sheet.getByText(/Economia de R\$\s100,00/)).toBeVisible();
      await expect.poll(() => sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await capture(page, `detalhes-${theme}-${width}`);
      await page.keyboard.press("Escape");
      await expect(entry).toBeFocused();
      await expect(search).toHaveValue("protecao influenza");
      await page.getByRole("button", { name: "Exibir grade" }).click();
      await expect(entry).toBeVisible();
      await check(page);
    });
  }

test("compara três, revalida proposta, imprime só conteúdo público e permite reversão local", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1280, height: 800 });
  const items = models();
  const state = await catalogue(page, items);
  await page.goto("/pacotes");
  for (const item of items.slice(0, 3)) await page.getByRole("checkbox", { name: "Comparar " + item.name }).check();
  await expect(page.getByRole("checkbox", { name: "Comparar Campanha de inverno" })).toBeDisabled();
  await page.getByRole("button", { name: "Comparar (3)" }).click();
  const comparison = page.getByRole("dialog", { name: "Comparar ofertas" });
  await expect(comparison.getByText("Sem prazo")).toBeVisible();
  await capture(page, "comparacao");
  state.price = "950.00";
  await comparison.getByRole("button", { name: "Visualizar como cliente" }).first().click();
  const proposal = page.getByRole("dialog", { name: "Proposta para o cliente" });
  await expect(proposal.getByText(/A oferta foi atualizada/)).toBeVisible();
  await expect(proposal.getByRole("link", { name: /Vender pacote/ })).toHaveAttribute(
    "href",
    /preco=950\.00.*ate=2026-06-14/,
  );
  await expect(proposal).not.toContainText(/Anotação interna|126\.0000|margem|Administrador Exemplo/i);
  await expect(proposal.getByRole("button", { name: /Validade da proposta em 14\/06\/2026/ })).toBeVisible();
  const content = proposal.getByRole("region", { name: "Conteúdo da proposta" });
  const print = proposal.getByRole("button", { name: /Imprimir ou salvar em PDF/ });
  expect(await content.evaluate((node) => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await print.evaluate((node) => node.getBoundingClientRect().top),
  );
  await capture(page, "proposta");
  await page.emulateMedia({ media: "print" });
  const paper = page.locator(".commerce-receipt");
  await expect(paper).toBeVisible();
  await expect(paper).toContainText(/R\$\s950,00/);
  await expect(paper).not.toContainText(/Anotação interna|126\.0000|margem|Administrador Exemplo/i);
  await expect(page.locator("main")).not.toBeVisible();
  await page.emulateMedia({ media: "screen" });
  await page.keyboard.press("Escape");
  await expect(proposal).not.toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Visão clássica" }).click();
  await expect(page.getByLabel("Buscar por nome", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: items[0]!.name, exact: true })).toBeVisible();
  await capture(page, "catalogo-anterior");
  await page.getByRole("button", { name: "Voltar à central de pacotes" }).click();
  await expect(page.getByLabel("Buscar pacote por nome, código ou vacina")).toBeVisible();
});

test("termo exige revisão explícita e conserva rascunho até o servidor confirmar", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.goto("/pacotes/termo");
  await page.getByRole("button", { name: "Novo rascunho" }).click();
  const modal = page.getByRole("dialog");
  await modal.getByLabel(/Texto do termo/).fill("Texto inteiramente fictício para verificação de interface.");
  await modal.getByRole("button", { name: "Salvar rascunho" }).click();
  await page.getByRole("button", { name: "Publicar versão 1" }).click();
  const publish = modal.getByRole("button", { name: "Confirmar publicação" });
  await expect(publish).toBeDisabled();
  await modal.getByRole("checkbox", { name: /revisão jurídica/ }).check();
  await publish.click();
  await expect(page.getByRole("heading", { name: /Versão 1 · Publicado · Atual/ })).toBeVisible();
  await capture(page, "termo");
  await check(page);
});

for (const [width, height] of [
  [1280, 800],
  [375, 667],
] as const)
  test(`termo longo: publicar e fechar ficam à vista em ${width} × ${height}`, async ({ page, context }) => {
    await useProfile(context, "admin");
    await page.setViewportSize({ width, height });
    await page.goto("/pacotes/termo");
    await page.getByRole("button", { name: "Novo rascunho" }).click();
    const modal = page.getByRole("dialog");
    const body = Array.from({ length: 60 }, (_, i) => `Cláusula fictícia ${i + 1}, só para medir a janela.`).join(
      "\n\n",
    );
    await modal.getByLabel(/Texto do termo/).fill(body);
    await modal.getByRole("button", { name: "Salvar rascunho" }).click();
    await expect(page.getByText(/Rascunho da versão 1 salvo\. Ele ainda não vale/)).toBeVisible();
    await page.getByRole("button", { name: "Publicar versão 1" }).click();
    const text = modal.getByRole("region", { name: "Texto da versão 1" });
    const inView = async () => {
      await expect(modal.getByRole("checkbox", { name: /revisão jurídica/ })).toBeInViewport({ ratio: 1 });
      await expect(modal.getByRole("button", { name: "Confirmar publicação" })).toBeInViewport({ ratio: 1 });
      await expect(modal.getByRole("button", { name: "Fechar" })).toBeInViewport({ ratio: 1 });
    };
    await inView();
    await capture(page, `termo-publicar-${width}`);
    await check(page);
    // O fim do texto continua ao alcance, e a rolagem não leva o botão embora.
    await text.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(modal.getByText(/Cláusula fictícia 60,/)).toBeVisible();
    await inView();
    // Fechar não publica.
    await modal.getByRole("button", { name: "Fechar" }).click();
    await expect(page.getByRole("button", { name: "Publicar versão 1" })).toBeVisible();
  });

test("retoma a última área no menu e respeita o catálogo por link direto", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/pacotes/termo");
  await expect(page.getByRole("button", { name: "Novo rascunho" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Object.values(sessionStorage).includes("/pacotes/termo"))).toBe(true);
  await page.goto("/vendas");
  await page
    .getByRole("navigation", { name: "Navegação principal" })
    .getByRole("link", { name: "Pacotes e planos", exact: true })
    .click();
  await expect(page).toHaveURL(/\/pacotes\/termo$/);
  await page.goto("/pacotes");
  await expect(page.getByRole("heading", { level: 1, name: "Pacotes de vacinação" })).toBeVisible();
  await expect(page).toHaveURL(/\/pacotes$/);
});

test("preserva a página, o filtro e o foco em listas grandes e nomes longos", async ({ page, context }) => {
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 390, height: 900 });
  const items = Array.from({ length: 48 }, (_, i) => packageFixture(i + 1, "Família fictícia " + String(i + 1)));
  const longName = "Família de exemplo " + "A".repeat(95);
  items[12]!.name = longName;
  await catalogue(page, items);
  await page.goto("/pacotes");
  const search = page.getByLabel("Buscar pacote por nome, código ou vacina");
  await search.fill("familia");
  await page.getByRole("button", { name: "Próxima", exact: true }).click();
  const entry = page.getByRole("button", { name: longName, exact: true });
  await expect(entry).toBeVisible();
  await entry.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Detalhes do pacote" }).getByText(longName, { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(entry).toBeFocused();
  await expect(search).toHaveValue("familia");
  await expect(page.getByText("2 de 4", { exact: true })).toBeVisible();
  await check(page);
});

for (const theme of ["light", "dark"])
  for (const width of [1280, 768, 390]) {
    test("Recepção · cinco doses · " + theme + " · " + width, async ({ page, context }) => {
      await useProfile(context, "recepcao");
      await page.addInitScript((t) => localStorage.setItem("theme", t), theme);
      await page.setViewportSize({ width, height: width === 1280 ? 800 : width === 768 ? 1024 : 844 });
      const uid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
      const appointmentId = uid(200);
      const startsAt = "2026-12-21T13:00:00.000Z";
      const model = packageFixture(1, "Acompanhamento anual");
      const row = {
        saleItemId: uid(100),
        saleNumber: 158,
        person: "Ana Família Exemplo",
        packageName: model.name,
        payment: "paid",
        usableUntil: "2027-06-01",
        contracted: 5,
        applied: 2,
        scheduled: 1,
        unscheduled: 2,
        cancelled: 0,
        expired: 0,
        review: 0,
        incomplete: false,
        nextAt: startsAt,
        today: false,
        due: false,
      };
      await page.route("**/api/v1/package-journeys/query", async (route) => {
        const query = route.request().postDataJSON() as { unitId: string; saleItemId?: string };
        const unit = { id: query.unitId, name: "Ponta Verde" };
        const detail = {
          personId: uid(202),
          reserved: [uid(3)],
          termVersion: 1,
          statement: {
            saleId: uid(201),
            saleItemId: row.saleItemId,
            saleNumber: row.saleNumber,
            soldUnit: unit,
            sold: { userId: uid(45), name: "Marina Exemplo", at: "2026-06-01T14:00:00.000Z" },
            payer: { personId: uid(46), name: "Beatriz Exemplo" },
            packageId: model.id,
            packageName: model.name,
            versionNumber: 1,
            usableUntil: row.usableUntil,
            contracted: 5,
            applied: 2,
            available: 3,
            cancelled: 0,
            nextReturn: { kind: "scheduled", at: startsAt, unit },
            total: "900.00",
            paid: "900.00",
            toReceive: "0.00",
            doses: [1, 2, 3, 4, 5].map((n) => ({
              entitlementId: uid(n),
              vaccineId: uid(n < 4 ? 30 : 31),
              vaccineName: n < 4 ? "Imunizante A" : "Imunizante B",
              position: n < 4 ? 1 : 2,
              doseIndex: n < 4 ? n : n - 3,
              vaccineDoses: n < 4 ? 3 : 2,
              status: n < 3 ? "applied" : n === 3 ? "reserved" : "pending",
              dueAt: "2026-06-01T14:00:00.000Z",
              expired: false,
              cancelledAt: null,
              scheduled: n === 3 ? { appointmentId, startsAt, unit } : null,
              application:
                n < 3
                  ? {
                      applicationId: uid(40 + n),
                      appliedAt: n === 1 ? "2026-06-02T14:00:00.000Z" : "2026-09-03T14:00:00.000Z",
                      dose: "D" + n,
                      unit,
                      lot: { id: uid(50 + n), number: "DEMO-0" + n },
                      professional: { userId: uid(60), name: "Elisa Exemplo" },
                    }
                  : null,
            })),
          },
        };
        return route.fulfill({
          json: {
            asOf: "2026-12-17T18:30:00.000Z",
            today: 0,
            unscheduled: 1,
            due: 0,
            expired: 0,
            total: 1,
            rows: [row],
            detail: query.saleItemId ? detail : null,
          },
        });
      });
      await page.goto("/pacotes/vendidos");
      const field = page.getByLabel("Buscar por paciente, responsável ou número da venda");
      await field.fill("ana familia");
      const open = page.getByRole("button", { name: /Abrir ficha de Ana Família/ });
      await expect(open).toBeVisible();
      await open.press("Enter");
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("2 de 5 doses aplicadas · 1 agendada · 2 a agendar")).toBeVisible();
      await expect(dialog.getByText(/3 a utilizar/)).toBeVisible();
      await expect(dialog.getByRole("link", { name: "Ver agendamento" }).first()).toHaveAttribute(
        "href",
        "/agendamentos/" + appointmentId,
      );
      await expect(dialog.getByRole("progressbar")).toHaveAttribute("value", "2");
      await expect(dialog.getByText(/Carregando dados/)).toHaveCount(0);
      await check(page);
      await capture(page, "retorno-" + theme + "-" + width);
      await page.keyboard.press("Escape");
      await expect(open).toBeFocused();
      await expect(field).toHaveValue("ana familia");
    });
  }
