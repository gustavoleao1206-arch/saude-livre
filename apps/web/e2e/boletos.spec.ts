// ADR-0071 (T-0108): os boletos vinculados à nota, com a API fictícia e só dados sintéticos. A conferência nas quatro larguras
// do Financeiro (1440, 1158, 768 e 390 px) e em 375 px, no claro e no escuro; as abas "Dados" e "Documento" do celular; o
// teclado; o que a tela faz quando a conta mudou ou a rede caiu; e quem só consulta. Os valores de verdade, com o banco, estão
// em boletos-real.spec.ts.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { barcodeSvg, boletoBarcode, boletoLine, scannedPdf } from "./support/documents";
import { useProfile } from "./support/env";

test.skip(
  process.env.BOLETO_LINKING_UNITS !== "*" || process.env.FINANCE_REDESIGN_UNITS !== "*",
  "Ativar os boletos nas notas e o Financeiro novo para as unidades de demonstração",
);
test.use({ reducedMotion: "reduce", timezoneId: "America/Maceio", actionTimeout: 15_000 });

/** A conta fictícia de R$ 123,45 (`src/mocks/commerce/seed`): três boletos que somam o mesmo valor. */
const ACCOUNT = "Conta administrativa 3";
const THREE = [
  { dueOn: "2027-01-15", cents: 4_115 },
  { dueOn: "2027-02-15", cents: 4_115 },
  { dueOn: "2027-03-15", cents: 4_115 },
] as const;
const lines = (base = 0) => THREE.map((b, i) => boletoLine(b.dueOn, b.cents, base + i + 1));

const settled = (page: Page) => expect(page.getByText(/^Carregando/)).toHaveCount(0);
const saved = (d: Locator) => expect(d.getByText("Tudo guardado. Nenhuma conta mudou ainda.")).toBeVisible();
const refused = (code: string, status: number) => ({
  status,
  contentType: "application/problem+json",
  body: JSON.stringify({ type: "about:blank", title: "Recusado", status, code }),
});
async function list(page: Page) {
  await page.goto("/financeiro/pagar");
  await expect(page.getByRole("heading", { level: 1, name: "Contas a pagar" })).toBeVisible();
  await settled(page);
}
/** Abre a conta pela lista e a janela de vincular, já com o quadro "Parcelas e boletos" carregado. */
async function linkFromAccount(page: Page): Promise<Locator> {
  await list(page);
  await page.getByRole("button", { name: new RegExp(`abrir ${ACCOUNT}$`) }).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("button", { name: "Vincular boletos" }).click();
  const d = page.getByRole("dialog", { name: "Vincular boletos" });
  await expect(d).toBeVisible();
  return page.getByRole("dialog").last();
}
async function typeCodes(d: Locator, codes: readonly string[]) {
  await d.getByLabel("Digitar ou colar a linha digitável").fill(codes.join("\n"));
  await d.getByRole("button", { name: "Adicionar", exact: true }).click();
  await expect(d.getByRole("heading", { name: /^Boleto \d+ de/ })).toHaveCount(codes.length);
  await saved(d);
}
/** Um PDF escaneado de verdade: uma folha por boleto, só com a imagem do código de barras. */
async function scanned(browser: Browser, boletos: readonly { dueOn: string; cents: number }[], base = 50) {
  const page = await browser.newPage({ viewport: { width: 1240, height: 1754 } });
  const photos = [];
  for (const [i, b] of boletos.entries()) {
    const code = boletoBarcode(b.dueOn, b.cents, String(base + i).padStart(25, "4"));
    await page.setContent(
      `<body style="margin:0;background:#fff"><div style="padding:300px 60px">${barcodeSvg(code, 2, 110)}</div></body>`,
    );
    photos.push({ jpeg: await page.screenshot({ type: "jpeg", quality: 90 }), width: 1240, height: 1754 });
  }
  await page.close();
  return { name: "boletos-escaneados.pdf", mimeType: "application/pdf", buffer: scannedPdf(photos) };
}

