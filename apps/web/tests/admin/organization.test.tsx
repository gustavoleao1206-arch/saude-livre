import { selectRecordAction } from "../components/record-action-test-utils";
import { createRequire } from "node:module";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { adminStore as db, resetAdminStore } from "@/mocks/admin/store";
import { createAdminData } from "@/mocks/admin/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { OrganizationPage } from "@/features/admin/organization";
import { describeChanges } from "@/features/admin/audit-changes";
import { addressesMockControls } from "@/mocks/addresses/data";
import { installBrowserMocks } from "../browser-mocks";

const override = vi.hoisted(() => ({ validation: false }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
vi.mock("@/features/admin/data", async () => {
  const { createAdminData } = await import("@/mocks/admin/data");
  return {
    createAdminData: (session: C.SessionContext) => {
      const api = createAdminData(session, { latencyMs: 40 });
      if (override.validation) {
        const fail = async () => {
          throw new ProblemError(
            problemFromCode("validation_failed", {
              errors: [
                { path: "postalCode", message: "Confira o CEP da unidade." },
                { path: "street", message: "Confira o logradouro da unidade." },
              ],
            }),
          );
        };
        api.createUnit = fail;
        api.updateUnit = fail;
      }
      return api;
    },
  };
});

const cepRequests = vi.hoisted(() => vi.fn());
vi.mock("@/features/addresses/data", async () => {
  const { createAddressesMock } = await import("@/mocks/addresses/data");
  return {
    createAddressesData: (session: C.SessionContext) => {
      const api = createAddressesMock(session);
      return {
        lookupCep: (cep: string) => {
          cepRequests(cep);
          return api.lookupCep(cep);
        },
      };
    },
  };
});
afterEach(() => {
  addressesMockControls.delayMs = 0;
});
beforeAll(installBrowserMocks);
beforeEach(() => {
  cepRequests.mockClear();
  resetAdminStore();
  override.validation = false;
});
const api = () => createAdminData(getMockSession(), { latencyMs: 0 });
const mount = (session = getMockSession()) =>
  render(
    <SessionProvider session={session}>
      <OrganizationPage />
    </SessionProvider>,
  );
const input = (label: string) => screen.getByLabelText(label, { exact: true });
/**
 * A linha da tabela com o texto. O nome também aparece fora da tabela (a opção do filtro de CNPJ, por exemplo), e a
 * tabela carrega depois; por isso espera a linha, e não só o texto.
 */
const rowWith = (text: string) =>
  waitFor(() => {
    const row = screen
      .getAllByText(text)
      .map((element) => element.closest("tr"))
      .find((element) => element !== null);
    if (!row) throw new Error(`A linha com "${text}" ainda não apareceu.`);
    return row;
  });
async function editEntity(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("tab", { name: "Pessoas jurídicas (CNPJ)" }));
  const row = await rowWith(db.entities[0]!.corporateName);
  await selectRecordAction("Alterar", row);
}
async function editUnit(user: ReturnType<typeof userEvent.setup>, index = 0) {
  const row = await rowWith(db.units[index]!.name);
  await selectRecordAction("Alterar", row);
}
async function newUnit(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByText(db.units[0]!.name);
  await user.click(screen.getByRole("button", { name: "Nova unidade" }));
  await user.selectOptions(input("Pessoa jurídica (CNPJ)"), db.entities[0]!.id);
  await user.type(input("Nome da unidade"), "Unidade fictícia nova");
  await user.type(input("Código"), "NOVA-42");
  await user.type(input("Cidade"), "Maceió");
}

it("consulta, anuncia espera e sucesso, mostra o cartão simulado e preserva os nomes em edição", async () => {
  const user = userEvent.setup();
  const original = structuredClone(db.entities[0]!);
  mount();
  await editEntity(user);
  expect(screen.getByText("Ainda não consultado na Receita.")).toBeVisible();
  await user.clear(input("Razão social"));
  await user.type(input("Razão social"), "Nome em edição");
  await user.click(screen.getByRole("button", { name: "Atualizar pela Receita" }));
  expect(screen.getByRole("button", { name: "Atualizar pela Receita" })).toBeDisabled();
  expect(screen.getByText("Consultando a Receita…")).toHaveAttribute("aria-live", "polite");
  expect(await screen.findByText("Cartão atualizado pela Receita.")).toBeVisible();
  expect(screen.getByText("Consulta simulada: sem valor oficial.")).toBeVisible();
  expect(screen.getByText(/8630-5\/06 · Serviços de vacinação/)).toBeVisible();
  expect(screen.getByText(/4771-7\/01 · Comércio varejista/)).toBeVisible();
  expect(screen.getByText(/RUA SIMULADA · 1 · CENTRO SIMULADO · MACEIO \/ AL · CEP 57000-000/)).toBeVisible();
  expect(screen.getByText("ATIVA · 02/01/2020")).toBeVisible();
  expect(screen.getByText("02/01/2020", { exact: true })).toBeVisible();
  expect(screen.getByText("Sociedade Empresária Limitada")).toBeVisible();
  expect(screen.getByText("MICRO EMPRESA")).toBeVisible();
  expect(screen.getByText(/Consultado em \d{2}\/\d{2}\/\d{4}.*\d{2}:\d{2}/)).toHaveTextContent(
    C.CNPJ_LOOKUP_SOURCE_LABELS.simulated,
  );
  expect(screen.getByText("Na Receita: EMPRESA SIMULADA 0001 LTDA")).toBeVisible();
  expect(screen.getByText("Na Receita: SIMULADA 0001")).toBeVisible();
  expect(input("Razão social")).toHaveValue("Nome em edição");
  expect(input("Nome fantasia (opcional)")).toHaveValue(original.tradeName);
  expect(db.entities[0]!.corporateName).toBe(original.corporateName);
  expect(db.events[0]).toMatchObject({
    action: "legal_entity.receita_refreshed",
    changes: { source: "simulated", status: "ATIVA" },
  });
  await user.keyboard("{Escape}");
  await editEntity(user);
  expect(screen.getByText("Consulta simulada: sem valor oficial.")).toBeVisible();
});

it("exibe a fonte BrasilAPI, não mostra aviso simulado nem diferenças quando os nomes coincidem", async () => {
  const entity = await api().refreshLegalEntityFromReceita(db.entities[0]!.id);
  db.entities[0]!.receita = {
    ...entity.receita!,
    source: "brasilapi",
    corporateName: entity.corporateName,
    tradeName: entity.tradeName,
  };
  const user = userEvent.setup();
  mount();
  await editEntity(user);
  expect(screen.getByText(/Consultado em/)).toHaveTextContent(C.CNPJ_LOOKUP_SOURCE_LABELS.brasilapi);
  expect(screen.queryByText("Consulta simulada: sem valor oficial.")).not.toBeInTheDocument();
  expect(screen.queryByText(/Na Receita:/)).not.toBeInTheDocument();
});

it("não oferece consulta sem a permissão de rede, mesmo com permissão na unidade", async () => {
  const user = userEvent.setup();
  mount({ ...getMockSession(), networkPermissions: [] });
  await editEntity(user);
  expect(screen.getByText("Ainda não consultado na Receita.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Atualizar pela Receita" })).not.toBeInTheDocument();
});

