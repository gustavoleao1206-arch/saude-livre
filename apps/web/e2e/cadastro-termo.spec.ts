// ADR-0065 (T-0102): o cadastro novo de pacientes e a contratação com o termo do pacote no navegador, com a API fictícia.
// O caminho com o banco de verdade está em cadastro-termo-real.spec.ts; as regras do servidor e os oito testes da
// especificação, em apps/api/test/packages/package-terms.e2e.test.ts.
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { generatedCpf, patientId } from "../src/mocks/patients/store";
import { useProfile as signIn, WEB_ORIGIN } from "./support/env";

test.skip(process.env.PATIENTS_REDESIGN_UNITS !== "*", "Ative o cadastro novo nas unidades sintéticas.");
test.use({ reducedMotion: "reduce" });

// A massa fictícia: Clara tem mãe, pai e avó; Davi, só a mãe.
const ANA = patientId(1);
const CLARA = patientId(3);
const DAVI = patientId(4);
const EVA = patientId(5);
const volumes = [
  [1440, 906],
  [1366, 768],
  [768, 1024],
  [390, 844],
] as const;

const evidence = async (page: Page, name: string, fullPage = false) => {
  if (!process.env.CCA_EVIDENCE) return;
  await settled(page);
  await page.screenshot({
    path: `${process.env.CCA_EVIDENCE}/${name}.png`,
    animations: "disabled",
    ...(fullPage && { fullPage }),
  });
};
const settled = async (page: Page) => {
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
};
const fits = async (page: Page, name: string) => {
  expect
    .soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), name)
    .toBeLessThanOrEqual(0);
};
const accessible = async (page: Page, name: string) => {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect
    .soft(
      result.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
      name,
    )
    .toEqual([]);
};

/** Fala com a API fictícia na sessão do navegador, como o web faria. */
function client(context: BrowserContext) {
  const headers: Record<string, string> = { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN };
  return async function api<T>(method: "GET" | "POST" | "PUT", path: string, data?: object): Promise<T> {
    const result = await context.request.fetch("/api/v1" + path, {
      method,
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      ...(data && { data }),
    });
    expect(result.ok(), `${method} ${path} · HTTP ${String(result.status())}`).toBe(true);
    return (await result.json()) as T;
  };
}
type Api = ReturnType<typeof client>;
/** Um pacote de 3 doses com prazo, o modelo oficial publicado e quem assina pela clínica. */
async function setup(api: Api) {
  const me = await api<C.SessionContext>("GET", "/me");
  const unitId = me.activeUnitId;
  const vaccines = await api<{ items: C.Vaccine[] }>("GET", "/vaccines?limit=20");
  const vaccine = vaccines.items.find((v) => v.status === "active")!;
  const pack = await api<C.VaccinePackage>("POST", "/vaccine-packages", {
    name: "Pacote Primeira Infância Exemplo",
    ageFromMonths: 0,
    ageToMonths: null,
    usageMonths: 12,
    items: [{ vaccineId: vaccine.id, doses: 3, intervalDays: 30 }],
  });
  await api("POST", "/sale-prices", { itemKind: "vaccine", itemId: vaccine.id, unitId, price: "100.00" });
  await api("POST", "/sale-prices", { itemKind: "package", itemId: pack.id, unitId: null, price: "240.00" });
  const term = await api<{ id: string }>("POST", "/package-terms", { body: C.PACKAGE_TERM_MODEL_BODY });
  await api("POST", `/package-terms/${term.id}/publish`);
  const settings = await api<C.PackageTermSettings>("GET", "/package-term-settings");
  for (const unit of settings.units)
    await api("PUT", `/package-term-settings/${unit.unitId}`, {
      representativeUserId: unit.candidates[0]!.userId,
      representativeRole: "Administração",
      contactPhone: "+558233001000",
      contactEmail: null,
      version: unit.version,
    });
  return { unitId, pack };
}
async function draft(api: Api, beneficiary: string, payer: string, parties?: C.PackagePartiesRequest) {
  const { unitId, pack } = await setup(api);
  return api<C.Sale>("POST", "/sales", {
    unitId,
    payerPersonId: payer,
    items: [
      {
        itemKind: "package",
        itemId: pack.id,
        beneficiaryPersonId: beneficiary,
        quantity: 1,
        ...(parties && { parties }),
      },
    ],
  });
}
const preview = (page: Page) => page.getByRole("region", { name: "Prévia do termo" });
const signers = (page: Page) => page.getByRole("region", { name: /Quem vai assinar|Assinaturas/ });

