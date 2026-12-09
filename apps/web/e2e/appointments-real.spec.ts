// M07a (T-0028, ADR-0018): E2E DE PONTA A PONTA da agenda, com a API real e o banco `sl_test` (ver README, "Testes
// E2E"). Projeto `fullstack-appointments`: roda depois do applications-real.spec.ts e continua com a conta do
// administrador do `bootstrap --demo` (support/fullstack-state.ts). Dados fictícios.
//
// 1. Pela API, o administrador abre a grade da unidade o dia inteiro, acha uma vacina com saldo (estoque do
//    supplies-real), cria uma pessoa adulta e vende uma dose para agendar (direito pendente).
// 2. Pelo "Próximo horário disponível" da agenda (M07c), abre "Novo agendamento" no horário sugerido e agenda essa
//    dose: a sugestão do cartão vem da leitura da agenda (`GET /appointments/next-doses`, 0.13.2) e a dose fica
//    reservada no estoque (faltam menos de 7 dias). A lista do dia mostra a pessoa.
// 3. Com a unidade aberta hoje: no painel da agenda, registra a chegada, inicia o atendimento e o link "Aplicar" abre a
//    aplicação daquela dose (`/aplicacoes?entitlementId=…`), com o lote reservado primeiro; e um encaixe por demanda
//    espontânea entra na fila e sai sem atendimento.
// 4. Com a unidade fechada hoje (domingo ou feriado da cidade, ADR-0044): a agenda mostra o motivo, o encaixe fica
//    desligado e o próximo horário cai no próximo dia aberto.
// 5. (0.52.0) Uma vacina sem preço na unidade aparece na busca de "Qual vacina?" e se agenda.
// 6. (T-0080) A pessoa sem cadastro é cadastrada na própria tela de "Novo agendamento" e já fica escolhida; um CPF
//    que já existe oferece agendar para a pessoa existente, sem sair da tela.
// 7. Nenhum nome nem CPF das pessoas em URL.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  HOLIDAY_SCOPE_LABELS,
  SUNDAY,
  formatCpf,
  holidayOn,
  localDateTimeOf,
  weekdayOf,
  type SessionContext,
} from "@sl/contracts";
import { WEB_ORIGIN } from "./support/env";
import { type FullstackAdminState, readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL ?? "admin@rede-demo.test";
// IP de documentação (RFC 5737), diferente dos outros specs de ponta a ponta.
const ADMIN_IP = "192.0.2.72";

test.describe.configure({ mode: "serial" });

const tag = randomUUID()
  .replace(/[^a-f]/g, "")
  .slice(0, 4)
  .padEnd(4, "x")
  .toUpperCase();
const PERSON = `Pessoa Agendada ${tag}`;

/** CPF fictício com os dígitos verificadores certos. */
function fictitiousCpf(): string {
  for (;;) {
    const base = Array.from({ length: 9 }, () => randomInt(10));
    const dv = (ds: number[]) => {
      const r = (ds.reduce((acc, d, i) => acc + d * (ds.length + 1 - i), 0) * 10) % 11;
      return r === 10 ? 0 : r;
    };
    const d1 = dv(base);
    const cpf = `${base.join("")}${d1}${dv([...base, d1])}`;
    if (!/^(\d)\1+$/.test(cpf)) return cpf;
  }
}
const CPF = fictitiousCpf();
/** (M07c) A pessoa do encaixe por demanda espontânea. */
const WALK_IN = `Pessoa Encaixe ${tag}`;
const WALK_IN_CPF = fictitiousCpf();
/** (0.52.0) A pessoa que agenda uma vacina sem preço na unidade. */
const NO_PRICE_PERSON = `Pessoa Sem Preço ${tag}`;
const NO_PRICE_CPF = fictitiousCpf();
/** (T-0080) A pessoa cadastrada na própria tela do agendamento. */
const NEW_PERSON = `Pessoa Cadastrada na Agenda ${tag}`;
const NEW_PERSON_CPF = fictitiousCpf();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let account: FullstackAdminState;
let ctx: BrowserContext;
let page: Page;
let unitId = "";
let unitTimezone = "America/Maceio";
let unitPlace = { uf: "AL", city: "Maceió" };
/** O dia do horário agendado pela tela (hoje, com a unidade aberta; senão, o próximo dia aberto). */
let bookedDay = "";
let vaccineName = "";
let vaccineId = "";
const urls: string[] = [];

/** Minutos desde a meia-noite, agora, no fuso da unidade. */
function minutesNow(timezone: string): number {
  const [h, m] = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(new Date())
    .split(":")
    .map(Number);
  return h! * 60 + m!;
}

// A grade vai até 23h55 (o último horário começa às 23h50), e a chegada só vale no dia do horário. A partir das 23h30
// da unidade, o agendamento e a chegada poderiam cair em dias diferentes (ou não sobrar horário de hoje): o resto do
// arquivo é pulado, com o motivo, em vez de falhar pela hora em que a CI roda (run 46338287058, às 23h31).
let lateNight = false;
function skipLateNight(): void {
  if (!lateNight && minutesNow(unitTimezone) >= 23 * 60 + 30) lateNight = true;
  test.skip(lateNight, "Depois das 23h30 da unidade não sobra horário de hoje para agendar e registrar a chegada.");
}

const todayOf = () => localDateTimeOf(new Date(), unitTimezone).date;
/** ADR-0044: domingo e feriado (nacional, estadual ou municipal da cidade da unidade) fecham a agenda. */
function closedToday(): string | null {
  const today = todayOf();
  if (weekdayOf(today) === SUNDAY) return "Domingo: unidade fechada";
  const holiday = holidayOn(today, unitPlace);
  return holiday ? `Feriado: ${holiday.name} (${HOLIDAY_SCOPE_LABELS[holiday.scope]})` : null;
}
function skipClosedToday(): void {
  const closed = closedToday();
  test.skip(closed !== null, `Hoje a unidade está fechada (${closed}): sem chegada nem encaixe hoje (ADR-0044).`);
}
/** Abre o painel de ações do horário da pessoa, na lista do dia (M07c: o detalhe sai do painel). */
async function openPanel(day: string, name = PERSON) {
  await page.goto(`/agendamentos?visao=lista&data=${day}`);
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
  await page.getByRole("button", { name: new RegExp(`^Abrir ações · ${escape(name)} · `) }).click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByRole("heading", { name })).toBeVisible();
  return panel;
}

