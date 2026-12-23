// ADR-0065 (T-0102): da ficha nova ao termo do pacote com a API e o banco de verdade, sobre a rede do bootstrap --demo.
// Só dados sintéticos. O provedor de assinatura é simulado fora de produção e desligado nela: nenhum convite sai.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import * as C from "@sl/contracts";
import { API_URL, FULLSTACK, PRODUCTION_BUILD, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.skip(process.env.PATIENTS_REDESIGN_UNITS !== "*", "Ative o cadastro novo nas unidades da rede de teste.");
test.use({
  reducedMotion: "reduce",
  viewport: { width: 1440, height: 906 },
  timezoneId: "America/Maceio",
  extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.202" },
});

const digits = (n: number) => Array.from({ length: n }, () => randomInt(10));
function cpfFicticio() {
  const digit = (values: number[]) => {
    const n = (values.reduce((sum, d, i) => sum + d * (values.length + 1 - i), 0) * 10) % 11;
    return n === 10 ? 0 : n;
  };
  const values = digits(9);
  if (new Set(values).size === 1) values[0] = (values[0]! + 1) % 10;
  values.push(digit(values));
  values.push(digit(values));
  return values.join("");
}
const phone = () => "829" + String(randomInt(10000000, 99999999));
/** O que sairia na impressora, sem abrir a janela do sistema. */
async function printed(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).first().click();
  const paper = page.locator(".commerce-receipt");
  await expect(paper).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed?: number }).printed ?? 0))
    .toBeGreaterThan(0);
  const text = (await paper.textContent())!;
  await page.evaluate(() => {
    (window as unknown as { printed?: number }).printed = 0;
    window.dispatchEvent(new Event("afterprint"));
  });
  await expect(paper).toHaveCount(0);
  return text;
}

