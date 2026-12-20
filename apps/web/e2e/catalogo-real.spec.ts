// O catálogo novo (ADR-0060) com a API e o banco de verdade, sobre a rede do bootstrap --demo. Só dados sintéticos.
import { randomInt, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import * as C from "@sl/contracts";
import { API_URL, FULLSTACK, WEB_ORIGIN } from "./support/env";
import { readAdminState, reserveAdminTotpStep } from "./support/fullstack-state";
import { secondsLeftInStep, totpAtStep, totpStep } from "./support/totp";

test.use({
  reducedMotion: "reduce",
  viewport: { width: 1366, height: 900 },
  timezoneId: "America/Maceio",
  extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.197" },
});

test("cadastro, foto, bula, ficha clínica, busca, indicadores e volta ao catálogo anterior", async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
  expect(FULLSTACK).toBe(true);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(API_URL).hostname);
  const blocked: string[] = [];
  page.on("console", (message) => {
    if (/Content Security Policy/i.test(message.text())) blocked.push(message.text());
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
  async function api<T>(method: "GET" | "POST" | "PUT" | "PATCH", path: string, data?: object): Promise<T> {
    const result = await context.request.fetch("/api/v1" + path, {
      method,
      headers: method === "POST" ? { ...headers, "Idempotency-Key": randomUUID() } : headers,
      data,
    });
    expect(result.ok(), `${method} ${path} · HTTP ${result.status()}`).toBe(true);
    return result.json() as Promise<T>;
  }
  const { activeUnitId: unitId, user } = await api<C.SessionContext>("GET", "/me");
  headers["X-Unit-Id"] = unitId;
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join("");
  const name = `Imunizante catálogo ${tag}`;
  const alias = `Apelido ${tag}`;

  // Cadastro da vacina e da primeira apresentação, só pela tela.
  await page.goto("/catalogo");
  await expect(page.locator("[data-catalog-workspace]")).toBeVisible();
  await page.getByRole("button", { name: "Nova vacina" }).first().click();
  let form = page.getByRole("dialog", { name: "Nova vacina" });
  await form.getByLabel("Nome da vacina *").fill(name);
  await form.getByRole("button", { name: "Cadastrar vacina" }).click();
  const sheet = page.getByRole("dialog", { name, exact: true });
  await expect(sheet.getByText("Nenhuma apresentação cadastrada").first()).toBeVisible();
  await sheet.getByRole("button", { name: "Nova apresentação" }).click();
  form = page.getByRole("dialog", { name: "Nova apresentação" });
  await form.getByLabel("Nome comercial *").fill(`Marca ${tag}`);
  await form.getByLabel("Fabricante *", { exact: true }).fill(`Laboratório ${tag}`);
  await form.getByLabel("Registro ANVISA *").fill(String(randomInt(10 ** 12, 10 ** 13 - 1)));
  await form.getByRole("button", { name: "Cadastrar apresentação" }).click();
  await expect(sheet.getByRole("heading", { name: `Marca ${tag}` })).toBeVisible();
  const vaccineId = C.UuidSchema.parse(new URL(page.url()).searchParams.get("ficha"));

  // A foto vai como bytes pelo mesmo endereço da API, e a página a mostra sob a CSP de produção.
  await sheet.getByRole("button", { name: "Incluir foto" }).click();
  form = page.getByRole("dialog", { name: "Foto da apresentação" });
  await form.getByLabel("Arquivo da foto").setInputFiles({
    name: "sintetica.png",
    mimeType: "image/png",
    buffer: await page.screenshot({ clip: { x: 0, y: 0, width: 128, height: 128 } }),
  });
  await form.getByLabel("Autorização de uso *").selectOption({ index: 1 });
  await form.getByRole("button", { name: "Salvar a foto" }).click();
  await expect(page.getByText("Foto atualizada.")).toBeVisible();
  await expect
    .poll(() =>
      sheet
        .locator("img")
        .first()
        .evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBe(128);

  await sheet.getByRole("button", { name: "Editar nomes" }).click();
  form = page.getByRole("dialog", { name: "Nomes alternativos" });
  await form.getByRole("button", { name: "Incluir nome" }).click();
  await form.getByLabel("Nome 1", { exact: true }).fill(alias);
  await form.getByRole("button", { name: "Salvar" }).click();
  await expect(sheet.getByText(alias)).toBeVisible();

  // Bula e ficha clínica: sem registro profissional ninguém publica; com ele, a ficha chega ao Atendimento.
  const content = `Texto sintético de teste ${tag}`;
  await sheet.getByRole("tab", { name: "Clínica" }).click();
  await sheet.getByRole("button", { name: "Vincular a bula" }).click();
  form = page.getByRole("dialog", { name: "Bula da apresentação" });
  await form.getByLabel("Link da bula *").fill("https://exemplo.test/bula");
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Salvar a bula" }).click();
  await expect(sheet.getByRole("link", { name: "Abrir a bula" })).toHaveAttribute("href", "https://exemplo.test/bula");
  await sheet.getByRole("button", { name: "Escrever ficha" }).click();
  form = page.getByRole("dialog", { name: "Nova ficha clínica" });
  await form.getByLabel(C.CATALOG_CLINICAL_FIELD_LABELS.indications, { exact: true }).fill(content);
  await form.getByLabel("Fonte", { exact: true }).fill("Documento sintético");
  await form.getByLabel("Data da fonte").fill("2026-01-10");
  await form.getByRole("button", { name: "Salvar rascunho" }).click();
  await expect(sheet.getByText(content)).toBeVisible();
  const attendance = `/catalog/vaccines/${vaccineId}/clinical?unitId=${unitId}&mode=attendance`;
  expect(JSON.stringify(await api("GET", attendance))).not.toContain(content);
  const confirm = async (title: string, button: string) => {
    const dialog = page.getByRole("dialog", { name: title });
    await dialog.getByRole("button", { name: button }).click();
    return dialog;
  };
  await sheet.getByRole("button", { name: "Enviar para revisão" }).click();
  await confirm("Enviar para revisão", "Enviar para revisão");
  await sheet.getByRole("button", { name: "Publicar" }).click();
  await expect((await confirm("Publicar a ficha clínica", "Publicar")).getByRole("alert")).toContainText(
    "registro profissional",
  );
  expect(JSON.stringify(await api("GET", attendance))).not.toContain(content);

  // O responsável técnico, com papel próprio e o registro cadastrado pelo administrador, publica no login dele.
  const role = await api<C.Role>("POST", "/roles", {
    name: `Responsável técnico ${tag}`,
    scope: "network",
    permissions: ["stock.read", "stock.clinical.publish"],
  });
  const created = await api<C.CreateUserResponse>("POST", "/users", {
    name: `Responsável ${tag}`,
    email: `rt.${tag.toLowerCase()}@rede-demo.test`,
    memberships: [{ roleId: role.id, unitId: null }],
  });
  await api("PUT", `/users/${created.user.id}/professional-registry`, {
    registry: { council: "COREN", number: "123456", uf: "AL" },
  });
  const other = await browser.newContext({
    baseURL: WEB_ORIGIN,
    reducedMotion: "reduce",
    viewport: { width: 1366, height: 900 },
    extraHTTPHeaders: { "X-Forwarded-For": "192.0.2.198" },
  });
  const rt = await other.newPage();
  rt.setDefaultTimeout(15_000);
  const password = `Rt-${randomUUID()}`;
  await rt.goto("/login");
  await rt.getByLabel("E-mail", { exact: true }).fill(`rt.${tag.toLowerCase()}@rede-demo.test`);
  await rt.getByLabel("Senha", { exact: true }).fill(created.credentials.temporaryPassword);
  await rt.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(rt).toHaveURL(/\/login\/nova-senha$/);
  await rt.getByLabel("Nova senha", { exact: true }).fill(password);
  await rt.getByLabel("Confirme a nova senha").fill(password);
  await rt.getByRole("button", { name: "Salvar nova senha" }).click();
  // Publicar é permissão sensível: o papel exige o segundo fator.
  await expect(rt).toHaveURL(/\/login\/mfa\/cadastro$/);
  const secret = (await rt.locator("code").first().textContent())!.trim();
  await rt.getByRole("button", { name: "Já adicionei ao aplicativo" }).click();
  await rt.getByLabel("Código do autenticador").fill(totpAtStep(secret, totpStep()));
  await rt.getByRole("button", { name: "Ativar autenticador" }).click();
  await rt.getByRole("checkbox", { name: "Guardei os códigos em local seguro" }).check();
  await rt.getByRole("button", { name: "Continuar" }).click();
  await expect(rt).toHaveURL(/\/dashboard$/);
  await rt.goto(`/catalogo?ficha=${vaccineId}&secao=clinica`);
  const review = rt.getByRole("dialog", { name });
  await expect(review.getByText(content)).toBeVisible();
  // Ele confere e publica, mas não edita o cadastro.
  await expect(review.getByRole("button", { name: "Editar vacina" })).toHaveCount(0);
  await review.getByRole("button", { name: "Publicar" }).click();
  await rt.getByRole("dialog", { name: "Publicar a ficha clínica" }).getByRole("button", { name: "Publicar" }).click();
  await expect(review.getByText(/publicada em .*COREN 123456\/AL/)).toBeVisible();
  await other.close();
  expect(JSON.stringify(await api("GET", attendance))).toContain(content);
  await page.goto(`/catalogo?ficha=${vaccineId}`);

  // O histórico vem da auditoria: quem fez e o quê.
  await sheet.getByRole("tab", { name: "Histórico" }).click();
  await expect(sheet.getByRole("tabpanel").getByRole("listitem").first()).toContainText(`Responsável ${tag}`);
  await expect(sheet.getByRole("tabpanel")).toContainText(user.name);
  await expect(sheet.getByRole("tabpanel")).toContainText(alias);
  expect(await sheet.getByRole("tabpanel").textContent()).not.toContain(content);

  // O preço gravado em Vendas aparece aqui, e a busca acha pelo nome alternativo.
  await api("POST", "/sale-prices", { itemKind: "vaccine", itemId: vaccineId, unitId, price: "123.45" });
  await page.goto("/catalogo");
  await page.getByRole("searchbox", { name: "Buscar no catálogo" }).fill(alias);
  const row = page.locator("[data-catalog-row]");
  await expect(page.locator("[data-catalog-count]")).toHaveText("1 vacina");
  await expect(row).toContainText(name);
  await expect(row).toContainText("R$ 123,45");
  await expect(row).toContainText("Sem doses livres");

  // Cada indicador é o total da lista que ele abre.
  await page.goto("/catalogo?situacao=todas");
  const cards = page.getByRole("region", { name: "Indicadores do catálogo" }).getByRole("button");
  await expect(cards).toHaveCount(6);
  for (const card of await cards.all()) {
    const value = Number(/^\d+/.exec((await card.textContent()) ?? "")![0]);
    await card.click();
    await expect(page.locator("[data-catalog-count]")).toHaveText(value === 1 ? "1 vacina" : `${value} vacinas`);
  }

  // Outra pessoa mudou antes: a tela avisa, e o que ela gravou fica.
  await page.goto(`/catalogo?ficha=${vaccineId}`);
  await sheet.getByRole("button", { name: `Ações: ${name}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "Alterar" }).click();
  form = page.getByRole("dialog", { name: "Editar vacina" });
  await form.getByLabel("Nome da vacina *").fill(`${name} minha`);
  const { version } = await api<C.Vaccine>("GET", `/vaccines/${vaccineId}`);
  await api("PATCH", `/vaccines/${vaccineId}`, { version, name: `${name} da colega` });
  await form.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(form.getByText(/foi alterado por outra pessoa/)).toBeVisible();
  expect((await api<C.Vaccine>("GET", `/vaccines/${vaccineId}`)).name).toBe(`${name} da colega`);

  // Voltar ao anterior mostra o mesmo cadastro; retornar mostra a foto e a ficha que ficaram guardadas.
  await page.goto("/catalogo");
  await page.getByRole("button", { name: "Opções do catálogo" }).click();
  await page.getByRole("menuitem", { name: "Usar o catálogo anterior" }).click();
  await page
    .getByRole("searchbox")
    .or(page.getByLabel(/^Buscar/))
    .first()
    .fill(name);
  await expect(page.getByRole("heading", { name: `${name} da colega` })).toBeVisible();
  await page.getByRole("button", { name: "Usar o catálogo novo" }).click();
  await page.goto(`/catalogo?ficha=${vaccineId}&secao=clinica&modo=atendimento`);
  await expect(page.getByRole("dialog").getByText(content)).toBeVisible();
  expect(blocked).toEqual([]);
});
