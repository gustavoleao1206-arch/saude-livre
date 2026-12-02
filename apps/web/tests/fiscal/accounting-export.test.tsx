import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as facade from "@/features/fiscal/data";
import { FiscalListPage } from "@/features/fiscal/list";
import { createFiscalMock } from "@/mocks/fiscal/data";
import { installBrowserMocks } from "../browser-mocks";
import { admin, setup } from "./fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal",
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
      <FiscalListPage />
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
async function openDialog() {
  await userEvent.click(screen.getByRole("button", { name: "Exportar para o contador" }));
  const dialog = within(screen.getByRole("dialog", { name: "Exportar para o contador" }));
  await dialog.findByLabelText("CNPJ");
  return dialog;
}

it.each([false, true])("oculta exportação sem permissão de rede, inclusive permissão local: %s", async (local) => {
  const api = createFiscalMock(exporter());
  const options = vi.spyOn(api, "accountingExportOptions");
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  mount({
    ...exporter(),
    permissions: local ? ["fiscal.read", "fiscal.export"] : ["fiscal.read"],
    networkPermissions: [],
  });
  await screen.findByText("Nenhum registro encontrado");
  expect(screen.queryByRole("button", { name: "Exportar para o contador" })).not.toBeInTheDocument();
  expect(options).not.toHaveBeenCalled();
});

it("seleciona CNPJ único, usa competência e limites da API e explica o pacote", async () => {
  const { api, options } = await apiWithOptions();
  mount();
  expect(api.accountingExportOptions).not.toHaveBeenCalled();
  const dialog = await openDialog();
  const entity = options.legalEntities[0]!;
  expect(dialog.getByLabelText("CNPJ")).toHaveValue(entity.id);
  expect(
    dialog.getByRole("option", { name: `${entity.corporateName} · ${C.formatCnpj(entity.cnpj)}` }),
  ).toBeInTheDocument();
  const month = dialog.getByLabelText("Mês");
  expect(month).toHaveAttribute("type", "month");
  expect(month).toHaveValue("2026-11");
  expect(month).toHaveAttribute("min", "2021-02");
  expect(month).toHaveAttribute("max", "2026-12");
  expect(month).toHaveAccessibleDescription("Competência: novembro de 2026");
  expect(dialog.queryByText(/Mês em andamento/)).not.toBeInTheDocument();
  fireEvent.change(month, { target: { value: "2026-12" } });
  expect(dialog.getByText("Mês em andamento: o pacote traz os lançamentos até agora.")).toBeVisible();
  for (const content of C.FISCAL_EXPORT_CONTENTS) {
    expect(dialog.getByText(content.file)).toBeVisible();
    expect(
      dialog.getByText(
        (_, element) => element?.tagName === "LI" && element.textContent === `${content.file}: ${content.description}`,
      ),
    ).toBeVisible();
  }
  expect(dialog.getByRole("button", { name: "Baixar pacote (.zip)" })).toHaveAccessibleDescription(
    "O pacote traz o CPF ou o CNPJ do tomador das notas. Envie só ao escritório de contabilidade, por um canal seguro.",
  );
});