test("a ficha nova leva ao termo preenchido, a correção volta para ele e o documento enviado não muda", async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);
  await page.addInitScript(() => {
    window.print = () => {
      const w = window as unknown as { printed?: number };
      w.printed = (w.printed ?? 0) + 1;
    };
  });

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
  async function api<T>(path: string, body?: object, method = body ? "POST" : "GET"): Promise<T> {
    const result = await context.request.fetch("/api/v1" + path, {
      method,
      headers: { ...headers, ...(body && { "Idempotency-Key": randomUUID() }) },
      ...(body && { data: body }),
    });
    const code = result.ok() ? "" : ((await result.json()) as { code?: string }).code;
    expect(result.ok(), `${method} ${path} · HTTP ${String(result.status())} ${code ?? ""}`).toBe(true);
    return result.json() as Promise<T>;
  }
  const me = await api<C.SessionContext>("/me");
  const unitId = me.activeUnitId;
  headers["X-Unit-Id"] = unitId;

  // --- Cadastros da clínica: pacote com prazo, preços, o modelo oficial, quem assina pela unidade e o caixa.
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("");
  const vaccine = await api<C.Vaccine>("/vaccines", {
    name: `Imunizante Termo ${tag}`,
    route: "intramuscular",
    cardGroup: "hexa_penta",
  });
  const packName = `Pacote Termo ${tag}`;
  const pack = await api<C.VaccinePackage>("/vaccine-packages", {
    name: packName,
    ageFromMonths: 0,
    ageToMonths: null,
    usageMonths: 12,
    items: [{ vaccineId: vaccine.id, doses: 3, intervalDays: 30 }],
  });
  await api("/sale-prices", { itemKind: "vaccine", itemId: vaccine.id, unitId, price: "100.00" });
  await api("/sale-prices", { itemKind: "package", itemId: pack.id, unitId: null, price: "240.00" });
  const termRow = await api<C.PackageTerm>("/package-terms", { body: C.PACKAGE_TERM_MODEL_BODY });
  await api(`/package-terms/${termRow.id}/publish`, {});
  await api(
    `/units/${unitId}`,
    { postalCode: "57000000", street: "Rua Fictícia", number: "100", district: "Centro" },
    "PATCH",
  );
  const settings = (await api<C.PackageTermSettings>("/package-term-settings")).units.find((u) => u.unitId === unitId)!;
  await api(
    `/package-term-settings/${unitId}`,
    {
      representativeUserId: settings.candidates[0]!.userId,
      representativeRole: "Administração",
      contactPhone: "8233001000",
      contactEmail: null,
      version: settings.version,
    },
    "PUT",
  );
  const register = await api<{ id: string }>("/finance/accounts", {
    kind: "cash_register",
    name: `Caixa Termo ${tag}`,
    unitId,
  });

  // --- A ficha: a criança e a mãe no mesmo salvamento, com clique duplo.
  const child = `Lia Exemplo ${tag}`;
  const mother = `Marta Exemplo ${tag}`;
  const motherCpf = cpfFicticio();
  await page.goto("/pacientes/novo");
  await page.getByLabel(/^Nome civil/).fill(child);
  await page.getByLabel(/^Data de nascimento/).fill(`${String(new Date().getUTCFullYear() - 2)}-03-10`);
  await page.getByLabel(/^Sexo/).selectOption("female");
  await page.getByLabel(/^CPF/).fill(cpfFicticio());
  await page.getByRole("button", { name: "Vincular responsável", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Vincular responsável" });
  await panel.getByLabel("Buscar pessoa cadastrada").fill(mother);
  await panel.getByRole("button", { name: "Buscar", exact: true }).click();
  await panel.getByRole("button", { name: "Cadastrar aqui" }).click();
  // O painel leva o cursor ao nome logo depois de abrir o cadastro: digitar antes disso poria o CPF no nome.
  await expect(panel.getByLabel(/^Nome civil/)).toBeFocused();
  await panel.getByLabel(/^CPF/).fill(motherCpf);
  await panel.getByLabel(/^Data de nascimento/).fill("1990-05-20");
  await panel
    .getByLabel(/^Número do telefone 1|^Telefone/)
    .first()
    .fill(phone());
  await panel.getByRole("button", { name: "Usar este telefone no WhatsApp" }).click();
  await panel.getByLabel(/^Parentesco/).selectOption("mother");
  await panel.getByRole("button", { name: "A mesma pessoa exerce os dois papéis" }).click();
  await panel.getByRole("button", { name: "Vincular e voltar" }).click();
  await page.getByRole("button", { name: "Salvar cadastro", exact: true }).dblclick();
  await expect(page).toHaveURL(/\/pacientes\/[0-9a-f-]{36}$/);
  const childId = page.url().split("/").at(-1)!;
  const saved = await api<C.Patient>(`/patients/${childId}`);
  expect(saved.guardians).toHaveLength(1);
  const motherId = saved.guardians[0]!.guardian.id;
  expect(saved.guardians[0]).toMatchObject({ isLegal: true, isFinancial: true, relationship: "mother" });

  // --- O orçamento: um clique escolhe quem contrata e representa.
  await page.goto("/vendas/nova");
  await page.getByRole("combobox", { name: "Paciente para novos itens" }).fill(child);
  await page.getByRole("option", { name: new RegExp(child) }).click();
  await page.getByRole("combobox", { name: /Buscar vacina/ }).fill(packName);
  await page.getByRole("option", { name: new RegExp(packName) }).click();
  const row = page.getByRole("article", { name: new RegExp(packName) });
  await row.getByRole("button", { name: `${mother} contrata e representa` }).click();
  await row.getByRole("button", { name: "Alterar quem contrata" }).click();
  await row.getByRole("button", { name: `${mother} paga` }).click();
  await expect(page.getByText("Rascunho salvo", { exact: true })).toBeVisible({ timeout: 12_000 });
  const id = C.UuidSchema.parse(new URL(page.url()).searchParams.get("rascunho"));
  const sale = () => api<C.Sale>(`/sales/${id}`);
  const draft = await sale();
  expect(draft.items[0]!.package!.parties).toMatchObject({
    contractor: { personId: motherId },
    legalRepresentative: { personId: motherId },
    debtAssumedBy: null,
  });

  // --- A venda confirmada e paga (as telas de confirmar e receber têm testes próprios).
  await api(`/sales/${id}/confirm`, { version: draft.version });
  await api("/cash/sessions", { unitId, registerId: register.id, countedAmount: "0.00" });
  await api(`/sales/${id}/payments`, { method: "cash", amount: "240.00", tendered: "240.00" });
  const paid = await sale();
  const term = `/vendas/${id}/pacote/${paid.items[0]!.id}`;

  // --- "Ver pacotes e termos" leva da ficha ao termo desta criança.
  await page.goto(`/pacientes/${childId}/pacotes`);
  await page.getByRole("link", { name: new RegExp(`Abrir contratação e termo de ${packName}`) }).click();
  await expect(page).toHaveURL(new RegExp(term + "$"));
  const preview = page.getByRole("region", { name: "Prévia do termo" });
  await expect(preview.getByText(`${mother} (mãe)`, { exact: true })).toBeVisible();
  await expect(preview.getByText("9. Título executivo extrajudicial")).toBeVisible();
  // Tudo veio do cadastro, da venda e da unidade: nada falta e nada foi digitado de novo.
  await expect(page.getByRole("region", { name: "O que falta" })).toHaveCount(0);
  expect(await page.content()).not.toContain(C.formatCpf(motherCpf));

  // --- O nome da mãe corrigido a partir do termo: a volta traz a prévia nova, e a venda é a mesma.
  await page.goto(`/pacientes/${motherId}/editar?abrir=contato&voltar=termo&venda=${id}&item=${paid.items[0]!.id}`);
  const fixed = `Marta Corrigida ${tag}`;
  await page.getByLabel(/^Nome civil/).fill(fixed);
  await page.getByRole("button", { name: "Salvar e voltar ao termo", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(term + "$"));
  await expect(preview.getByText(fixed, { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Mudou no cadastro desde a última conferência")).toBeVisible();
  await page.getByRole("button", { name: "Conferi os dados novos" }).click();
  await expect(page.getByText("Mudou no cadastro desde a última conferência")).toHaveCount(0);
  expect(await sale()).toMatchObject({ number: paid.number, version: paid.version, total: paid.total });

  // --- Em papel, o CPF sai completo. O envio só existe com o provedor simulado, fora de produção.
  if (PRODUCTION_BUILD) {
    const paper = await printed(page, "Imprimir");
    expect(paper).toContain(C.formatCpf(motherCpf));
    return;
  }
  await page.getByRole("button", { name: "Enviar para assinatura" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Confirmar envio" }).dblclick();
  await expect(page.getByText("Envio simulado registrado. Nenhum convite saiu.")).toBeVisible();
  const original = await printed(page, "Imprimir de novo");
  expect(original).toContain(C.formatCpf(motherCpf));
  expect(original).toContain(fixed);

  // --- Muda o cadastro depois do envio: a tela avisa, e o documento guardado reimprime igual.
  const now = await api<C.Patient>(`/patients/${motherId}`);
  await api(`/patients/${motherId}`, { version: now.version, fullName: `Marta Outra ${tag}` }, "PATCH");
  await page.reload();
  await expect(page.getByText("Mudou no cadastro depois do envio")).toBeVisible();
  expect(await printed(page, "Imprimir de novo")).toBe(original);
});
