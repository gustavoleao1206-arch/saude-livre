import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import * as C from "@sl/contracts";
import { ImportsPage } from "@/features/admin/imports/imports-page";
import { DATA_IMPORT_POLL_MS, issuesCsv } from "@/features/admin/imports-data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { getMockSession } from "@/mocks/session";
import { installBrowserMocks } from "../../browser-mocks";
import { item, patients, suppliers } from "./fixtures";

const calls = vi.hoisted(() => ({
  list: vi.fn(),
  upload: vi.fn(),
  get: vi.fn(),
  confirm: vi.fn(),
  cancel: vi.fn(),
  save: vi.fn(),
  create: vi.fn(),
}));
vi.mock("@/features/admin/imports-data", async (original) => ({
  ...(await original<typeof import("@/features/admin/imports-data")>()),
  createImportsData: (session: C.SessionContext) => {
    calls.create(session);
    return calls;
  },
  saveIssuesCsv: calls.save,
}));
vi.mock("@/features/patients/data", async () => ({
  createPatientsData: (await import("@/mocks/patients/data")).createPatientsMock,
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.resetAllMocks();
  calls.list.mockResolvedValue({ items: [] });
});
afterEach(() => {
  vi.useRealTimers();
  document.documentElement.classList.remove("dark");
});
const mount = (session = getMockSession()) =>
  render(
    <main>
      <ImportsPage session={session} />
    </main>,
  );
const card = (name = "Pacientes") => within(screen.getByRole("region", { name }));
const flush = async () => {
  await act(async () => {});
};
const tick = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DATA_IMPORT_POLL_MS);
  });
};
function capture(name: string) {
  if (!process.env.IMPORT_VISUAL_DIR) return;
  mkdirSync(process.env.IMPORT_VISUAL_DIR, { recursive: true });
  writeFileSync(`${process.env.IMPORT_VISUAL_DIR}/${name}.html`, document.body.innerHTML);
}

it("nega sem permissão de rede mesmo tendo permissão na unidade, sem chamar a fachada", () => {
  mount({ ...getMockSession(), networkPermissions: [] });
  expect(screen.getByText("Esta área é do Administrador da rede.")).toBeVisible();
  expect(calls.create).not.toHaveBeenCalled();
  expect(calls.list).not.toHaveBeenCalled();
  capture("forbidden");
});

it("mostra esqueleto, vazio e unidade ativa", async () => {
  let resolve!: (value: C.DataImportList) => void;
  calls.list.mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  mount();
  expect(screen.getAllByLabelText("Carregando importações")).toHaveLength(2);
  capture("loading");
  await act(async () => resolve({ items: [] }));
  expect(screen.getAllByLabelText(/Escolher o arquivo/)).toHaveLength(2);
  const session = getMockSession();
  expect(
    card().getByText(`Os cadastros ficam na unidade ${session.units.find((u) => u.id === session.activeUnitId)!.name}`),
  ).toBeVisible();
  expect(screen.getByRole("region", { name: "Mães como responsáveis legais" })).toBeVisible();
  capture("empty");
});

it.each([
  ["legado.xls", "x", /formato antigo/],
  ["invalido.pdf", "x", /Use um arquivo/],
  ["vazio.csv", "", /arquivo está vazio/],
  ["grande.csv", new Uint8Array(5 * 1024 * 1024 + 1), /até 5 MB/],
])("recusa %s antes da rede", async (name, content, message) => {
  mount();
  const input = await screen.findByLabelText("Escolher o arquivo de pacientes");
  fireEvent.change(input, { target: { files: [new File([content], name)] } });
  fireEvent.click(card().getByRole("button", { name: "Enviar" }));
  expect(card().getByRole("alert")).toHaveTextContent(message);
  expect(calls.upload).not.toHaveBeenCalled();
});

it.each(["patients", "suppliers"] as const)("envia %s pela fachada e anuncia conferência", async (kind) => {
  calls.upload.mockResolvedValue(
    item(kind, { status: "checking", preview: null, can: { confirm: false, cancel: true } }),
  );
  mount();
  const label = C.DATA_IMPORT_KIND_LABELS[kind];
  const file = new File(["massa sintética"], "sintetica.xlsx");
  fireEvent.change(await screen.findByLabelText(`Escolher o arquivo de ${label.toLowerCase()}`), {
    target: { files: [file] },
  });
  fireEvent.click(card(label).getByRole("button", { name: "Enviar" }));
  await flush();
  expect(calls.upload).toHaveBeenCalledWith(kind, file);
  expect(card(label).getByText("Planilha enviada. Conferindo…")).toHaveAttribute("role", "status");
  expect(card(label).getByRole("progressbar")).toBeVisible();
});