for (const [width, height] of volumes)
  test(`T8 · novo cadastro e edição em ${width}×${height}: vincular e salvar à vista, sem rolagem lateral`, async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000);
    await signIn(context, "admin");
    await page.setViewportSize({ width, height });
    for (const [url, title, save] of [
      ["/pacientes/novo", "Novo cadastro", "Salvar cadastro"],
      [`/pacientes/${CLARA}/editar`, "Editar paciente", "Salvar alterações"],
    ] as const) {
      await page.goto(url);
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      await settled(page);
      await evidence(page, `ficha-${url.endsWith("novo") ? "nova" : "edicao"}-${width}`);
      await expect.soft(page.getByLabel(/^Nome civil/)).toBeInViewport();
      await expect.soft(page.getByRole("button", { name: save, exact: true })).toBeInViewport({ ratio: 1 });
      const link = page.getByRole("button", { name: "Vincular responsável", exact: true });
      // Na mesa e no tablet, sem rolar. No celular, a seção vem logo depois da identificação.
      if (width >= 768) await expect.soft(link).toBeInViewport({ ratio: 1 });
      await fits(page, `${title} ${width}`);
      if (width === 1440 || width === 390) await accessible(page, `${title} ${width}`);
      await link.click();
      const panel = page.getByRole("dialog", { name: "Vincular responsável" });
      await expect(panel.getByLabel("Buscar pessoa cadastrada")).toBeFocused();
      if (width === 390) expect(Math.round((await panel.boundingBox())!.width)).toBe(390);
      await evidence(page, `painel-${url.endsWith("novo") ? "novo" : "edicao"}-${width}`);
      await fits(page, `painel ${width}`);
      if (width === 1440 || width === 390) await accessible(page, `painel ${width}`);
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(link).toBeFocused();
    }
  });

test("T8 · tema escuro na ficha, no painel e no termo", async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await signIn(context, "admin");
  await page.setViewportSize({ width: 1440, height: 906 });
  const both = { contractorPersonId: ANA, legalRepresentativePersonId: ANA };
  const sale = await draft(client(context), DAVI, EVA, both);
  await page.goto(`/pacientes/${CLARA}/editar`);
  await settled(page);
  await accessible(page, "ficha escura");
  await evidence(page, "ficha-edicao-escuro");
  await page.getByRole("button", { name: "Vincular responsável", exact: true }).click();
  await accessible(page, "painel escuro");
  await page.goto(`/vendas/${sale.id}/pacote/${sale.items[0]!.id}`);
  await expect(preview(page)).toBeVisible();
  await settled(page);
  await accessible(page, "termo escuro");
  await evidence(page, "termo-escuro");
});