/** Sem rolagem lateral na página nem na janela, e nenhum texto cortado nela. */
async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const cut = await page.evaluate(() => {
    const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1);
    if (!dialog) return ["sem janela"];
    const wide = dialog.scrollWidth > dialog.clientWidth + 1 ? ["janela com rolagem lateral"] : [];
    const right = dialog.getBoundingClientRect().right;
    return [
      ...wide,
      ...[...dialog.querySelectorAll<HTMLElement>("h2, h3, h4, button, dt, dd, p, li, input")]
        .filter((e) => e.checkVisibility() && !e.closest(".sr-only"))
        .filter((e) => e.getBoundingClientRect().right > right + 1)
        .map((e) => `${String(innerWidth)}: ${e.innerText.slice(0, 60) || e.outerHTML.slice(0, 160)}`),
    ];
  });
  expect(cut).toEqual([]);
}
async function axe(page: Page) {
  await page.mouse.move(0, 0);
  await expect(page.locator("iframe:not([title])")).toHaveCount(0);
  await expect(async () => {
    // Com o leitor de PDF aberto, o Firefox sem janela não começa as transições de cor: elas terminam aqui.
    await page.evaluate(() => {
      for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish();
    });
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && !a.pending));
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      // O leitor de PDF é do navegador; dele, só o nome é nosso. No Firefox, o axe não consegue entrar nele.
      .exclude("iframe")
      .analyze();
    expect(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
  }).toPass({ timeout: 12_000, intervals: [200, 500, 1000] });
}

test("a conferência cabe nas cinco larguras, no claro e no escuro, sem texto cortado", async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(120_000);
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1440, height: 900 });
  const d = await linkFromAccount(page);
  await d.getByLabel("Arquivos dos boletos", { exact: true }).setInputFiles(await scanned(browser, THREE));
  await expect(d.getByRole("heading", { name: /^Boleto \d de 3/ })).toHaveCount(3, { timeout: 30_000 });
  await saved(d);
  for (const width of [1440, 1158, 768, 390, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(d.getByLabel("Resumo da vinculação")).toBeVisible();
    await fits(page);
    if (width === 1440 || width === 375) await axe(page);
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await axe(page);
});

test("celular: trocar entre Dados e Documento guarda o que foi digitado, e ver o boleto abre a página dele", async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(90_000);
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 390, height: 844 });
  const d = await linkFromAccount(page);
  await d
    .getByLabel("Arquivos dos boletos", { exact: true })
    .setInputFiles(await scanned(browser, [THREE[0], { dueOn: "2027-02-15", cents: 0 }], 60));
  await expect(d.getByRole("heading", { name: /^Boleto \d de 2/ })).toHaveCount(2, { timeout: 30_000 });
  await saved(d);
  await d.getByLabel("Valor do boleto", { exact: true }).fill("82,30");
  await d.getByRole("tab", { name: "Documento" }).click();
  await expect(d.getByLabel("Valor do boleto", { exact: true })).toBeHidden();
  await fits(page);
  await d.getByRole("tab", { name: "Dados" }).click();
  await expect(
    d
      .getByLabel("Valor do boleto", { exact: true })
      .or(d.getByText(/R\$\s82,30/))
      .first(),
  ).toBeVisible();
  await saved(d);
  // Do boleto para a página dele, e de volta.
  await d
    .getByRole("button", { name: /^Ver no documento|^Ver o documento|^Ver página/ })
    .last()
    .click();
  await expect(d.getByRole("tab", { name: "Documento" })).toHaveAttribute("aria-selected", "true");
  await d.getByRole("tab", { name: "Dados" }).click();
  await d.getByLabel("Confirmo as parcelas novas", { exact: true }).check();
  await expect(d.getByRole("button", { name: /^Vincular 2 boletos/ })).toBeEnabled();
});