it.each([
  ["99", "legal_entity.receita_unavailable", true],
  ["00", "legal_entity.receita_not_found", false],
] as const)("mostra o problema %s e mantém o cartão anterior", async (prefix, code, retry) => {
  await api().refreshLegalEntityFromReceita(db.entities[0]!.id);
  db.entities[0]!.cnpj = prefix + db.entities[0]!.cnpj.slice(2);
  const original = structuredClone(db.entities[0]);
  const events = db.events.length;
  const user = userEvent.setup();
  mount();
  await editEntity(user);
  await user.click(screen.getByRole("button", { name: "Atualizar pela Receita" }));
  expect(await screen.findByText(C.problemCodeInfo(code).message)).toBeVisible();
  expect(screen.getByText("O cadastro não mudou.")).toBeVisible();
  expect(screen.getByText("Consulta simulada: sem valor oficial.")).toBeVisible();
  expect(!!screen.queryByRole("button", { name: "Tentar de novo" })).toBe(retry);
  expect(db.entities[0]).toEqual(original);
  expect(db.events).toHaveLength(events);
  if (retry) {
    db.entities[0]!.cnpj = "11" + db.entities[0]!.cnpj.slice(2);
    await user.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("Cartão atualizado pela Receita.")).toBeVisible();
    expect(screen.queryByText(C.problemCodeInfo(code).message)).not.toBeInTheDocument();
  }
});