for (const [width, height] of [
  [1366, 768],
  [390, 844],
] as const)
  test(`T2 e T8 · da ficha nova ao termo, sem redigitar nada, em ${width}px`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await signIn(context, "admin");
    await page.setViewportSize({ width, height });
    const { pack } = await setup(client(context));
    const created: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && /\/api\/v1\/patients$/.test(new URL(r.url()).pathname)) created.push(r.url());
    });

    // 1. A criança e a mãe nascem no mesmo salvamento.
    await page.goto("/pacientes/novo");
    await page.getByLabel(/^Nome civil/).fill("Lia Exemplo Nova");
    await page.getByLabel(/^Data de nascimento/).fill(`${new Date().getUTCFullYear() - 2}-03-10`);
    await page.getByLabel(/^Sexo/).selectOption("female");
    await page.getByLabel(/^CPF/).fill(generatedCpf(801));
    await page.getByRole("button", { name: "Vincular responsável", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Vincular responsável" });
    await panel.getByLabel("Buscar pessoa cadastrada").fill("Marta Exemplo Nova");
    await panel.getByRole("button", { name: "Buscar", exact: true }).click();
    await panel.getByRole("button", { name: "Cadastrar aqui" }).click();
    // O nome digitado na busca não é pedido de novo.
    await expect(panel.getByLabel(/^Nome civil/)).toHaveValue("Marta Exemplo Nova");
    // O painel leva o cursor ao nome logo depois de abrir o cadastro: digitar antes disso poria o CPF no nome.
    await expect(panel.getByLabel(/^Nome civil/)).toBeFocused();
    await panel.getByLabel(/^CPF/).fill(generatedCpf(802));
    await panel.getByLabel(/^Data de nascimento/).fill("1990-05-20");
    await panel
      .getByLabel(/^Número do telefone 1|^Telefone/)
      .first()
      .fill("82990008020");
    await panel.getByLabel(/^Parentesco/).selectOption("mother");
    await panel.getByRole("button", { name: "A mesma pessoa exerce os dois papéis" }).click();
    await evidence(page, `painel-cadastrar-${width}`);
    await panel.getByRole("button", { name: "Vincular e voltar" }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByText("Vínculo pendente de salvar").first()).toBeVisible();
    await evidence(page, `ficha-preenchida-${width}`);
    await page.getByRole("button", { name: "Salvar cadastro", exact: true }).dblclick();
    await expect(page).toHaveURL(/\/pacientes\/[0-9a-f-]{36}$/);
    expect(created).toHaveLength(1);

    // 2. Venda: o cadastro sugere, um clique escolhe.
    await page.goto("/vendas/nova");
    await page.getByRole("combobox", { name: "Paciente para novos itens" }).fill("Lia Exemplo Nova");
    await page.getByRole("option", { name: /Lia Exemplo Nova/ }).click();
    const lookup = page.getByRole("combobox", { name: /Buscar vacina/ });
    await lookup.fill(pack.name);
    await page.getByRole("option", { name: new RegExp(pack.name) }).click();
    const row = page.getByRole("article", { name: new RegExp(pack.name) });
    await row.getByRole("button", { name: "Marta Exemplo Nova contrata e representa" }).click();
    await expect(row.getByText("Contrata e representa:")).toBeVisible();
    await evidence(page, `venda-contratacao-${width}`);
    await fits(page, `venda ${width}`);
    await page.getByRole("button", { name: /Alterar quem contrata/ }).click();
    await page.getByRole("button", { name: "Marta Exemplo Nova paga" }).click();
    await expect(page.getByText("Rascunho salvo", { exact: true })).toBeVisible();
    const saleId = new URL(page.url()).searchParams.get("rascunho")!;

    // 3. O termo, ainda como prévia do orçamento.
    const api = client(context);
    const sale = await api<C.Sale>("GET", `/sales/${saleId}`);
    expect(sale.payer!.name).toBe("Marta Exemplo Nova");
    await page.goto(`/vendas/${saleId}/pacote/${sale.items[0]!.id}`);
    await expect(preview(page).getByText("Prévia do orçamento · sem valor de contrato")).toBeVisible();
    for (const value of ["Marta Exemplo Nova", "Marta Exemplo Nova (mãe)", "Lia Exemplo Nova", pack.name])
      await expect(preview(page).getByText(value, { exact: true }).first()).toBeVisible();
    await expect(preview(page).getByText("Não informado")).toHaveCount(0);
    await expect(signers(page).getByRole("listitem")).toHaveCount(2);
    await fits(page, `termo ${width}`);
    await settled(page);
    await accessible(page, `termo ${width}`);
    await evidence(page, `termo-orcamento-${width}`, true);
    expect(await page.content()).not.toContain(C.formatCpf(generatedCpf(802)));
  });

