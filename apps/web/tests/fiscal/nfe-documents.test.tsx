import { createRequire } from "node:module";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { NfeDocumentsPage } from "@/features/fiscal/nfe-documents";
import { NfeDocumentPage } from "@/features/fiscal/nfe-document";
import { saveFiscalFile } from "@/features/fiscal/data";
import { createFiscalMock } from "@/mocks/fiscal/data";
import { getNfeStore } from "@/mocks/fiscal/nfe-store";
import { getMockSession } from "@/mocks/session";
import { getStockState } from "@/mocks/supplies/stock-state";
import { installBrowserMocks } from "../browser-mocks";
import { nfe, nfeFile, SUPPLIER } from "../support/nfe";
import { admin, setup } from "./fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/fiscal/entradas",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/fiscal/data", async () => ({
  createFiscalData: (await import("@/mocks/fiscal/data")).createFiscalMock,
  saveFiscalFile: vi.fn(),
}));
const require = createRequire(import.meta.url);
const axe = createRequire(require.resolve("@axe-core/playwright"))("axe-core") as {
  run(node: Element, options: unknown): Promise<{ violations: unknown[] }>;
};
const violations = async (node: Element) =>
  (await axe.run(node, { rules: { "color-contrast": { enabled: false } } })).violations;

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.clearAllMocks();
  setup();
});

const matriz = () => admin().units[0]!;
const outra = () => admin().units.find((u) => u.legalEntityId !== matriz().legalEntityId)!;
const store = (file: File, unitId = matriz().id) => createFiscalMock(admin()).storeNfe(unitId, file);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function mount(node = <NfeDocumentsPage />, session = admin()) {
  return render(<SessionProvider session={session}>{node}</SessionProvider>);
}
const upload = async (...files: File[]) =>
  fireEvent.change(await screen.findByLabelText("Enviar XML"), { target: { files } });
const table = async () => within(await screen.findByRole("region", { name: "Notas de entrada" }));