it("mostra o endereço na lista e no detalhe, inclusive o estado vazio", async () => {
  const user = userEvent.setup();
  mount();
  // A lista pode ser desenhada de novo logo depois da primeira carga: confere o elemento atual, não o primeiro achado.
  await waitFor(() =>
    expect(screen.getByText(/Rua de Exemplo · 42 · Sala 1 · Bairro Demo.*CEP 57073-470/)).toBeVisible(),
  );
  expect(screen.getAllByText("Endereço não informado").length).toBeGreaterThan(0);
  await editUnit(user);
  expect(within(screen.getByRole("dialog")).getByText(/Rua de Exemplo · 42/)).toBeVisible();
  expect(input("CEP (opcional)")).toHaveValue("57073-470");
  await user.keyboard("{Escape}");
  await editUnit(user, 1);
  expect(within(screen.getByRole("dialog")).getByText("Endereço não informado")).toBeVisible();
});

it.each(["criação", "edição"])("salva os cinco campos opcionais com CEP com hífen na %s", async (mode) => {
  const user = userEvent.setup();
  mount();
  if (mode === "criação") await newUnit(user);
  else await editUnit(user);
  for (const [label, value] of [
    ["CEP", "57073-470"],
    ["Logradouro", "Rua Fictícia"],
    ["Número", "123"],
    ["Complemento", "Sala 2"],
    ["Bairro", "Bairro Exemplo"],
  ]) {
    await user.clear(input(`${label} (opcional)`));
    await user.type(input(`${label} (opcional)`), value!);
  }
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const unit = mode === "criação" ? db.units.find((u) => u.code === "NOVA-42")! : db.units[0]!;
  expect(unit.address).toEqual({
    postalCode: "57073470",
    street: "Rua Fictícia",
    number: "123",
    complement: "Sala 2",
    district: "Bairro Exemplo",
  });
});

it.each(["criação", "edição"])("aponta os erros de campo da API na %s", async (mode) => {
  override.validation = true;
  const user = userEvent.setup();
  mount();
  if (mode === "criação") await newUnit(user);
  else await editUnit(user);
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(input("CEP (opcional)")).toHaveAttribute("aria-invalid", "true"));
  expect(input("CEP (opcional)")).toHaveAccessibleDescription(/Confira o CEP da unidade\./);
  expect(input("Logradouro (opcional)")).toHaveAttribute("aria-invalid", "true");
  expect(input("Logradouro (opcional)")).toHaveAccessibleDescription("Confira o logradouro da unidade.");
});

it("permite apagar todos os campos do endereço", async () => {
  const user = userEvent.setup();
  mount();
  await editUnit(user);
  for (const label of ["CEP", "Logradouro", "Número", "Complemento", "Bairro"])
    await user.clear(input(`${label} (opcional)`));
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(Object.values(db.units[0]!.address)).toEqual([null, null, null, null, null]);
});