test("T3 · o avô que só paga não assina; quando assume a dívida, é identificado e convidado", async ({
  page,
  context,
}) => {
  await signIn(context, "admin");
  await page.setViewportSize({ width: 1440, height: 906 });
  const sale = await draft(client(context), CLARA, EVA);
  await page.goto(`/vendas/${sale.id}/pacote/${sale.items[0]!.id}`);
  const who = page.getByRole("group", { name: "Quem contrata?" });
  // T4: dois representantes ativos, e nada vem marcado.
  await expect(who.getByRole("radio", { checked: true })).toHaveCount(0);
  await who.getByRole("radio", { name: /Ana Família Exemplo/ }).check();
  await expect(preview(page).getByText("Pagador, se diferente")).toBeVisible();
  await expect(preview(page).getByText(/\( X \) Contratante/)).toBeVisible();
  await expect(signers(page).getByRole("listitem")).toHaveCount(2);
  await settled(page);
  await evidence(page, "termo-pagador-1440");
  const debt = page.getByRole("group", { name: "Quem assumirá a dívida?" });
  await debt.getByRole("radio", { name: /Eva Avó Exemplo.*Assumirá a dívida/ }).check();
  await expect(preview(page).getByText(/\( X \) Responsável/)).toBeVisible();
  await expect(signers(page).getByRole("listitem")).toHaveCount(3);
  await expect(preview(page).getByText("CPF do responsável financeiro")).toBeVisible();
  await evidence(page, "termo-assume-divida-1440");
});

