import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as facade from "@/features/fiscal/data";
import { AccountingExportPage } from "@/features/accounting/export";
import { FiscalListPage } from "@/features/fiscal/list";
import { createFiscalMock } from "@/mocks/fiscal/data";
import { installBrowserMocks } from "../browser-mocks";
import { admin, setup } from "../fiscal/fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/contabil/exportacao",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
  saveFiscalFile: vi.fn(),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  setup();
});
const exporter = (): C.SessionContext => ({
  ...admin(),
  permissions: ["fiscal.read"],
  networkPermissions: ["fiscal.export"],
});
function mount(session = exporter()) {
  return render(
    <SessionProvider session={session}>
      <main>
        <AccountingExportPage />
      </main>
    </SessionProvider>,
  );
}
async function apiWithOptions() {
  const api = createFiscalMock(exporter());
  const raw = await api.accountingExportOptions();
  const options: C.FiscalExportOptions = {
    earliestMonth: "2021-02",
    exportsPerHour: 10,
    legalEntities: [{ ...raw.legalEntities[0]!, latestMonth: "2026-12", suggestedMonth: "2026-11" }],
  };
  vi.spyOn(api, "accountingExportOptions").mockResolvedValue(options);
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  return { api, options, raw };
}
async function ready() {
  const page = within(screen.getByRole("main"));
  await page.findByLabelText("CNPJ");
  return page;
}

it.each([
  ["sem a permissão", ["fiscal.read"]],
  ["com a permissão só da unidade", ["fiscal.read", "fiscal.export"]],
] satisfies Array<[string, C.PermissionCode[]]>)("recusa a tela %s, sem consultar os CNPJs", (_, permissions) => {
  const api = createFiscalMock(exporter());
  const options = vi.spyOn(api, "accountingExportOptions");
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  mount({ ...exporter(), permissions, networkPermissions: [] });
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(options).not.toHaveBeenCalled();
});

it.each([true, false])(
  "a lista de notas leva à Exportação contábil só com a permissão de rede: %s",
  async (network) => {
    render(
      <SessionProvider session={{ ...exporter(), networkPermissions: network ? ["fiscal.export"] : [] }}>
        <FiscalListPage />
      </SessionProvider>,
    );
    await screen.findByText("Nenhum registro encontrado");
    const link = screen.queryByRole("link", { name: "Exportação contábil" });
    if (network) expect(link).toHaveAttribute("href", "/contabil/exportacao");
    else expect(link).not.toBeInTheDocument();
  },
);

it("seleciona CNPJ único, usa competência e limites da API e explica o pacote", async () => {
  const { api, options } = await apiWithOptions();
  mount();
  const page = await ready();
  expect(api.accountingExportOptions).toHaveBeenCalledTimes(1);
  const entity = options.legalEntities[0]!;
  expect(page.getByLabelText("CNPJ")).toHaveValue(entity.id);
  expect(
    page.getByRole("option", { name: `${entity.corporateName} · ${C.formatCnpj(entity.cnpj)}` }),
  ).toBeInTheDocument();
  const month = page.getByLabelText("Mês");
  expect(month).toHaveAttribute("type", "month");
  expect(month).toHaveValue("2026-11");
  expect(month).toHaveAttribute("min", "2021-02");
  expect(month).toHaveAttribute("max", "2026-12");
  expect(month).toHaveAccessibleDescription("Competência: novembro de 2026");
  expect(page.queryByText(/Mês em andamento/)).not.toBeInTheDocument();
  fireEvent.change(month, { target: { value: "2026-12" } });
  expect(page.getByText("Mês em andamento: o pacote traz os lançamentos até agora.")).toBeVisible();
  for (const content of C.FISCAL_EXPORT_CONTENTS) {
    expect(page.getByText(content.file)).toBeVisible();
    expect(
      page.getByText(
        (_, element) => element?.tagName === "LI" && element.textContent === `${content.file}: ${content.description}`,
      ),
    ).toBeVisible();
  }
  expect(page.getByRole("button", { name: "Baixar pacote (.zip)" })).toHaveAccessibleDescription(
    "O pacote traz o CPF ou o CNPJ do tomador das notas. Envie só ao escritório de contabilidade, por um canal seguro.",
  );
});

it("ordena inativos por último e atualiza mês sugerido e limite ao escolher outro CNPJ", async () => {
  const { api, options, raw } = await apiWithOptions();
  const inactive = { ...options.legalEntities[0]!, status: "inactive" as const };
  const active = { ...raw.legalEntities[1]!, latestMonth: "2026-11", suggestedMonth: "2026-10" };
  vi.mocked(api.accountingExportOptions).mockResolvedValue({ ...options, legalEntities: [inactive, active] });
  mount();
  const page = await ready();
  const select = page.getByLabelText("CNPJ");
  expect(select).toHaveValue("");
  expect(page.getByLabelText("Mês")).toBeDisabled();
  expect(page.getByRole("button", { name: "Baixar pacote (.zip)" })).toBeDisabled();
  const choices = within(select).getAllByRole("option");
  expect(choices[1]).toHaveValue(active.id);
  expect(choices[2]).toHaveValue(inactive.id);
  expect(choices[2]).toHaveTextContent("(inativo)");
  await userEvent.selectOptions(select, inactive.id);
  expect(page.getByLabelText("Mês")).toHaveValue("2026-11");
  await userEvent.selectOptions(select, active.id);
  expect(page.getByLabelText("Mês")).toHaveValue("2026-10");
  expect(page.getByLabelText("Mês")).toHaveAttribute("max", "2026-11");
});