it("acompanha checking até ready, para o temporizador e bloqueia outro tipo", async () => {
  vi.useFakeTimers();
  calls.list.mockResolvedValue({
    items: [
      item("patients", {
        status: "checking",
        progress: { processed: 4, total: 20 },
        preview: null,
        can: { confirm: false, cancel: true },
      }),
    ],
  });
  calls.get
    .mockResolvedValueOnce(
      item("patients", {
        status: "checking",
        progress: { processed: 10, total: 20 },
        can: { confirm: false, cancel: true },
      }),
    )
    .mockResolvedValueOnce(item());
  mount();
  await flush();
  expect(card().getByRole("progressbar")).toHaveAttribute("aria-valuenow", "4");
  expect(card().getByRole("progressbar")).toHaveAttribute("aria-valuemax", "20");
  expect(card("Fornecedores").getByLabelText("Escolher o arquivo de fornecedores")).toBeDisabled();
  capture("checking");
  await tick();
  expect(card().getByText("10 de 20 linhas")).toHaveAttribute("role", "status");
  await tick();
  expect(card().getByRole("button", { name: "Cadastrar" })).toBeVisible();
  await tick();
  await tick();
  expect(calls.get).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("limpa temporizador e ignora resposta pendente ao desmontar", async () => {
  vi.useFakeTimers();
  calls.list.mockResolvedValue({ items: [item("patients", { status: "checking" })] });
  let resolve!: (value: C.DataImport) => void;
  calls.get.mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  const view = mount();
  await flush();
  await tick();
  view.unmount();
  await act(async () => resolve(item()));
  await tick();
  expect(calls.get).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("mostra prévia de pacientes com todas as categorias, só motivos positivos e 500 linhas", async () => {
  const current = item("patients", {
    issues: Array.from({ length: 500 }, (_, i) => ({ line: i + 2, reasons: ["adulto_sem_cpf", "email"] })),
    issuesTotal: 730,
  });
  calls.list.mockResolvedValue({ items: [current] });
  mount();
  await screen.findByRole("button", { name: "Cadastrar" });
  for (const label of [
    "Novos",
    "Dos novos: menores",
    "Dos novos: ainda sem CPF",
    "Ligados a um cadastro que já existia",
    "Já importados",
    "CPF de outra pessoa",
    "Fora da carga",
    "Para a recepção conferir",
    "Campos descartados",
  ])
    expect(card().getByText(label)).toBeVisible();
  expect(card().queryByText(C.dataImportReasonLabel("sem_codigo"))).not.toBeInTheDocument();
  expect(card().getByText(C.dataImportReasonLabel("adulto_sem_telefone"))).toBeVisible();
  expect(card().getByText("Mostrando as primeiras 500 de 730 linhas.")).toBeVisible();
  expect(card().getAllByRole("row")).toHaveLength(501);
  expect(card().getByText(/Enviada por Administrador fictício/)).toBeVisible();
  expect(card().getByText(/A prévia vale até/)).toBeVisible();
  fireEvent.click(card().getByRole("button", { name: "Baixar a lista (CSV)" }));
  expect(calls.save).toHaveBeenCalledWith(current);
  expect(issuesCsv(current)).toContain("Adulto sem CPF");
  capture("patients-preview");
});

it("mostra a mais nova de fornecedores, seus totais e motivos", async () => {
  calls.list.mockResolvedValue({
    items: [item("suppliers", { createdAt: "2026-12-01T12:00:00.000Z", fileName: "antiga.xlsx" }), item("suppliers")],
  });
  mount();
  await screen.findByRole("button", { name: "Cadastrar" });
  for (const label of ["Já cadastrados", "Inválidos", "Motivos das linhas inválidas", "Telefone inválido (descartado)"])
    expect(card("Fornecedores").getByText(label)).toBeVisible();
  expect(screen.queryByText("antiga.xlsx")).not.toBeInTheDocument();
  expect(card("Fornecedores").queryByText("Sem razão social")).not.toBeInTheDocument();
  expect(card("Fornecedores").getAllByText("CNPJ inválido")).toHaveLength(2);
  capture("suppliers-preview");
});

it("confirma com efeito explícito, repete a mesma chave após falha e acompanha até done", async () => {
  vi.useFakeTimers();
  calls.list.mockResolvedValue({ items: [item()] });
  calls.confirm
    .mockRejectedValueOnce(new Error("rede indisponível"))
    .mockResolvedValueOnce(item("patients", { status: "running", can: { confirm: false, cancel: false } }));
  calls.get.mockResolvedValueOnce(
    item("patients", { status: "done", result: { ...patients, created: 7 }, can: { confirm: false, cancel: false } }),
  );
  mount();
  await flush();
  fireEvent.click(card().getByRole("button", { name: "Cadastrar" }));
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "Cadastra 8 pacientes novos pelo sistema. O que já existe não muda. Não dá para desfazer pela tela.",
  );
  expect(calls.confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirmar cadastro" }));
  await flush();
  expect(within(screen.getByRole("dialog")).getByRole("alert")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Confirmar cadastro" }));
  await flush();
  expect(calls.confirm.mock.calls[0]).toEqual(calls.confirm.mock.calls[1]);
  expect(calls.confirm.mock.calls[0]![1]).toMatch(/^[0-9a-f-]{36}$/);
  expect(card().getByText(/A carga continua mesmo se fechar/)).toBeVisible();
  capture("running");
  await tick();
  expect(card().getByText("Cadastro concluído.")).toHaveAttribute("role", "status");
  expect(card().getByText("7")).toBeVisible();
  expect(card().getByLabelText("Escolher o arquivo de pacientes")).toBeEnabled();
  await tick();
  expect(calls.get).toHaveBeenCalledTimes(1);
  capture("done");
});

it("devolve foco com Escape e Voltar, gerando outra chave ao abrir uma nova tentativa", async () => {
  calls.list.mockResolvedValue({ items: [item()] });
  calls.confirm.mockRejectedValue(new Error("rede"));
  mount();
  const user = userEvent.setup();
  const trigger = await screen.findByRole("button", { name: "Cadastrar" });
  await user.click(trigger);
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Confirmar cadastro" }));
  await user.click(screen.getByRole("button", { name: "Voltar" }));
  expect(trigger).toHaveFocus();
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Confirmar cadastro" }));
  expect(calls.confirm.mock.calls[0]![1]).not.toBe(calls.confirm.mock.calls[1]![1]);
});

it("limita cadastrar ao autor, permite cancelar com confirmação e retorna ao cartão", async () => {
  calls.list.mockResolvedValue({ items: [item("patients", { can: { confirm: false, cancel: true } })] });
  calls.cancel.mockResolvedValue(item("patients", { status: "canceled", can: { confirm: false, cancel: false } }));
  mount();
  const user = userEvent.setup();
  await screen.findByText("Só quem enviou pode cadastrar.");
  expect(screen.queryByRole("button", { name: "Cadastrar" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Cancelar" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Descarta a planilha. Nada foi cadastrado.");
  expect(calls.cancel).not.toHaveBeenCalled();
  capture("cancel-dialog");
  await user.click(screen.getByRole("button", { name: "Confirmar cancelamento" }));
  expect(calls.cancel).toHaveBeenCalledWith(item().id);
  expect(card().getByText("Cancelada.")).toBeVisible();
  expect(card().getByRole("heading", { name: "Pacientes" })).toHaveFocus();
});

it.each(["failed", "expired", "canceled"] as const)("%s permite novo envio e respeita can.cancel", async (status) => {
  calls.list.mockResolvedValue({
    items: [
      item("suppliers", {
        status,
        result: status === "failed" ? suppliers : null,
        failureType: status === "failed" ? "ApiShutdownError" : null,
        can: { confirm: false, cancel: false },
      }),
    ],
  });
  mount();
  expect(await screen.findByLabelText("Escolher o arquivo de fornecedores")).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Cancelar" })).not.toBeInTheDocument();
  if (status === "failed") {
    expect(screen.getByText("ApiShutdownError")).toBeVisible();
    expect(screen.getByText(/O que já entrou ficou/)).toBeVisible();
    expect(screen.getByRole("region", { name: "Contagens do cadastro: Fornecedores" })).toBeVisible();
  } else
    expect(
      screen.getByText(status === "expired" ? "A prévia venceu sem cadastrar. Envie de novo." : "Cancelada."),
    ).toBeVisible();
  capture(status);
});

it.each([
  ["data_import.real_data_not_ready", undefined, undefined],
  ["data_import.header_invalid", "Faltam as colunas CLICODIGO e CLINOME.", undefined],
  ["data_import.already_open", undefined, undefined],
  ["access.forbidden", undefined, undefined],
  ["validation_failed", undefined, 413],
] as const)("mostra catálogo e detail: %s", async (code, detail, status) => {
  calls.upload.mockRejectedValue(
    new ProblemError(problemFromCode(code, { ...(detail ? { detail } : {}), ...(status ? { status } : {}) })),
  );
  mount();
  fireEvent.change(await screen.findByLabelText("Escolher o arquivo de pacientes"), {
    target: { files: [new File(["sintético"], "massa.csv")] },
  });
  fireEvent.click(card().getByRole("button", { name: "Enviar" }));
  await flush();
  expect(card().getByRole("alert")).toHaveTextContent(C.problemCodeInfo(code).message);
  if (detail) expect(card().getByRole("alert")).toHaveTextContent(detail);
  if (status === 413) expect(card().getByRole("alert")).toHaveTextContent("até 5 MB");
  if (code === "data_import.real_data_not_ready")
    expect(card("Fornecedores").getByLabelText("Escolher o arquivo de fornecedores")).toBeEnabled();
  capture(code.replaceAll(".", "-"));
});

it("permite tentar carregar novamente após erro na lista", async () => {
  calls.list.mockRejectedValueOnce(new Error("rede")).mockResolvedValueOnce({ items: [] });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Tentar carregar novamente" }));
  await flush();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(calls.list).toHaveBeenCalledTimes(2);
});

const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run: (element: Element, options: object) => Promise<{ violations: unknown[] }>;
};
it.each(["light", "dark"])("axe na página e confirmação no tema %s", async (theme) => {
  document.documentElement.classList.toggle("dark", theme === "dark");
  calls.list.mockResolvedValue({ items: [item(), item("suppliers")] });
  const { container } = mount();
  await screen.findAllByRole("button", { name: "Cadastrar" });
  const options = { rules: { "color-contrast": { enabled: false } } };
  expect((await axe.run(container, options)).violations).toEqual([]);
  await userEvent.click(card().getByRole("button", { name: "Cadastrar" }));
  expect((await axe.run(screen.getByRole("dialog"), options)).violations).toEqual([]);
  capture(`confirm-${theme}`);
});

it("reconcilia a prévia vencida ao cadastrar, sem manter uma ação permitida", async () => {
  calls.list.mockResolvedValue({ items: [item()] });
  calls.confirm.mockRejectedValue(new ProblemError(problemFromCode("data_import.not_ready")));
  calls.get.mockResolvedValue(item("patients", { status: "expired", can: { confirm: false, cancel: false } }));
  mount();
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Cadastrar" }));
  await user.click(screen.getByRole("button", { name: "Confirmar cadastro" }));
  expect(screen.getByRole("button", { name: "Confirmar cadastro" })).toBeDisabled();
  expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent(
    C.problemCodeInfo("data_import.not_ready").message,
  );
  await user.click(screen.getByRole("button", { name: "Voltar" }));
  expect(screen.getByText("A prévia venceu sem cadastrar. Envie de novo.")).toBeVisible();
  expect(screen.getByLabelText("Escolher o arquivo de pacientes")).toBeEnabled();
  expect(card().getByRole("heading", { name: "Pacientes" })).toHaveFocus();
});

it("recupera falha transitória no acompanhamento sem pedidos sobrepostos", async () => {
  vi.useFakeTimers();
  calls.list.mockResolvedValue({ items: [item("patients", { status: "checking" })] });
  calls.get.mockRejectedValueOnce(new Error("rede")).mockResolvedValueOnce(item());
  mount();
  await flush();
  await tick();
  expect(card().getByRole("alert")).toBeVisible();
  await tick();
  expect(card().queryByRole("alert")).not.toBeInTheDocument();
  expect(card().getByRole("button", { name: "Cadastrar" })).toBeVisible();
  expect(vi.getTimerCount()).toBe(0);
});

it("404 no acompanhamento libera novo envio após a API perder a importação", async () => {
  vi.useFakeTimers();
  calls.list.mockResolvedValue({ items: [item("patients", { status: "checking" })] });
  calls.get.mockRejectedValue(new ProblemError(problemFromCode("resource.not_found")));
  mount();
  await flush();
  await tick();
  expect(card().getByLabelText("Escolher o arquivo de pacientes")).toBeEnabled();
  await tick();
  expect(calls.get).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("cancelar durante a conferência ignora uma leitura anterior ainda pendente", async () => {
  vi.useFakeTimers();
  calls.list.mockResolvedValue({
    items: [item("patients", { status: "checking", can: { confirm: false, cancel: true } })],
  });
  let resolve!: (value: C.DataImport) => void;
  calls.get.mockReturnValue(
    new Promise((r) => {
      resolve = r;
    }),
  );
  calls.cancel.mockResolvedValue(item("patients", { status: "canceled", can: { confirm: false, cancel: false } }));
  mount();
  await flush();
  await tick();
  fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmar cancelamento" }));
  await flush();
  await act(async () => resolve(item()));
  expect(screen.getByText("Cancelada.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Cadastrar" })).not.toBeInTheDocument();
  await tick();
  expect(calls.get).toHaveBeenCalledTimes(1);
});