test("só com o teclado: digitar os códigos, confirmar as parcelas, vincular e voltar à conta", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1440, height: 900 });
  const d = await linkFromAccount(page);
  const field = d.getByLabel("Digitar ou colar a linha digitável");
  await field.focus();
  await page.keyboard.insertText(lines(10).join("\n"));
  await page.keyboard.press("Tab");
  await expect(d.getByRole("button", { name: "Adicionar", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(d.getByRole("heading", { name: /^Boleto \d de 3/ })).toHaveCount(3);
  await saved(d);
  // A conta tinha uma data só: refazer as parcelas pede o aceite.
  const accept = d.getByLabel("Confirmo as parcelas novas", { exact: true });
  await accept.focus();
  await page.keyboard.press("Space");
  const link = d.getByRole("button", { name: /^Vincular 3 boletos/ });
  await expect(link).toBeEnabled();
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(d.getByText(/^3 boletos vinculados/)).toContainText(/R\$\s123,45/);
  // O leitor de tela ouve o resultado, e o foco continua na janela.
  await expect(d.getByRole("status").filter({ hasText: "3 boletos vinculados" })).toBeVisible();
  await expect(page.locator('[role="dialog"]:focus, [role="dialog"] :focus')).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog").getByText("Uma compra, 3 parcelas · 3 com boleto")).toBeVisible();
});

test("lista: uma compra em três parcelas abre e fecha na própria lista, também no celular", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await useProfile(context, "admin");
  await page.setViewportSize({ width: 1440, height: 900 });
  const d = await linkFromAccount(page);
  await typeCodes(d, lines(20));
  await d.getByLabel("Confirmo as parcelas novas", { exact: true }).check();
  await d.getByRole("button", { name: /^Vincular 3 boletos/ }).click();
  await expect(d.getByText(/^3 boletos vinculados/)).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await list(page);
    await expect(page.getByText(/contas em aberto, em \d+ parcelas/)).toBeVisible();
    const toggle = page.getByRole("button", { name: /^Ver as 3 parcelas/ }).first();
    await toggle.click();
    await expect(page.getByText(/^Uma compra de/)).toContainText("em 3 parcelas");
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await axe(page);
    await page.getByRole("button", { name: /^Fechar as 3 parcelas/ }).click();
    await expect(page.getByText(/^Uma compra de/)).toHaveCount(0);
  }
});

test("a conta mudou ou a rede caiu: a tela explica, não perde nada e deixa tentar de novo", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await useProfile(context, "admin");
  const d = await linkFromAccount(page);
  await typeCodes(d, lines(30));
  await d.getByLabel("Confirmo as parcelas novas", { exact: true }).check();
  const link = d.getByRole("button", { name: /^Vincular 3 boletos/ });
  await expect(link).toBeEnabled();
  let answer: ReturnType<typeof refused> | null = refused("finance.preview_changed", 409);
  await page.route(/\/finance\/boleto-drafts\/[^/]+\/confirm$/, (route) =>
    answer ? route.fulfill(answer) : route.fallback(),
  );
  await link.click();
  await expect(d.getByRole("alert").first()).toBeVisible();
  await expect(d.getByRole("heading", { name: /^Boleto \d de 3/ })).toHaveCount(3);
  answer = refused("service_unavailable", 503);
  await expect(link).toBeEnabled();
  await link.click();
  await expect(d.getByRole("alert").first()).toBeVisible();
  answer = null;
  await expect(link).toBeEnabled();
  await link.click();
  await expect(d.getByText(/^3 boletos vinculados/)).toBeVisible();
});

test("quem só consulta vê as parcelas e os boletos, sem os botões de mudar", async ({ page, context }) => {
  await useProfile(context, "auditor");
  await list(page);
  await expect(page.getByRole("button", { name: "Nova despesa" })).toHaveCount(0);
  await page.getByRole("button", { name: new RegExp(`abrir ${ACCOUNT}$`) }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByText(/^Uma compra,/)).toBeVisible();
  await expect(drawer.getByRole("button", { name: /Vincular boletos|Parcelar saldo/ })).toHaveCount(0);
});

test("o código do boleto não vai para o endereço, para o console nem fica guardado no navegador", async ({
  page,
  context,
}) => {
  await useProfile(context, "admin");
  const seen: string[] = [];
  page.on("request", (r) => seen.push(decodeURIComponent(r.url())));
  page.on("console", (m) => seen.push(m.text()));
  const d = await linkFromAccount(page);
  const codes = lines(40);
  await typeCodes(d, codes);
  seen.push(page.url(), await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })));
  seen.push(await d.innerText());
  for (const code of codes) expect(seen.some((s) => s.replace(/\D/g, "").includes(code))).toBe(false);
});