it.each(["criação", "edição"])(
  "copia o endereço por escolha, preenche cidade/UF vazias e preserva as preenchidas na %s",
  async (mode) => {
    await api().refreshLegalEntityFromReceita(db.entities[0]!.id);
    const address = db.entities[0]!.receita!.address;
    address.complement = "Sala simulada";
    const user = userEvent.setup();
    mount();
    if (mode === "criação") await newUnit(user);
    else await editUnit(user);
    await user.clear(input("Cidade"));
    await user.selectOptions(input("UF"), "");
    await user.click(screen.getByRole("button", { name: "Usar o endereço do CNPJ" }));
    expect(cepRequests).not.toHaveBeenCalled();
    expect(input("CEP (opcional)")).toHaveValue("57000-000");
    expect(input("Logradouro (opcional)")).toHaveValue("RUA SIMULADA");
    expect(input("Número (opcional)")).toHaveValue("1");
    expect(input("Complemento (opcional)")).toHaveValue("Sala simulada");
    expect(input("Bairro (opcional)")).toHaveValue("CENTRO SIMULADO");
    expect(input("Cidade")).toHaveValue("MACEIO");
    expect(input("UF")).toHaveValue("AL");
    await user.clear(input("Cidade"));
    await user.type(input("Cidade"), "Recife");
    await user.selectOptions(input("UF"), "PE");
    await user.click(screen.getByRole("button", { name: "Usar o endereço do CNPJ" }));
    expect(input("Cidade")).toHaveValue("Recife");
    expect(input("UF")).toHaveValue("PE");
    await user.clear(input("Logradouro (opcional)"));
    await user.type(input("Logradouro (opcional)"), "Rua da outra unidade");
    await user.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const unit = mode === "criação" ? db.units.find((u) => u.code === "NOVA-42")! : db.units[0]!;
    expect(unit.address.street).toBe("Rua da outra unidade");
    expect(address.street).toBe("RUA SIMULADA");
  },
);

it("oferece cópia só para o CNPJ selecionado com consulta e não copia ao trocar a seleção", async () => {
  await api().refreshLegalEntityFromReceita(db.entities[0]!.id);
  const user = userEvent.setup();
  mount();
  await screen.findByText(db.units[0]!.name);
  await user.click(screen.getByRole("button", { name: "Nova unidade" }));
  expect(screen.queryByRole("button", { name: "Usar o endereço do CNPJ" })).not.toBeInTheDocument();
  await user.selectOptions(input("Pessoa jurídica (CNPJ)"), db.entities[0]!.id);
  expect(screen.getByRole("button", { name: "Usar o endereço do CNPJ" })).toBeVisible();
  expect(input("Logradouro (opcional)")).toHaveValue("");
  await user.selectOptions(input("Pessoa jurídica (CNPJ)"), db.entities[1]!.id);
  expect(screen.queryByRole("button", { name: "Usar o endereço do CNPJ" })).not.toBeInTheDocument();
});

it("o mock exige a permissão de rede e recusa uma sessão sem acesso", async () => {
  for (const session of [{ ...getMockSession(), networkPermissions: [] }, getMockSession("recepcao")]) {
    await expect(
      createAdminData(session, { latencyMs: 0 }).refreshLegalEntityFromReceita(db.entities[0]!.id),
    ).rejects.toMatchObject({ code: "access.forbidden" });
  }
  expect(db.entities[0]!.receita).toBeNull();
});

it("a auditoria identifica todos os campos de endereço da unidade", () => {
  expect(describeChanges({ fields: ["street", "number", "complement", "district", "postalCode"] })).toEqual([
    { label: "Campos alterados", value: "Logradouro, Número, Complemento, Bairro, CEP" },
  ]);
});

const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (context: Element, options: unknown) => Promise<{ violations: unknown[] }>;
};
describe("acessibilidade estrutural (axe)", () => {
  it.each(["lista", "CNPJ sem consulta", "CNPJ simulado", "CNPJ indisponível", "nova unidade", "editar unidade"])(
    "sem violações: %s",
    async (view) => {
      if (view === "CNPJ simulado") await api().refreshLegalEntityFromReceita(db.entities[0]!.id);
      if (view === "CNPJ indisponível") db.entities[0]!.cnpj = "99" + db.entities[0]!.cnpj.slice(2);
      const user = userEvent.setup();
      const { container } = mount();
      await screen.findByText(db.units[0]!.name);
      if (view.startsWith("CNPJ")) await editEntity(user);
      if (view === "CNPJ indisponível") {
        await user.click(screen.getByRole("button", { name: "Atualizar pela Receita" }));
        await screen.findByText("O cadastro não mudou.");
      }
      if (view === "nova unidade") await newUnit(user);
      if (view === "editar unidade") await editUnit(user);
      // O JSDOM não calcula contraste; cores usam os tokens existentes, cobertos por tests/contrast.test.ts.
      expect(
        (await axe.run(screen.queryByRole("dialog") ?? container, { rules: { "color-contrast": { enabled: false } } }))
          .violations,
      ).toEqual([]);
    },
  );
});

