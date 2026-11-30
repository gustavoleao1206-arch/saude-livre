import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as facade from "@/features/fiscal/data";
import { FiscalDetailPage } from "@/features/fiscal/detail";
import { createFiscalMock, getFiscalStore } from "@/mocks/fiscal/data";
import { installBrowserMocks } from "../browser-mocks";
import { admin, nationalNote, setup } from "./fixtures";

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
const reader = (): C.SessionContext => ({ ...admin(), permissions: ["fiscal.read"], networkPermissions: [] });
function mount(id: string, session = reader()) {
  return render(
    <SessionProvider session={session}>
      <FiscalDetailPage id={id} />
    </SessionProvider>,
  );
}
const formats = [
  { method: "downloadXml", label: "Baixar XML", other: "Baixar DANFSe (PDF)", format: "xml", mime: "application/xml" },
  {
    method: "downloadDanfse",
    label: "Baixar DANFSe (PDF)",
    other: "Baixar XML",
    format: "danfse",
    mime: "application/pdf",
  },
] as const;

it.each([
  ["authorized", "homologation"],
  ["cancelled", "homologation"],
  ["authorized", "production"],
  ["cancelled", "production"],
] as const)("leitor baixa os dois formatos na nota %s em %s", async (status, environment) => {
  const d = await nationalNote();
  const row = getFiscalStore(admin()).documents[0]!;
  row.environment = environment;
  if (status === "cancelled")
    await createFiscalMock(admin()).cancel(d.id, { reason: "Cancelamento fictício de teste" });
  mount(d.id);
  const region = within(await screen.findByRole("region", { name: "Arquivos da nota" }));
  for (const { label } of formats) expect(region.getByRole("button", { name: label })).toBeEnabled();
  if (environment === "homologation") {
    expect(region.getByText("Documento de teste, sem valor fiscal.")).toBeVisible();
    expect(region.getByRole("button", { name: "Baixar XML" })).toHaveAccessibleDescription(
      "Documento de teste, sem valor fiscal.",
    );
  } else expect(region.queryByText("Documento de teste, sem valor fiscal.")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancelar nota" })).not.toBeInTheDocument();
});

it.each([
  ["authorized", "simulated"],
  ["cancelled", "simulated"],
  ["authorized", null],
  ["queued", "homologation"],
  ["processing", "homologation"],
  ["rejected", "homologation"],
] as const)("não oferece arquivos na nota %s em %s", async (status, environment) => {
  const d = await nationalNote();
  Object.assign(getFiscalStore(admin()).documents[0]!, { status, environment });
  mount(d.id);
  await screen.findByText("Tentativas");
  expect(screen.queryByRole("button", { name: /Baixar/ })).not.toBeInTheDocument();
});

it.each(formats)(
  "$label preserva o arquivo da API, fica ocupado e impede cliques concorrentes",
  async ({ method, label, other, mime }) => {
    const d = await nationalNote();
    const api = createFiscalMock(reader());
    let finish!: (file: facade.FiscalFile) => void;
    const download = vi.spyOn(api, method).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const otherDownload = vi.spyOn(api, method === "downloadXml" ? "downloadDanfse" : "downloadXml");
    vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
    const open = vi.spyOn(window, "open");
    mount(d.id);
    const button = await screen.findByRole("button", { name: label });
    button.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "Baixando…" })).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    const second = screen.getByRole("button", { name: other });
    expect(second).toBeDisabled();
    fireEvent.click(button);
    fireEvent.click(second);
    expect(download).toHaveBeenCalledExactlyOnceWith(d.id);
    expect(otherDownload).not.toHaveBeenCalled();
    expect(facade.saveFiscalFile).not.toHaveBeenCalled();
    const file = {
      fileName: "nome-fornecido-pela-api.arquivo",
      blob: new Blob(["CONTEUDO-FICTICIO-DO-ARQUIVO"], { type: mime }),
    };
    await act(async () => finish(file));
    expect(facade.saveFiscalFile).toHaveBeenCalledExactlyOnceWith(file);
    expect(screen.getByRole("button", { name: label })).toBeEnabled();
    expect(second).toBeEnabled();
    expect(open).not.toHaveBeenCalled();
    expect(screen.queryByText(/CONTEUDO-FICTICIO-DO-ARQUIVO/)).not.toBeInTheDocument();
  },
);