describe("lista e envio", () => {
  it("sem nota, explica o que fazer; sem fiscal.read, recusa a página", async () => {
    const view = mount();
    expect(await screen.findByText("Nenhuma nota guardada")).toBeVisible();
    expect(await violations(view.container)).toEqual([]);
    view.unmount();
    mount(<NfeDocumentsPage />, getMockSession("aplicador"));
    expect(screen.getByText("Você não tem acesso a esta área")).toBeVisible();
  });

  it("guarda várias notas, cada uma pela unidade do CNPJ dela, e diz o que cada recusa foi", async () => {
    mount();
    await upload(
      nfeFile({ number: 501, recipient: matriz().legalEntityCnpj }),
      nfeFile({ number: 502, recipient: outra().legalEntityCnpj }),
      nfeFile({ number: 503, recipient: "99888777000100" }),
      nfeFile({ number: 504, recipient: matriz().legalEntityCnpj, authorized: false }),
    );
    const results = within(await screen.findByRole("list", { name: "Resultado do envio" }));
    await waitFor(() => expect(results.getAllByRole("listitem")).toHaveLength(4));
    expect(results.getAllByText(/guardada\./)).toHaveLength(2);
    expect(results.getByText(/nota-503\.xml: Esta nota não é do CNPJ da unidade escolhida/)).toBeVisible();
    expect(results.getByText(/nota-504\.xml: O XML não traz a autorização da SEFAZ/)).toBeVisible();
    const rows = await table();
    expect(rows.getByRole("link", { name: "Nota 501" })).toBeVisible();
    expect(rows.getByRole("link", { name: "Nota 502" })).toBeVisible();

    await upload(nfeFile({ number: 501, recipient: matriz().legalEntityCnpj }));
    expect(await screen.findByText(/já estava guardada/)).toBeVisible();
  });

  it("filtra por tipo, situação, mês e número", async () => {
    await store(nfeFile({ number: 601, recipient: matriz().legalEntityCnpj, issuedOn: "2026-11-20" }));
    await store(
      nfeFile({
        number: 602,
        issuer: matriz().legalEntityCnpj,
        recipient: outra().legalEntityCnpj,
        issuedOn: "2026-12-02",
      }),
    );
    mount();
    const shown = async (...numbers: number[]) =>
      waitFor(() =>
        expect(
          screen.getAllByRole("link", { name: /^Nota \d+$/ }).map((link) => Number(link.textContent!.slice(5))),
        ).toEqual(numbers),
      );
    await shown(602, 601);
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "transfer" } });
    await shown(602);
    fireEvent.change(screen.getByLabelText("Tipo"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Mês da emissão"), { target: { value: "2026-11" } });
    await shown(601);
    fireEvent.change(screen.getByLabelText("Mês da emissão"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Número da nota"), { target: { value: "n602" } });
    await shown(602);
    fireEvent.change(screen.getByLabelText("Situação"), { target: { value: "linked" } });
    expect(await screen.findByText("Nenhuma nota encontrada")).toBeVisible();
  });
});

describe("pendências", () => {
  it("mostra o recebimento sem o XML até o arquivo chegar, e a transferência com a nota a ajustar", async () => {
    const [first, second] = getStockState(admin()).receipts;
    getNfeStore(admin()).transferIssues.push({
      transferId: id(1),
      transferNumber: 77,
      fromUnitName: "Matriz fictícia",
      toUnitName: "Filial fictícia",
      issue: {
        id: id(2),
        kind: "lost",
        doses: 1,
        consumables: 2,
        opened: { userId: id(3), name: "Pessoa fictícia", at: "2026-12-10T12:00:00Z" },
        resolved: null,
      },
    });
    mount();
    await userEvent.setup().click(await screen.findByRole("tab", { name: "Pendências (3)" }));
    const receipts = within(screen.getByRole("region", { name: "Recebimentos sem o XML" }));
    expect(receipts.getByRole("link", { name: `Nota ${second!.invoice.number}` })).toHaveAttribute(
      "href",
      `/estoque/recebimentos/${second!.id}`,
    );
    const issues = within(screen.getByRole("region", { name: "Transferências com a nota a ajustar" }));
    expect(issues.getByText("Perda em trânsito: 1 dose e 2 insumos")).toBeVisible();
    expect(issues.getByRole("link", { name: "Transferência 77" })).toHaveAttribute(
      "href",
      `/estoque/transferencias/${id(1)}`,
    );
    await upload(
      nfeFile({
        number: first!.invoice.number,
        accessKey: first!.invoice.accessKey,
        recipient: first!.invoice.recipientCnpj,
      }),
    );
    expect(await screen.findByRole("tab", { name: "Pendências (2)" })).toBeVisible();
  });
});

describe("detalhe", () => {
  it("mostra os impostos de cada item, diz o que a nota não informa e baixa o XML", async () => {
    const stored = await store(nfeFile({ number: 701, recipient: matriz().legalEntityCnpj, taxes: FULL }));
    const view = mount(<NfeDocumentPage id={stored.id} />);
    expect(await screen.findByRole("heading", { name: "Nota 701" })).toBeVisible();
    expect(screen.getByText("Sem entrada no estoque")).toBeVisible();
    expect(screen.getByText(stored.accessKey)).toBeVisible();
    const taxes = within(screen.getByRole("table", { name: "Impostos do item 1" }));
    const row = (name: string) =>
      within(taxes.getByRole("cell", { name }).closest("tr")!)
        .getAllByRole("cell")
        .map((cell) => cell.textContent!.replace(/\u00a0/g, " "));
    expect(row("PIS")).toEqual(["PIS", "01", "R$ 100,00", "1,65%", "R$ 1,65"]);
    expect(taxes.queryByRole("cell", { name: "IPI" })).not.toBeInTheDocument();
    expect(screen.getByText("A nota não informa neste item: ICMS, ICMS-ST, IPI, COFINS.")).toBeVisible();
    expect(row("CBS")).toEqual(["CBS", "000 · classificação 000001", "R$ 100,00", "—", "R$ 0,90"]);
    expect(within(screen.getByRole("table", { name: "Lotes do item 1" })).getByText("LOTE-1")).toBeVisible();
    expect(await violations(view.container)).toEqual([]);

    await userEvent.setup().click(screen.getByRole("button", { name: "Baixar XML" }));
    await waitFor(() =>
      expect(saveFiscalFile).toHaveBeenCalledWith(expect.objectContaining({ fileName: `NFe-${stored.accessKey}.xml` })),
    );
  });

  it("a transferência em viagem esconde valores, itens e o XML de quem ainda vai contar", async () => {
    const stored = await store(
      nfeFile({ number: 702, issuer: matriz().legalEntityCnpj, recipient: outra().legalEntityCnpj }),
    );
    getNfeStore(admin()).notes[0]!.transfer = { id: id(9), unitName: "Filial fictícia", blind: true };
    mount(<NfeDocumentPage id={stored.id} />);
    expect(await screen.findByText(/aparecem depois da contagem no destino/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Baixar XML" })).not.toBeInTheDocument();
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /^Item 1/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Abrir a transferência/ })).toHaveAttribute(
      "href",
      `/estoque/transferencias/${id(9)}`,
    );
  });

  it("nota que não existe mostra o erro da API", async () => {
    mount(<NfeDocumentPage id={id(99)} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(C.problemCodeInfo("resource.not_found").message);
  });
});

const FULL =
  "<PIS><PISAliq><CST>01</CST><vBC>100.00</vBC><pPIS>1.6500</pPIS><vPIS>1.65</vPIS></PISAliq></PIS>" +
  "<IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib><gIBSCBS><vBC>100.00</vBC><vIBS>0.10</vIBS>" +
  "<gCBS><vCBS>0.90</vCBS></gCBS></gIBSCBS></IBSCBS>";

it("o XML sintético é o de um fornecedor fictício", () => {
  expect(C.isValidCnpj(SUPPLIER)).toBe(true);
  expect(nfe({ number: 1, recipient: matriz().legalEntityCnpj })).toContain("<cStat>100</cStat>");
});