it("nova unidade preenche o endereço, troca a UF padrão e salva", async () => {
  const session = getMockSession();
  session.units[0]!.uf = "PE";
  mount(session);
  const user = userEvent.setup();
  await newUnit(user);
  await user.clear(input("Cidade"));
  expect(input("UF")).toHaveValue("PE");
  await user.type(input("CEP (opcional)"), "57035-123");
  const status = await screen.findByText("Endereço do CEP preenchido. Confira e informe o número.");
  expect(status).toHaveAttribute("role", "status");
  expect(status).toHaveAttribute("aria-live", "polite");
  expect(input("CEP (opcional)")).toHaveAccessibleDescription(status.textContent!);
  expect(input("Logradouro (opcional)")).toHaveValue("Rua Simulada 123");
  expect(input("Bairro (opcional)")).toHaveValue("Bairro Simulado");
  expect(input("Cidade")).toHaveValue("Maceió");
  expect(input("UF")).toHaveValue("AL");
  expect(input("Número (opcional)")).toHaveFocus();
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(db.units.find((u) => u.code === "NOVA-42")).toMatchObject({
    city: "Maceió",
    uf: "AL",
    address: { postalCode: "57035123", street: "Rua Simulada 123", district: "Bairro Simulado" },
  });
});

it("edição não consulta CEP salvo e preenche os dados após mudar o CEP", async () => {
  mount();
  const user = userEvent.setup();
  await editUnit(user);
  expect(input("Logradouro (opcional)")).toHaveValue("Rua de Exemplo");
  expect(cepRequests).not.toHaveBeenCalled();
  await user.clear(input("CEP (opcional)"));
  await user.type(input("CEP (opcional)"), "57035-456");
  await screen.findByText("Endereço do CEP preenchido. Confira e informe o número.");
  expect(input("Logradouro (opcional)")).toHaveValue("Rua Simulada 456");
});

it("copiar o CNPJ durante uma consulta para o mesmo CEP invalida a resposta atrasada", async () => {
  await api().refreshLegalEntityFromReceita(db.entities[0]!.id);
  db.entities[0]!.receita!.address.postalCode = "57035123";
  const user = userEvent.setup();
  mount();
  await newUnit(user);
  addressesMockControls.delayMs = 250;
  await user.type(input("CEP (opcional)"), "57035-123");
  expect(screen.getByText("Buscando o endereço…")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Usar o endereço do CNPJ" }));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 280));
  });
  expect(input("Logradouro (opcional)")).toHaveValue("RUA SIMULADA");
  expect(input("Bairro (opcional)")).toHaveValue("CENTRO SIMULADO");
  expect(screen.queryByText("Endereço do CEP preenchido. Confira e informe o número.")).not.toBeInTheDocument();
  expect(cepRequests).toHaveBeenCalledTimes(1);
});

it("copiar o CNPJ encerra a tentativa anterior indisponível, inclusive no blur do CEP copiado", async () => {
  await api().refreshLegalEntityFromReceita(db.entities[0]!.id);
  db.entities[0]!.receita!.address.postalCode = "99000123";
  const user = userEvent.setup();
  mount();
  await newUnit(user);
  await user.type(input("CEP (opcional)"), "99000-123");
  await screen.findByText(C.problemCodeInfo("address.cep_lookup_unavailable").message);
  await user.click(screen.getByRole("button", { name: "Usar o endereço do CNPJ" }));
  const countAfterCopy = cepRequests.mock.calls.length;
  await user.click(input("CEP (opcional)"));
  await user.tab();
  expect(cepRequests).toHaveBeenCalledTimes(countAfterCopy);
  expect(input("Logradouro (opcional)")).toHaveValue("RUA SIMULADA");
});