it("baixa uma vez, mantém o nome da API e anuncia sucesso sem abrir o conteúdo", async () => {
  const { api, options } = await apiWithOptions();
  let finish!: (file: facade.FiscalFile) => void;
  const download = vi.spyOn(api, "downloadAccountingExport").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const open = vi.spyOn(window, "open");
  mount();
  const page = await ready();
  const button = page.getByRole("button", { name: "Baixar pacote (.zip)" });
  button.focus();
  await userEvent.keyboard("{Enter}");
  expect(page.getByRole("button", { name: "Gerando o pacote…" })).toBeDisabled();
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(page.getByLabelText("CNPJ")).toBeDisabled();
  expect(page.getByLabelText("Mês")).toBeDisabled();
  fireEvent.click(button);
  fireEvent.submit(button.closest("form")!);
  expect(download).toHaveBeenCalledExactlyOnceWith({ legalEntityId: options.legalEntities[0]!.id, month: "2026-11" });
  expect(facade.saveFiscalFile).not.toHaveBeenCalled();
  const file = {
    fileName: "nome-da-api.zip",
    blob: new Blob(["CONTEUDO-FICTICIO-DO-PACOTE"], { type: "application/zip" }),
  };
  await act(async () => finish(file));
  expect(facade.saveFiscalFile).toHaveBeenCalledExactlyOnceWith(file);
  expect(page.getByRole("status")).toHaveTextContent("Pacote baixado.");
  expect(button).toBeEnabled();
  expect(open).not.toHaveBeenCalled();
  expect(screen.queryByText(/CONTEUDO-FICTICIO-DO-PACOTE/)).not.toBeInTheDocument();
});

it.each([
  {
    code: "validation_failed",
    extra: { errors: [{ path: "month", message: "Este mês ainda não começou." }] },
    message: "Este mês ainda não começou.",
  },
  {
    code: "validation_failed",
    extra: { errors: [{ path: "month", message: "Escolha outra competência." }] },
    message: "Escolha outra competência.",
  },
  {
    code: "fiscal.export_limit_reached",
    extra: { retryAfterSeconds: 61 },
    message: "Você atingiu o limite de exportações desta hora. Tente de novo em 2 minutos.",
  },
  { code: "fiscal.export_limit_reached", extra: {}, message: C.problemCodeInfo("fiscal.export_limit_reached").message },
  {
    code: "fiscal.export_too_large",
    extra: { detail: "O mês reúne 20.001 notas." },
    message: C.problemCodeInfo("fiscal.export_too_large").message,
  },
  { code: "resource.not_found", extra: {}, message: C.problemCodeInfo("resource.not_found").message },
] satisfies Array<{ code: C.ProblemCode; extra: Partial<C.Problem>; message: string }>)(
  "mostra $code junto ao botão e permite repetir",
  async ({ code, extra, message }) => {
    const { api } = await apiWithOptions();
    vi.spyOn(api, "downloadAccountingExport")
      .mockRejectedValueOnce(new ProblemError(problemFromCode(code, extra)))
      .mockResolvedValue({ fileName: "recuperado.zip", blob: new Blob(["fictício"]) });
    mount();
    const page = await ready();
    await userEvent.click(page.getByRole("button", { name: "Baixar pacote (.zip)" }));
    expect(await page.findByRole("alert")).toHaveTextContent(message);
    if ("detail" in extra) expect(page.getByRole("alert")).toHaveTextContent(extra.detail!);
    if (code === "validation_failed") {
      expect(page.getByLabelText("Mês")).toHaveAttribute("aria-invalid", "true");
      expect(page.getByLabelText("Mês")).toHaveAccessibleDescription(new RegExp(message));
    }
    expect(facade.saveFiscalFile).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Baixar pacote (.zip)" }));
    expect(page.getByRole("status")).toHaveTextContent("Pacote baixado.");
    expect(page.queryByRole("alert")).not.toBeInTheDocument();
  },
);

it("trata carregamento, falha recuperável e ausência de CNPJs", async () => {
  const { api, options } = await apiWithOptions();
  let reject!: (error: unknown) => void;
  vi.mocked(api.accountingExportOptions).mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  mount();
  expect(screen.getByText("Carregando CNPJs…")).toHaveAttribute("role", "status");
  await act(async () => reject(new ProblemError(problemFromCode("internal_error"))));
  expect(screen.getByRole("alert")).toHaveTextContent(C.problemCodeInfo("internal_error").message);
  vi.mocked(api.accountingExportOptions).mockResolvedValueOnce({ ...options, legalEntities: [] });
  await userEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  expect(await screen.findByText("Nenhum CNPJ cadastrado na rede.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Baixar pacote (.zip)" })).not.toBeInTheDocument();
});

it("não salva resposta pendente depois de perder permissão de rede", async () => {
  const { api } = await apiWithOptions();
  let finish!: (file: facade.FiscalFile) => void;
  vi.spyOn(api, "downloadAccountingExport").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const view = mount();
  const page = await ready();
  await userEvent.click(page.getByRole("button", { name: "Baixar pacote (.zip)" }));
  view.rerender(
    <SessionProvider session={{ ...exporter(), networkPermissions: [] }}>
      <main>
        <AccountingExportPage />
      </main>
    </SessionProvider>,
  );
  await act(async () => finish({ fileName: "ficticio.zip", blob: new Blob(["fictício"]) }));
  expect(facade.saveFiscalFile).not.toHaveBeenCalled();
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
});