it.each(formats)("$label mostra recusas com detalhe e permite tentar novamente", async ({ label, format }) => {
  const d = await nationalNote();
  const db = getFiscalStore(admin());
  mount(d.id);
  const region = within(await screen.findByRole("region", { name: "Arquivos da nota" }));
  for (const [code, message, detail] of [
    [
      "fiscal.document_without_xml",
      "Esta nota ainda não tem o arquivo no emissor nacional. Tente de novo mais tarde.",
      "O ADN ainda não tem esta nota.",
    ],
    [
      "fiscal.provider_unavailable",
      "O emissor nacional está fora do ar agora. Tente de novo em alguns minutos.",
      "Certificado ausente.",
    ],
  ] as const) {
    db.downloadRejections[d.id] = { [format]: { code, detail } };
    await userEvent.click(region.getByRole("button", { name: label }));
    const alert = within(await region.findByRole("alert"));
    expect(alert.getByText(message)).toBeVisible();
    expect(alert.getByText(detail)).toBeVisible();
    expect(region.getByRole("button", { name: label })).toBeEnabled();
  }
  expect(facade.saveFiscalFile).not.toHaveBeenCalled();
  delete db.downloadRejections[d.id];
  await userEvent.click(region.getByRole("button", { name: label }));
  await waitFor(() => expect(facade.saveFiscalFile).toHaveBeenCalledTimes(1));
  expect(region.queryByRole("alert")).not.toBeInTheDocument();
});

it.each([
  "fiscal.document_without_xml",
  "fiscal.provider_unavailable",
  "resource.not_found",
  "internal_error",
] as const)("trata %s sem detalhe", async (code) => {
  const d = await nationalNote();
  const api = createFiscalMock(reader());
  vi.spyOn(api, "downloadXml").mockRejectedValue(new ProblemError(problemFromCode(code)));
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  mount(d.id);
  await userEvent.click(await screen.findByRole("button", { name: "Baixar XML" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    code === "fiscal.document_without_xml"
      ? "Esta nota ainda não tem o arquivo no emissor nacional. Tente de novo mais tarde."
      : code === "fiscal.provider_unavailable"
        ? "O emissor nacional está fora do ar agora. Tente de novo em alguns minutos."
        : C.problemCodeInfo(code).message,
  );
  expect(facade.saveFiscalFile).not.toHaveBeenCalled();
});

it("sem fiscal.read não busca a nota nem oferece downloads", async () => {
  const d = await nationalNote();
  const factory = vi.spyOn(facade, "createFiscalData");
  mount(d.id, { ...reader(), permissions: ["fiscal.write"] });
  expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  expect(factory).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /Baixar/ })).not.toBeInTheDocument();
  expect(facade.saveFiscalFile).not.toHaveBeenCalled();
});

it("leitura local não oferece arquivos de outra unidade; leitura de rede permite", async () => {
  const d = await nationalNote();
  const session = { ...reader(), activeUnitId: admin().units[2]!.id };
  const view = mount(d.id, session);
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: /Baixar/ })).not.toBeInTheDocument();
  view.unmount();
  mount(d.id, { ...session, networkPermissions: ["fiscal.read"] });
  expect(await screen.findByRole("button", { name: "Baixar XML" })).toBeEnabled();
});

it("não salva uma resposta pendente depois de perder acesso à nota", async () => {
  const d = await nationalNote();
  const api = createFiscalMock(reader());
  let finish!: (file: facade.FiscalFile) => void;
  vi.spyOn(api, "downloadXml").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  vi.spyOn(facade, "createFiscalData").mockReturnValue(api);
  const view = mount(d.id);
  await userEvent.click(await screen.findByRole("button", { name: "Baixar XML" }));
  view.rerender(
    <SessionProvider session={{ ...reader(), permissions: [] }}>
      <FiscalDetailPage id={d.id} />
    </SessionProvider>,
  );
  await act(async () => finish({ fileName: "NFSe.xml", blob: new Blob(["fictício"]) }));
  expect(facade.saveFiscalFile).not.toHaveBeenCalled();
});