test.beforeAll(async ({ browser }) => {
  account = readAdminState();
  ctx = await browser.newContext({
    baseURL: WEB_ORIGIN,
    locale: "pt-BR",
    timezoneId: "America/Recife",
    extraHTTPHeaders: { "X-Forwarded-For": ADMIN_IP },
  });
  ctx.on("request", (request) => urls.push(decodeURIComponent(request.url())));
  page = await ctx.newPage();
});
test.afterAll(async () => {
  await ctx?.close();
});

/** Próximo código TOTP aceitável (a API recusa repetir um passo); o passo usado fica gravado. */
async function adminTotp(): Promise<string> {
  let current = totpStep();
  const step = reserveAdminTotpStep();
  while (step > current + 1) {
    await new Promise((resolve) => setTimeout(resolve, secondsLeftInStep() * 1000 + 200));
    current = totpStep();
  }
  account.lastTotpStep = step;
  return totpAtStep(account.secret, step);
}

/** Chamada direta à API pela origem do web (cookies da sessão + cabeçalho anti-CSRF). */
function api() {
  const headers = (extra: Record<string, string> = {}) => ({
    [CSRF_HEADER]: CSRF_HEADER_VALUE,
    Origin: WEB_ORIGIN,
    ...(unitId ? { "X-Unit-Id": unitId } : {}),
    ...extra,
  });
  const send = async <T>(method: "post" | "put" | "patch", path: string, body: object, status: number): Promise<T> => {
    const res = await ctx.request[method](`/api/v1${path}`, {
      headers: headers({ "Idempotency-Key": randomUUID() }),
      data: body,
    });
    expect(res.status(), `${method.toUpperCase()} ${path}: ${await res.text()}`).toBe(status);
    return (await res.json()) as T;
  };
  return {
    get: async <T>(path: string): Promise<T> => {
      const res = await ctx.request.get(`/api/v1${path}`, { headers: headers() });
      expect(res.status(), `GET ${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    },
    create: <T>(path: string, body: object) => send<T>("post", path, body, 201),
    act: <T>(path: string, body: object = {}) => send<T>("post", path, body, 200),
    put: <T>(path: string, body: object) => send<T>("put", path, body, 200),
    patch: <T>(path: string, body: object) => send<T>("patch", path, body, 200),
  };
}

test("o administrador abre a grade e vende uma dose para agendar", async () => {
  test.setTimeout(120_000);
  await page.goto("/login");
  await page.getByLabel("E-mail", { exact: true }).fill(ADMIN_EMAIL);
  await page.getByLabel("Senha", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page).toHaveURL(/\/login\/mfa$/);
  await page.getByLabel("Código do autenticador").fill(await adminTotp());
  await expect(page).toHaveURL(/\/dashboard$/);

  const me = await api().get<SessionContext>("/me");
  unitId = me.activeUnitId!;
  unitTimezone = me.units.find((u) => u.id === unitId)?.timezone ?? unitTimezone;
  const unit = me.units.find((u) => u.id === unitId)!;
  unitPlace = { uf: unit.uf, city: unit.city };
  const a = api();
  // A grade da unidade: todos os dias, das 0h às 23h55, em horários de 5 minutos, para o teste não depender da hora
  // em que roda (o último horário começa às 23h50; depois das 23h30 os testes seguintes se pulam).
  const schedule = await a.get<{ version: number }>(`/appointment-schedules/${unitId}`);
  await a.put(`/appointment-schedules/${unitId}`, {
    version: schedule.version,
    slotMinutes: 5,
    capacityPerSlot: 2,
    minNoticeMinutes: 0,
    maxAdvanceDays: 60,
    hours: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: "00:00", end: "23:55" })),
  });

  const summary = await a.get<{ items: { vaccineId: string; vaccineName: string; available: number }[] }>(
    `/stock/summary?unitId=${unitId}`,
  );
  const vaccine = summary.items.find((v) => v.available > 0);
  expect(vaccine, "uma vacina com saldo na unidade (estoque do supplies-real)").toBeDefined();
  vaccineName = vaccine!.vaccineName;
  vaccineId = vaccine!.vaccineId;
  // A vacina entra na linha da gripe do cartão: a pessoa adulta sem dose dela "já pode tomar" (0.13.2).
  const catalogVaccine = await a.get<{ version: number; cardGroup: string | null }>(`/vaccines/${vaccine!.vaccineId}`);
  if (catalogVaccine.cardGroup !== "influenza") {
    await a.patch(`/vaccines/${vaccine!.vaccineId}`, { version: catalogVaccine.version, cardGroup: "influenza" });
  }
  const current = await a.get<{ items: { itemId: string }[] } | { itemId: string }[]>(
    `/sale-prices/current?unitId=${unitId}`,
  );
  const prices = Array.isArray(current) ? current : current.items;
  if (!prices.some((p) => p.itemId === vaccine!.vaccineId)) {
    await a.create("/sale-prices", { itemKind: "vaccine", itemId: vaccine!.vaccineId, unitId, price: "120.00" });
  }
  const born = new Date();
  born.setFullYear(born.getFullYear() - 40);
  const patientId = (
    await a.create<{ id: string }>("/patients", {
      fullName: PERSON,
      birthDate: born.toISOString().slice(0, 10),
      sex: "male",
      cpf: CPF,
      phones: [{ number: "82 98877-3344", whatsapp: true }],
    })
  ).id;
  const sale = await a.create<{ id: string; version: number }>("/sales", {
    unitId,
    payerPersonId: patientId,
    items: [
      {
        itemKind: "vaccine",
        itemId: vaccine!.vaccineId,
        beneficiaryPersonId: patientId,
        quantity: 1,
        intent: "scheduled",
      },
    ],
  });
  await a.act(`/sales/${sale.id}/confirm`, { version: sale.version });
});

test("M07c: com a unidade fechada hoje, a agenda mostra o motivo e o próximo horário cai no próximo dia aberto", async () => {
  test.setTimeout(120_000);
  const closed = closedToday();
  test.skip(closed === null, "Hoje a unidade está aberta: o fechamento é coberto pelos testes da API e da tela.");
  await page.goto("/agendamentos?visao=lista");
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
  await expect(page.getByText(`Encaixe: ${closed}`)).toBeVisible();
  await expect(page.getByRole("button", { name: "+ Encaixe" })).toBeDisabled();
  await page.getByRole("button", { name: "Próximo horário disponível" }).click();
  const dialog = page.getByRole("dialog", { name: "Próximo horário disponível" });
  await expect(dialog.getByRole("heading", { name: "Primeiro horário livre" })).toBeVisible();
  const [y, m, d] = todayOf().split("-");
  await expect(dialog.getByRole("listitem").first()).not.toContainText(`${d}/${m}/${y}`);
  await page.keyboard.press("Escape");
});

test("agenda a dose vendida no próximo horário disponível e a dose fica reservada", async () => {
  test.setTimeout(120_000);
  skipLateNight();
  await page.goto("/agendamentos");
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
  await page.getByRole("button", { name: "Próximo horário disponível" }).click();
  const suggestion = page.getByRole("dialog", { name: "Próximo horário disponível" });
  await suggestion
    .getByRole("link", { name: /^Agendar neste horário/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/agendamentos\/novo\?startsAt=/);
  const startsAt = new URL(page.url()).searchParams.get("startsAt")!;
  bookedDay = localDateTimeOf(new Date(startsAt), unitTimezone).date;
  await expect(page.getByRole("heading", { level: 1, name: "Novo agendamento" })).toBeVisible();
  await page.getByLabel("Buscar pessoa por nome").fill(PERSON);
  await page.getByRole("button", { name: new RegExp(`^${PERSON}`) }).click();
  await page.getByRole("button", { name: new RegExp(`^Adicionar ${escape(vaccineName)} · Dose 1`) }).click();
  // A sugestão vem da leitura própria da agenda (GET /appointments/next-doses), sem o cartão de vacinas.
  await expect(page.getByText("Pelo cartão: já pode tomar").first()).toBeVisible();
  const slots = page.getByRole("group", { name: "Horários disponíveis" });
  await slots.locator("button:not([disabled])").first().click();
  await page.getByRole("button", { name: "Confirmar agendamento" }).click();
  await expect(page.getByRole("heading", { name: "Agendamento criado" })).toBeVisible();
  await expect(page.getByText(/Dose reservada no lote/).first()).toBeVisible();

  const panel = await openPanel(bookedDay);
  await expect(panel.getByRole("link", { name: "Ver agendamento" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("registra a chegada, inicia o atendimento e o link Aplicar abre a aplicação no lote reservado", async () => {
  test.setTimeout(120_000);
  skipLateNight();
  skipClosedToday();
  test.skip(bookedDay !== todayOf(), "O horário agendado não caiu hoje: a chegada só vale no dia do horário.");
  const panel = await openPanel(bookedDay);
  await panel.getByRole("button", { name: "Registrar chegada" }).click();
  // Na agenda, quem chegou aparece como "Aguardando atendimento" (o nome da situação na fila).
  await expect(panel.getByText("Aguardando atendimento", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: new RegExp(`^Iniciar atendimento · ${escape(PERSON)} · `) }).click();
  // Exato: "Saiu sem atendimento" também contém "em atendimento".
  await expect(panel.getByText("Em atendimento", { exact: true })).toBeVisible();
  // T-0074-r2: em atendimento, o "Aplicar" continua no painel (a API conclui o horário quando a última dose sai).
  const apply = panel.getByRole("link", { name: `Aplicar · ${vaccineName}` });
  await expect(apply).toBeVisible();
  await apply.click();
  await expect(page).toHaveURL(/\/aplicacoes\?entitlementId=[0-9a-f-]{36}$/);
  // O fluxo de aplicação abre direto naquela dose (ADR-0018: o lote da reserva vem primeiro no passo "Lote").
  const flow = page.getByRole("dialog", { name: "Registrar aplicação" });
  await expect(flow.getByText(PERSON, { exact: true })).toBeVisible();
  await expect(flow.getByText(new RegExp(`^${escape(vaccineName)} · Venda nº \\d+$`))).toBeVisible();
  const entitlementId = new URL(page.url()).searchParams.get("entitlementId")!;
  const options = await api().get<{ lots: { reserved: boolean }[] }>(
    `/applications/options?unitId=${unitId}&entitlementId=${entitlementId}`,
  );
  expect(options.lots[0]?.reserved).toBe(true);
});

test("M07c: o encaixe por demanda espontânea entra na fila e sai sem atendimento", async () => {
  test.setTimeout(120_000);
  skipLateNight();
  skipClosedToday();
  const born = new Date();
  born.setFullYear(born.getFullYear() - 35);
  await api().create("/patients", {
    fullName: WALK_IN,
    birthDate: born.toISOString().slice(0, 10),
    sex: "female",
    cpf: WALK_IN_CPF,
    phones: [{ number: "82 98877-3355", whatsapp: true }],
  });
  await page.goto("/agendamentos?visao=lista");
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
  await page.getByRole("button", { name: "+ Encaixe" }).click();
  const dialog = page.getByRole("dialog", { name: "Encaixe na unidade ativa" });
  await dialog.getByLabel("Buscar pessoa por nome").fill(WALK_IN);
  await dialog.getByRole("button", { name: new RegExp(`^${WALK_IN}`) }).click();
  await dialog.getByRole("button", { name: new RegExp(`^Adicionar ${escape(vaccineName)} · .+ · A vender$`) }).click();
  await dialog.getByRole("radio", { name: "Demanda espontânea (direto na fila)" }).click();
  const fitIn = page.waitForResponse((r) => r.url().endsWith("/api/v1/appointments/fit-in"));
  await dialog.getByRole("button", { name: "Entrar na fila" }).click();
  expect((await fitIn).status()).toBe(201);
  await expect(page.getByText(`${WALK_IN} entrou na fila`)).toBeVisible();

  await page.getByRole("tab", { name: "Fila", exact: true }).click();
  await expect(page.getByText(/Carregando/)).toHaveCount(0);
  const queue = page.getByRole("region", { name: "Fila de hoje" });
  await expect(queue.getByRole("button", { name: new RegExp(`^${WALK_IN} · `) })).toBeVisible();
  await queue.getByRole("button", { name: new RegExp(`^Saiu sem atendimento · ${WALK_IN} · `) }).click();
  const leave = page.getByRole("dialog", { name: "Registrar saída sem atendimento" });
  await leave.getByRole("button", { name: "Confirmar saída" }).click();
  await expect(leave).toHaveCount(0);
  await expect(queue.getByText("Saiu antes do atendimento").first()).toBeVisible();
});

// A5 (0.46.0, ADR-0041): as três leituras novas com a API real. A falta em si (que entra nas pendências no dia
// seguinte) é coberta pelos testes da API, com o relógio controlado, e pelos da tela, com o mock.
test("A5: o painel mostra a ocupação da grade, a tela de agendar lê as faltas e as pendências abrem", async () => {
  test.setTimeout(120_000);
  // O painel: o terceiro cartão, com a grade aberta o dia inteiro pelo primeiro teste.
  const occupancy = page.waitForResponse((r) => r.url().includes("/api/v1/appointments/occupancy?"));
  await page.goto("/dashboard");
  expect((await occupancy).status()).toBe(200);
  const card = page.locator('[data-slot="card"]', {
    has: page.getByRole("heading", { name: "Ocupação da grade · próximos 7 dias" }),
  });
  await expect(card.getByRole("status")).toContainText(/\d+(,\d)?%/);
  await expect(card.getByText(/^\d+ de [\d.]+ vagas$/)).toBeVisible();
  await expect(card.getByText(/^Confirmados: (\d+(,\d)?%|—)$/)).toBeVisible();

  // A tela de agendar: a leitura das faltas responde (auditada) e, sem falta, nenhuma nota aparece.
  const attendance = page.waitForResponse((r) => r.url().includes("/api/v1/appointments/attendance?"));
  await page.goto("/agendamentos/novo");
  await page.getByLabel("Buscar pessoa por nome").fill(PERSON);
  await page.getByRole("button", { name: new RegExp(`^${PERSON}`) }).click();
  const read = await attendance;
  expect(read.status()).toBe(200);
  expect(await read.json()).toMatchObject({ noShows: 0 });
  await expect(page.getByRole("heading", { name: "2. Qual vacina?" })).toBeVisible();
  await expect(page.getByRole("note").filter({ hasText: /Faltou/ })).toHaveCount(0);

  // As pendências da recepção abrem com a lista nova (faltas dos últimos 7 dias + horários de hoje a 7 dias).
  const followUp = page.waitForResponse((r) => r.url().includes("/api/v1/appointments/follow-up?"));
  await page.goto("/agendamentos/pendencias");
  expect((await followUp).status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Pendências da recepção" })).toBeVisible();
  // O filtro traz o motivo novo, com a contagem (a lista veio sem erro).
  const filter = page.getByLabel("Motivo da pendência");
  await expect(filter).toBeVisible();
  await expect(filter.locator("option", { hasText: /^Faltou: remarcar \(\d+\)$/ })).toHaveCount(1);
});

// A2 (0.47.0, ADR-0042): no detalhe do horário que chegou (aberto), a proposta das doses seguintes do esquema e a
// marcação em lote, com a API real. A vacina do teste passa, só aqui, à linha do HPV (três doses a partir dos 20 anos:
// 0, 1 e 6 meses) e volta à da gripe no fim. A pessoa tem 40 anos: a 2ª dose cai um mês depois, dentro do limite da
// agenda (60 dias), e a 3ª fica fora dele.
test("A2: no detalhe, propõe a próxima dose do esquema e agenda de uma vez", async () => {
  test.setTimeout(120_000);
  skipLateNight();
  const a = api();
  const before = await a.get<{ version: number }>(`/vaccines/${vaccineId}`);
  await a.patch(`/vaccines/${vaccineId}`, { version: before.version, cardGroup: "hpv" });
  try {
    const panel = await openPanel(bookedDay);
    await panel.getByRole("link", { name: "Ver agendamento" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Detalhe do agendamento" })).toBeVisible();
    // A proposta só é lida (e auditada) depois do clique.
    const read = page.waitForResponse(
      (r) => /\/api\/v1\/appointments\/[0-9a-f-]{36}\/series$/.test(r.url()) && r.request().method() === "GET",
    );
    await page.getByRole("button", { name: "Ver as próximas doses do esquema" }).click();
    expect((await read).status()).toBe(200);
    const section = page.getByRole("region", { name: "Próximas doses do esquema" });
    const second = section.getByRole("checkbox", { name: `${vaccineName} · 2ª dose · ` });
    await expect(second).toBeChecked();
    await expect(section.getByText("A vender na chegada").first()).toBeVisible();
    await expect(section.getByRole("heading", { name: `${vaccineName} · 3ª dose` })).toBeVisible();
    await expect(section.getByText(/^Fora do prazo da agenda \(até \d{2}\/\d{2}\/\d{4}\)/)).toBeVisible();

    const created = page.waitForResponse(
      (r) => /\/api\/v1\/appointments\/[0-9a-f-]{36}\/series$/.test(r.url()) && r.request().method() === "POST",
    );
    await section.getByRole("button", { name: "Agendar 1 dose" }).click();
    expect((await created).status()).toBe(201);
    await expect(section.getByRole("heading", { name: "1 agendamento criado" })).toBeVisible();
    await expect(
      section.getByRole("link", { name: /^Ver agendamento de \d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}$/ }),
    ).toBeVisible();
    // A proposta recarregada: a 2ª já tem horário e não volta; só a 3ª (fora do prazo) fica, sem caixa.
    await expect(section.getByRole("heading", { name: `${vaccineName} · 3ª dose` })).toBeVisible();
    await expect(section.getByRole("heading", { name: `${vaccineName} · 2ª dose` })).toHaveCount(0);
    await expect(section.getByRole("checkbox")).toHaveCount(0);
  } finally {
    const now = await a.get<{ version: number }>(`/vaccines/${vaccineId}`);
    await a.patch(`/vaccines/${vaccineId}`, { version: now.version, cardGroup: "influenza" });
  }
});

// 0.52.0: o proprietário pediu a escolha da vacina ao agendar. A lista é o catálogo inteiro
// (`GET /appointments/vaccine-options`), e uma vacina sem preço na unidade também se agenda; o preço só é preciso na
// venda, na chegada. No fim, o horário é cancelado e a vacina, desativada, para não pesar nos testes seguintes.
test("0.52.0: uma vacina sem preço na unidade aparece na busca e se agenda", async () => {
  test.setTimeout(120_000);
  skipLateNight();
  const a = api();
  const name = `Vacina Sem Preço ${tag}`;
  const vaccine = await a.create<{ id: string; version: number }>("/vaccines", { name, route: "intramuscular" });
  const born = new Date();
  born.setFullYear(born.getFullYear() - 30);
  await a.create("/patients", {
    fullName: NO_PRICE_PERSON,
    birthDate: born.toISOString().slice(0, 10),
    sex: "female",
    cpf: NO_PRICE_CPF,
    phones: [{ number: "82 98877-3366", whatsapp: true }],
  });
  let appointment: { id: string; version: number } | null = null;
  try {
    await page.goto("/agendamentos");
    await expect(page.getByText(/Carregando/)).toHaveCount(0);
    await page.getByRole("button", { name: "Próximo horário disponível" }).click();
    await page
      .getByRole("dialog", { name: "Próximo horário disponível" })
      .getByRole("link", { name: /^Agendar neste horário/ })
      .first()
      .click();
    await expect(page.getByRole("heading", { level: 1, name: "Novo agendamento" })).toBeVisible();
    await page.getByLabel("Buscar pessoa por nome").fill(NO_PRICE_PERSON);
    await page.getByRole("button", { name: new RegExp(`^${escape(NO_PRICE_PERSON)}`) }).click();
    await expect(page.getByRole("heading", { name: "2. Qual vacina?" })).toBeVisible();
    // A busca ignora maiúsculas e acentos.
    await page.getByLabel("Buscar vacina").fill(`sem preco ${tag.toLowerCase()}`);
    await page.getByRole("button", { name: `Adicionar ${name} · sem preço na unidade · A vender` }).click();
    await expect(page.getByText(`${name} · A vender · sem preço na unidade`)).toBeVisible();
    await expect(page.getByText(/^Sem preço nesta unidade: cadastre o preço antes da chegada/)).toBeVisible();
    // No celular (375 px), a lista e o aviso cabem sem rolagem lateral da página.
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 375, height: 812 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize(desktop);
    await page.getByRole("group", { name: "Horários disponíveis" }).locator("button:not([disabled])").first().click();
    const created = page.waitForResponse(
      (r) => r.url().endsWith("/api/v1/appointments") && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Confirmar agendamento" }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    appointment = (await response.json()) as { id: string; version: number };
    expect(JSON.parse(response.request().postData() ?? "{}").items).toEqual([{ vaccineId: vaccine.id }]);
    await expect(page.getByRole("heading", { name: "Agendamento criado" })).toBeVisible();
  } finally {
    if (appointment) {
      await a.act(`/appointments/${appointment.id}/cancel`, { version: appointment.version, reason: "other" });
    }
    const now = await a.get<{ version: number }>(`/vaccines/${vaccine.id}`);
    await a.act(`/vaccines/${vaccine.id}/deactivate`, { version: now.version });
  }
});

// T-0080: o proprietário pediu para cadastrar a pessoa sem sair do agendamento. A busca não acha, "Cadastrar nova
// pessoa" abre o mesmo formulário de "Pacientes" na própria tela, e a pessoa salva já fica escolhida. Um CPF que já
// existe oferece "Agendar para esta pessoa", também sem sair da tela.
test("T-0080: cadastra a pessoa sem sair do agendamento e agenda em seguida", async () => {
  test.setTimeout(120_000);
  skipLateNight();
  const a = api();
  let appointment: { id: string; version: number } | null = null;
  try {
    await page.goto("/agendamentos");
    await expect(page.getByText(/Carregando/)).toHaveCount(0);
    await page.getByRole("button", { name: "Próximo horário disponível" }).click();
    await page
      .getByRole("dialog", { name: "Próximo horário disponível" })
      .getByRole("link", { name: /^Agendar neste horário/ })
      .first()
      .click();
    await expect(page.getByRole("heading", { level: 1, name: "Novo agendamento" })).toBeVisible();
    const startPath = new URL(page.url()).pathname;
    await page.getByLabel("Buscar pessoa por nome").fill(NEW_PERSON);
    await expect(page.getByText(`Nenhuma pessoa ativa encontrada para "${NEW_PERSON}".`)).toBeVisible();

    // Um CPF já cadastrado: o diálogo oferece agendar para quem já existe, sem sair da tela.
    await page.getByRole("button", { name: "Cadastrar nova pessoa" }).click();
    await expect(page.getByRole("heading", { level: 3, name: "Cadastro novo" })).toBeFocused();
    await expect(page.getByLabel(/^Nome civil/)).toHaveValue(NEW_PERSON);
    await expect(page.getByLabel("Papel da pessoa")).toHaveCount(0);
    await page.getByLabel(/^Data de nascimento/).fill("1990-04-12");
    await page.getByLabel(/^Sexo/).selectOption("female");
    await page.getByLabel(/^CPF/).fill(NO_PRICE_CPF);
    await page.getByLabel("Telefone", { exact: true }).fill("82987654321");
    await page.getByRole("button", { name: "Cadastrar pessoa" }).click();
    const exact = page.getByRole("dialog", { name: "Identificador já cadastrado" });
    await expect(exact).toBeVisible();
    await exact.getByRole("button", { name: "Agendar para esta pessoa" }).click();
    await expect(page.getByText(NO_PRICE_PERSON, { exact: true })).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === startPath);

    // A pessoa nova: cadastrada na própria tela, já fica escolhida para o agendamento.
    await page.getByRole("button", { name: "Trocar pessoa" }).click();
    await page.getByLabel("Buscar pessoa por nome").fill(NEW_PERSON);
    await expect(page.getByText(`Nenhuma pessoa ativa encontrada para "${NEW_PERSON}".`)).toBeVisible();
    await page.getByRole("button", { name: "Cadastrar nova pessoa" }).click();
    await expect(page.getByLabel(/^Nome civil/)).toHaveValue(NEW_PERSON);
    await page.getByLabel(/^Data de nascimento/).fill("1990-04-12");
    await page.getByLabel(/^Sexo/).selectOption("female");
    await page.getByLabel(/^CPF/).fill(NEW_PERSON_CPF);
    await page.getByLabel("Telefone", { exact: true }).fill("82987654321");
    // No celular (375 px), o formulário cabe sem rolagem lateral da página.
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 375, height: 812 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.setViewportSize(desktop);
    const registered = page.waitForResponse(
      (r) => r.url().endsWith("/api/v1/patients") && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Cadastrar pessoa" }).click();
    const response = await registered;
    expect(response.status()).toBe(201);
    const person = (await response.json()) as { id: string; isPatient: boolean };
    expect(person.isPatient).toBe(true);
    await expect(page.getByText(`Cadastro criado. Pessoa escolhida para o agendamento: ${NEW_PERSON}.`)).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === startPath);
    await expect(page.getByRole("heading", { name: "2. Qual vacina?" })).toBeVisible();

    await page.getByLabel("Buscar vacina").fill(vaccineName);
    await page
      .getByRole("button", { name: new RegExp(`^Adicionar ${escape(vaccineName)} · .+ · A vender$`) })
      .first()
      .click();
    await page.getByRole("group", { name: "Horários disponíveis" }).locator("button:not([disabled])").first().click();
    const created = page.waitForResponse(
      (r) => r.url().endsWith("/api/v1/appointments") && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Confirmar agendamento" }).click();
    const booked = await created;
    expect(booked.status()).toBe(201);
    appointment = (await booked.json()) as { id: string; version: number };
    expect(JSON.parse(booked.request().postData() ?? "{}").patientId).toBe(person.id);
    await expect(page.getByRole("heading", { name: "Agendamento criado" })).toBeVisible();
  } finally {
    if (appointment) {
      await a.act(`/appointments/${appointment.id}/cancel`, { version: appointment.version, reason: "other" });
    }
  }
});

test("nenhum nome nem CPF das pessoas em URL", () => {
  const leaks = urls.filter(
    (u) =>
      [PERSON, WALK_IN, NO_PRICE_PERSON, NEW_PERSON].some((n) => u.includes(n) || u.includes(n.replaceAll(" ", "+"))) ||
      [CPF, WALK_IN_CPF, NO_PRICE_CPF, NEW_PERSON_CPF].some((c) => u.includes(c) || u.includes(formatCpf(c))),
  );
  expect(leaks).toEqual([]);
});