test("T7 · corrige o responsável a partir do termo e volta, com a prévia nova e a venda intacta", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await signIn(context, "admin");
  await page.setViewportSize({ width: 1440, height: 906 });
  const api = client(context);
  const both = { contractorPersonId: ANA, legalRepresentativePersonId: ANA };
  const made = await draft(api, DAVI, EVA, both);
  const sale = await api<C.Sale>("POST", `/sales/${made.id}/confirm`, { version: made.version });
  // O contato da mãe some do cadastro: vira uma pendência exata do termo.
  const mother = await api<C.Patient>("GET", `/patients/${ANA}`);
  const patched = await context.request.fetch(`/api/v1/patients/${ANA}`, {
    method: "PATCH",
    headers: { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN },
    data: { version: mother.version, email: null, phones: [{ number: mother.phones[0]!.number, whatsapp: false }] },
  });
  expect(patched.ok()).toBe(true);
  const term = `/vendas/${sale.id}/pacote/${sale.items[0]!.id}`;
  await page.goto(term);
  const missing = page.getByRole("region", { name: "O que falta" });
  await expect(missing.getByText("Falta o WhatsApp ou o e-mail do contratante")).toBeVisible();
  await evidence(page, "termo-pendencia-1440");
  await missing
    .getByRole("listitem")
    .filter({ hasText: "Falta o WhatsApp ou o e-mail do contratante" })
    .getByRole("link")
    .click();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${ANA}/editar\\?`));
  await page.getByLabel(/^Nome civil/).fill("Ana Família Exemplo Corrigida");
  await page.getByLabel(/^E-mail/).fill("ana.corrigida@example.test");
  await evidence(page, "ficha-volta-ao-termo-1440");
  await page.getByRole("button", { name: "Salvar e voltar ao termo", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(term + "$"));
  await expect(preview(page).getByText("Ana Família Exemplo Corrigida", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Falta o WhatsApp ou o e-mail do contratante")).toHaveCount(0);
  const after = await api<C.Sale>("GET", `/sales/${sale.id}`);
  expect({ number: after.number, version: after.version, total: after.total, status: after.status }).toEqual({
    number: sale.number,
    version: sale.version,
    total: sale.total,
    status: "confirmed",
  });
});

test("do orçamento à ficha e de volta: o vínculo novo já aparece na escolha", async ({ page, context }) => {
  test.setTimeout(90_000);
  await signIn(context, "admin");
  await page.setViewportSize({ width: 1366, height: 768 });
  const api = client(context);
  // O cadastro de menor já pede um responsável legal, então Davi chega com a mãe. O vínculo novo é o segundo
  // representante.
  const sale = await draft(api, DAVI, EVA);
  await page.goto(`/vendas/${sale.id}/pacote/${sale.items[0]!.id}`);
  await expect(page.getByRole("button", { name: "Ana Família Exemplo contrata e representa" })).toBeVisible();
  await page.goto(`/pacientes/${DAVI}/editar?abrir=responsavel&voltar=orcamento&venda=${sale.id}`);
  const panel = page.getByRole("dialog", { name: "Vincular responsável" });
  await panel.getByLabel("Buscar pessoa cadastrada").fill("Bruno Família");
  await panel.getByRole("button", { name: "Buscar", exact: true }).click();
  await panel.getByRole("button", { name: /Bruno Família Exemplo/ }).click();
  await panel.getByLabel(/^Parentesco/).selectOption("father");
  // Nada vem marcado: quem vincula diz o papel.
  await expect(panel.getByRole("checkbox", { name: /Responsável legal/ })).not.toBeChecked();
  await expect(panel.getByRole("checkbox", { name: /Responsável financeiro/ })).not.toBeChecked();
  await panel.getByRole("checkbox", { name: /Responsável legal/ }).check();
  await panel.getByRole("button", { name: "Vincular e voltar" }).click();
  await page.getByRole("button", { name: "Salvar e voltar ao orçamento", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/vendas/${sale.id}/editar`));
  const row = page.getByRole("article", { name: /Pacote Primeira Infância/ });
  const who = row.getByRole("group", { name: "Quem contrata?" });
  await expect(who.getByRole("radio", { name: /Bruno Família Exemplo/ })).toBeVisible();
  await expect(who.getByRole("radio", { checked: true })).toHaveCount(0);
});

test("T7 e T8 · o Voltar do navegador pergunta antes de perder o que foi digitado, na ficha e no painel", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await signIn(context, "admin");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/pacientes/${DAVI}`);
  // Navegação dentro do site: é o caso que o aviso de fechar a aba não cobre.
  await page.getByRole("button", { name: "Alterar", exact: true }).first().click();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${DAVI}/editar`));
  const social = page.getByLabel(/^Nome social/);
  await social.fill("Davizinho");
  const asked: string[] = [];
  let leave = false;
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void (leave ? dialog.accept() : dialog.dismiss());
  });
  const back = () => page.evaluate(() => setTimeout(() => history.back(), 0));
  await back();
  await expect.poll(() => asked.length).toBe(1);
  await expect(page).toHaveURL(new RegExp(`/pacientes/${DAVI}/editar`));
  await expect(social).toHaveValue("Davizinho");
  // O mesmo com o painel aberto e um responsável pela metade.
  await page.getByRole("button", { name: "Vincular responsável", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Vincular responsável" });
  await panel.getByLabel("Buscar pessoa cadastrada").fill("Bruno Família");
  await panel.getByRole("button", { name: "Buscar", exact: true }).click();
  await panel.getByRole("button", { name: /Bruno Família Exemplo/ }).click();
  await back();
  await expect.poll(() => asked.length).toBe(2);
  await expect(panel).toBeVisible();
  leave = true;
  await back();
  await expect(page).toHaveURL(new RegExp(`/pacientes/${DAVI}$`));
  expect(asked).toEqual(["confirm", "confirm", "confirm"]);
});