it("ordena inativos por último e atualiza mês sugerido e limite ao escolher outro CNPJ", async () => {
  const { api, options, raw } = await apiWithOptions();
  const inactive = { ...options.legalEntities[0]!, status: "inactive" as const };
  const active = { ...raw.legalEntities[1]!, latestMonth: "2026-11", suggestedMonth: "2026-10" };
  vi.mocked(api.accountingExportOptions).mockResolvedValue({ ...options, legalEntities: [inactive, active] });
  mount();
  const dialog = await openDialog();
  const select = dialog.getByLabelText("CNPJ");
  expect(select).toHaveValue("");
  expect(dialog.getByLabelText("Mês")).toBeDisabled();
  expect(dialog.getByRole("button", { name: "Baixar pacote (.zip)" })).toBeDisabled();
  const choices = within(select).getAllByRole("option");
  expect(choices[1]).toHaveValue(active.id);
  expect(choices[2]).toHaveValue(inactive.id);
  expect(choices[2]).toHaveTextContent("(inativo)");
  await userEvent.selectOptions(select, inactive.id);
  expect(dialog.getByLabelText("Mês")).toHaveValue("2026-11");
  await userEvent.selectOptions(select, active.id);
  expect(dialog.getByLabelText("Mês")).toHaveValue("2026-10");
  expect(dialog.getByLabelText("Mês")).toHaveAttribute("max", "2026-11");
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
  const dialog = await openDialog();
  const button = dialog.getByRole("button", { name: "Baixar pacote (.zip)" });
  button.focus();
  await userEvent.keyboard("{Enter}");
  expect(dialog.getByRole("button", { name: "Gerando o pacote…" })).toBeDisabled();
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(dialog.getByLabelText("CNPJ")).toBeDisabled();
  expect(dialog.getByLabelText("Mês")).toBeDisabled();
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
  expect(dialog.getByRole("status")).toHaveTextContent("Pacote baixado.");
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
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole("button", { name: "Baixar pacote (.zip)" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(message);
    if ("detail" in extra) expect(dialog.getByRole("alert")).toHaveTextContent(extra.detail!);
    if (code === "validation_failed") {
      expect(dialog.getByLabelText("Mês")).toHaveAttribute("aria-invalid", "true");
      expect(dialog.getByLabelText("Mês")).toHaveAccessibleDescription(new RegExp(message));
    }
    expect(facade.saveFiscalFile).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "Baixar pacote (.zip)" }));
    expect(dialog.getByRole("status")).toHaveTextContent("Pacote baixado.");
    expect(dialog.queryByRole("alert")).not.toBeInTheDocument();
  },
);

it("mantém foco no diálogo e Esc devolve ao botão", async () => {
  await apiWithOptions();
  mount();
  const dialog = await openDialog();
  const close = dialog.getByRole("button", { name: "Fechar" });
  close.focus();
  await userEvent.tab();
  expect(dialog.getByLabelText("CNPJ")).toHaveFocus();
  await userEvent.tab({ shift: true });
  expect(close).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Exportar para o contador" })).toHaveFocus();
});

it("trata carregamento, falha recuperável e ausência de CNPJs", async () => {
  const { api, options } = await apiWithOptions();
  let reject!: (error: unknown) => void;
  vi.mocked(api.accountingExportOptions).mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  mount();
  await userEvent.click(screen.getByRole("button", { name: "Exportar para o contador" }));
  expect(screen.getByText("Carregando CNPJs…")).toHaveAttribute("role", "status");
  await act(async () => reject(new ProblemError(problemFromCode("internal_error"))));
  expect(screen.getByRole("alert")).toHaveTextContent(C.problemCodeInfo("internal_error").message);
  vi.mocked(api.accountingExportOptions).mockResolvedValueOnce({ ...options, legalEntities: [] });
  await userEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  expect(screen.getByText("Nenhum CNPJ cadastrado na rede.")).toBeVisible();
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
  const dialog = await openDialog();
  await userEvent.click(dialog.getByRole("button", { name: "Baixar pacote (.zip)" }));
  view.rerender(
    <SessionProvider session={{ ...exporter(), networkPermissions: [] }}>
      <FiscalListPage />
    </SessionProvider>,
  );
  await act(async () => finish({ fileName: "ficticio.zip", blob: new Blob(["fictício"]) }));
  expect(facade.saveFiscalFile).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("fechar durante geração mantém um único pedido e anuncia o resultado na lista", async () => {
  const { api } = await apiWithOptions();
  let finish!: (file: facade.FiscalFile) => void;
  const download = vi.spyOn(api, "downloadAccountingExport").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  mount();
  const dialog = await openDialog();
  await userEvent.click(dialog.getByRole("button", { name: "Baixar pacote (.zip)" }));
  await userEvent.keyboard("{Escape}");
  const trigger = screen.getByRole("button", { name: "Exportar para o contador" });
  expect(trigger).toHaveFocus();
  await userEvent.click(trigger);
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(screen.getByRole("button", { name: "Gerando o pacote…" })).toBeDisabled();
  expect(api.accountingExportOptions).toHaveBeenCalledTimes(1);
  expect(download).toHaveBeenCalledTimes(1);
  await userEvent.keyboard("{Escape}");
  await act(async () => finish({ fileName: "ficticio.zip", blob: new Blob(["fictício"]) }));
  await waitFor(() => expect(trigger).toBeEnabled());
  expect(screen.getByText("Pacote baixado.")).toHaveAttribute("role", "status");
});
