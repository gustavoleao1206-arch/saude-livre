// Teste opt-in com API e banco locais do bootstrap --demo. Usa exclusivamente cadastros sintéticos.
import { randomInt, randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as C from "@sl/contracts";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.use({
  reducedMotion: "reduce",
  viewport: { width: 1366, height: 900 },
  timezoneId: "America/Maceio",
  extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.173" },
});

function cpfFicticio() {
  function digit(values: number[]) {
    const n = (values.reduce((sum, d, i) => sum + d * (values.length + 1 - i), 0) * 10) % 11;
    return n === 10 ? 0 : n;
  }
  const values = Array.from({ length: 9 }, () => randomInt(10));
  if (new Set(values).size === 1) values[0] = (values[0]! + 1) % 10;
  values.push(digit(values));
  values.push(digit(values));
  return values.join("");
}

test("Modelo de cinco doses, preço, termo, venda no balcão e ficha do beneficiário", async ({ page, context }) => {
  test.setTimeout(180000);
  page.setDefaultTimeout(15000);
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);
  const state = readAdminState();
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test");
  await page.getByLabel("Senha", { exact: true }).fill(state.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/login\/mfa$/);
  const step = reserveAdminTotpStep();
  while (step > totpStep() + 1) await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
  await page.getByLabel("Código do autenticador").fill(totpAtStep(state.secret, step));
  await expect(page).toHaveURL(/\/dashboard$/);
  const headers: Record<string, string> = { [C.CSRF_HEADER]: C.CSRF_HEADER_VALUE, Origin: WEB_ORIGIN };
  async function api<T>(path: string, body?: object): Promise<T> {
    const result = body
      ? await context.request.post("/api/v1" + path, {
          headers: { ...headers, "Idempotency-Key": randomUUID() },
          data: body,
        })
      : await context.request.get("/api/v1" + path, { headers });
    expect(result.ok(), path + " · HTTP " + result.status()).toBe(true);
    return result.json() as Promise<T>;
  }
  const { activeUnitId: unitId, user } = await api<C.SessionContext>("/me");
  headers["X-Unit-Id"] = unitId;
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("");
  const fullName = "Camila Exemplo " + tag;
  const person = await api<C.Patient>("/patients", {
    fullName,
    birthDate: "1988-07-21",
    sex: "female",
    cpf: cpfFicticio(),
    motherUndeclared: true,
    phones: [{ number: "829" + String(randomInt(10000000, 99999999)) }],
    isPatient: true,
  });
  const evidence = user.name === "Marina Exemplo" ? process.env.CCA_EVIDENCE : undefined;

  const name = "Cuidado anual " + tag;
  const before = await api<C.VaccinePackagePage>("/vaccine-packages?limit=100");
  const names = ["Imunizante Alfa " + tag, "Imunizante Beta " + tag];
  for (const [index, label] of names.entries()) {
    const vac = await api<C.Vaccine>("/vaccines", {
      name: label,
      route: "intramuscular",
      cardGroup: index === 0 ? "influenza" : "hpv",
    });
    await api("/sale-prices", { itemKind: "vaccine", itemId: vac.id, unitId, price: "200.00" });
  }
  await page.goto("/pacotes/novo");
  await page.getByLabel("Nome do pacote", { exact: true }).fill(name);
  const next = () => page.getByRole("button", { name: "Continuar", exact: true }).click();
  await next();
  const search = page.getByLabel("Buscar vacina");
  for (const [index, label] of names.entries()) {
    await search.fill(label);
    await search.press("Enter");
    await page.getByLabel("Número de doses da vacina " + (index + 1)).fill(index === 0 ? "3" : "2");
  }
  await next();
  await page.getByLabel("Valor final (R$)").fill("900,00");
  await next();
  await page.getByLabel(/Conferi o modelo/).check();
  await page.getByRole("button", { name: "Salvar pacote", exact: true }).click();
  await expect(page.getByText("Pacote criado", { exact: true })).toBeVisible();
  const after = await api<C.VaccinePackagePage>("/vaccine-packages?limit=100");
  expect(after.items).toHaveLength(before.items.length + 1);
  const model = after.items.find((p) => p.name === name)!;
  expect(model.current.totalDoses).toBe(5);
  const book = () => api<C.PackageOfferBook>("/vaccine-packages/offers?unitId=" + unitId);
  expect((await book()).termId).toBeNull();
  await page.getByRole("link", { name: "Cadastrar preço", exact: true }).click();
  const pricing = page.getByRole("dialog");
  await expect(pricing.getByLabel("Novo preço", { exact: true })).toHaveValue("900,00");
  await pricing.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await pricing.getByRole("button", { name: "Cadastrar preço" }).click();
  await expect.poll(async () => (await book()).packages.find((p) => p.id === model.id)?.price).toBe("900.00");
  const term = await api<C.PackageTerm>("/package-terms", {
    body: "Conteúdo sintético exclusivo para validar a integração no ambiente local.",
  });
  await api("/package-terms/" + term.id + "/publish", {});
  expect((await book()).termId).toBe(term.id);
  await page.goto("/pacotes");
  await page
    .getByRole("link", { name: "Vender pacote " + name })
    .first()
    .click();
  await page.getByRole("combobox", { name: "Paciente para novos itens" }).fill(fullName);
  // Com a ficha nova (ADR-0065), a opção traz também o nascimento e o CPF mascarado.
  await page.getByRole("option", { name: new RegExp(`^${fullName}`) }).click();
  await page.getByRole("button", { name: "O pagador é o paciente" }).click();
  const saved = page.getByText("Rascunho salvo", { exact: true });
  await expect(saved).toBeVisible({ timeout: 12000 });
  const id = C.UuidSchema.parse(new URL(page.url()).searchParams.get("rascunho"));
  const sale = () => api<C.Sale>("/sales/" + id);

  expect(await sale()).toMatchObject({
    status: "draft",
    payer: { personId: person.id },
    items: [{ itemKind: "package", itemId: model.id, beneficiary: { personId: person.id } }],
    total: "900.00",
  });
  const rights = async () =>
    (await api<C.DoseEntitlementPage>("/dose-entitlements?unitId=" + unitId + "&saleId=" + id)).items;
  expect(await rights()).toHaveLength(0);
  expect((await sale()).items[0]?.packageQuote?.versionId).toBe(model.current.id);
  // O termo mudou entre o salvamento e a reabertura. A troca exige conferência na mesma venda.
  const nextTerm = await api<C.PackageTerm>("/package-terms", {
    body: "Segunda versão de demonstração para testar a revisão do rascunho sintético.",
  });
  await api("/package-terms/" + nextTerm.id + "/publish", {});
  await page.reload();
  await page.getByRole("button", { name: "Revisar proposta", exact: true }).click();
  await expect(page.getByText(/O termo mudou/)).toBeVisible();
  expect((await sale()).items[0]?.packageQuote?.termId).toBe(term.id);
  await page.getByRole("button", { name: "Conferi e quero atualizar o rascunho" }).click();
  await expect.poll(async () => (await sale()).items[0]?.packageQuote?.termId, { timeout: 12000 }).toBe(nextTerm.id);
  expect(await rights()).toHaveLength(0);
  await expect(page.getByRole("button", { name: "Confirmar venda", exact: true })).toBeEnabled({ timeout: 12000 });
  await page.getByRole("button", { name: "Confirmar venda", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Conferi os dados e confirmo esta operação", { exact: true }).check();
  await dialog.getByRole("button", { name: "Confirmar beneficiários e continuar" }).click();

  await expect.poll(async () => (await sale()).status, { timeout: 12000 }).toBe("confirmed");
  const items = await rights();
  expect(items).toHaveLength(5);
  expect(new Set(items.map((i) => i.id)).size).toBe(5);
  expect(await sale()).toMatchObject({ paymentStatus: "unpaid", openBalance: "900.00", entitlements: { pending: 5 } });
  await page.goto("/pacotes/vendidos");
  await page.getByLabel("Buscar por paciente, responsável ou número da venda").fill(fullName);
  await page.getByRole("button", { name: new RegExp("Abrir ficha de " + fullName) }).click();
  await expect(page.getByRole("dialog").getByText(/0 de 5 doses aplicadas/)).toBeVisible();
  await expect(page.getByRole("dialog").getByText(/Carregando dados/)).toHaveCount(0);
  if (evidence) await page.screenshot({ path: join(evidence, "pacote-fluxo-local.png"), animations: "disabled" });
  expect((await rights()).map((i) => i.id).sort()).toEqual(items.map((i) => i.id).sort());
});
