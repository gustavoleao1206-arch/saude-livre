import { selectRecordAction } from "../components/record-action-test-utils";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import { ApplicationsPage } from "@/features/applications/queue";
import { createPatientsMock } from "@/mocks/patients/data";
import { patientId, patientMockControls } from "@/mocks/patients/store";
import { PatientApplications } from "@/features/applications/history";
import { ProfessionalRegistry } from "@/features/applications/professional-registry";
import { ApplicationFlow, suggestedDose } from "@/features/applications/flow";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { applicationsStore as db, resetApplicationsStore, applicationId } from "@/mocks/applications/store";
import { ApplicationRecord } from "@/features/applications/record";
import { LotPatients } from "@/features/applications/lot-patients";
import { createApplicationsData, processOfficialRecords } from "@/mocks/applications/data";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { installBrowserMocks } from "../browser-mocks";
import { visibleNavigation } from "@/config/navigation";
const calls = vi.hoisted(() => ({
  replace: vi.fn(),
  apply: vi.fn(),
  reverse: vi.fn(),
  options: vi.fn(),
  record: vi.fn(),
  statement: vi.fn(),
  entitlements: vi.fn(),
  patientGet: vi.fn(),
  nextError: undefined as C.ProblemCode | undefined,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: calls.replace }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/features/applications/data", async () => {
  const mock = await import("@/mocks/applications/data");
  return {
    createApplicationsData: (session: C.SessionContext) => {
      const api = mock.createApplicationsData(session);
      return {
        ...api,
        options: async (query: C.ApplicationOptionsQuery) => {
          return calls.options(query) ?? api.options(query);
        },
        record: async (id: string) => {
          calls.record(id);
          return api.record(id);
        },
        reverse: async (id: string, input: C.ApplicationReversalRequest) => {
          calls.reverse(id, input);
          return api.reverse(id, input);
        },
        apply: async (input: C.ApplicationCreateRequest) => {
          calls.apply(input);
          if (calls.nextError) {
            const code = calls.nextError;
            calls.nextError = undefined;
            throw new ProblemError(problemFromCode(code, { detail: "Detalhe específico da API." }));
          }
          return api.apply(input);
        },
      };
    },
  };
});
vi.mock("@/features/packages/data", () => ({
  createPackagesData: () => ({ statement: calls.statement }),
}));
vi.mock("@/features/sales/data", async () => ({
  createSalesData: (session: C.SessionContext) => ({
    entitlements: async (query: C.DoseEntitlementListQuery) => {
      calls.entitlements(query);
      return (await import("@/mocks/applications/data")).entitlements(query, undefined, session);
    },
  }),
}));
// (0.37.0) A aplicação não lê a ficha do paciente: os responsáveis vêm nas opções. Uma leitura aqui é um defeito.
vi.mock("@/features/patients/data", () => ({
  createPatientsData: () => ({
    get: async (id: string) => {
      calls.patientGet(id);
      throw new ProblemError(problemFromCode("access.forbidden"));
    },
  }),
}));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetApplicationsStore();
  vi.clearAllMocks();
  calls.nextError = undefined;
});
const mount = (node: ReactNode, session = getMockSession("admin")) =>
  render(<SessionProvider session={session}>{node}</SessionProvider>);
const next = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Continuar" }));
async function start(user: ReturnType<typeof userEvent.setup>, minor = false) {
  mount(<ApplicationsPage />);
  await user.click(
    await screen.findByRole("button", {
      name: `Aplicar Vacina de demonstração em ${minor ? "Bia Menor Exemplo" : "Ana Exemplo"}`,
    }),
  );
  await screen.findByRole("heading", { name: "1. Pessoa e vacina" });
}
async function screening(user: ReturnType<typeof userEvent.setup>, risk = false) {
  await next(user);
  await user.click(
    within(screen.getByRole("group", { name: "Há impedimento identificado na triagem?" })).getByLabelText("Não"),
  );
  await user.click(
    within(screen.getByRole("group", { name: "Há condição que exige avaliação do profissional?" })).getByLabelText(
      risk ? "Sim" : "Não",
    ),
  );
}
async function finish(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("checkbox", { name: /Conferi o lote/ }));
  await next(user); // lote → dose
  await user.selectOptions(screen.getByLabelText("Local da aplicação"), "left_deltoid");
  await next(user);
  await user.click(screen.getByRole("button", { name: "Registrar aplicação" }));
}
function validInput(index = 0): C.ApplicationCreateRequest {
  return {
    unitId: getMockSession().activeUnitId!,
    entitlementId: db.entitlements[index]!.id,
    lotId: db.lots[0]!.lotId,
    dose: "D1",
    route: "intramuscular",
    site: "left_deltoid",
    screeningVersion: 1,
    screening: db.screening.questions.map((q) => ({ questionId: q.id, answer: "no" })),
  };
}
async function applied() {
  return createApplicationsData(getMockSession()).apply(validInput());
}

describe("Fila e aplicação M08", () => {
  it("lista a unidade, busca apenas nos itens carregados e pagina por cursor", async () => {
    const first = db.entitlements[0]!;
    for (let n = 0; n < 30; n++) db.entitlements.push({ ...first, id: applicationId(200 + n), saleNumber: 200 + n });
    const user = userEvent.setup();
    mount(<ApplicationsPage />);
    await screen.findByText(/30 dose\(s\) encontrada/);
    expect(calls.entitlements).toHaveBeenCalledWith(
      expect.objectContaining({ status: "pending", unitId: getMockSession().activeUnitId }),
    );
    await user.click(screen.getByRole("button", { name: "Carregar mais doses" }));
    await screen.findByText(/32 dose\(s\) encontrada/);
    await user.type(screen.getByLabelText("Buscar por nome na lista carregada"), "Bia");
    expect(screen.getAllByRole("button", { name: /^Aplicar / })).toHaveLength(1);
    expect(calls.entitlements).toHaveBeenCalledTimes(4);
    expect(screen.getByText(/Venda nº 102/)).toBeVisible();
  });
  it("mostra os três grupos na ordem, com selos e busca em todos eles", async () => {
    const user = userEvent.setup();
    mount(<ApplicationsPage />);
    await screen.findByText("Clara Reserva Exemplo");
    expect(screen.getAllByRole("region").map((region) => region.getAttribute("aria-labelledby"))).toEqual([
      "queue-reserved",
      "queue-scheduled",
      "queue-pending",
    ]);
    for (const [group, badge, count] of [
      ["Reservadas", "Reservado", 1],
      ["Agendadas", "Agendado", 1],
      ["Pendentes", "Pendente", 2],
    ] as const) {
      expect(within(screen.getByRole("region", { name: group })).getAllByText(badge)).toHaveLength(count);
    }
    expect(calls.entitlements.mock.calls.map(([q]) => q.status)).toEqual(["reserved", "scheduled", "pending"]);
    for (const name of ["Clara", "Dora", "Ana"]) {
      await user.clear(screen.getByLabelText("Buscar por nome na lista carregada"));
      await user.type(screen.getByLabelText("Buscar por nome na lista carregada"), name);
      expect(screen.getAllByRole("button", { name: /^Aplicar / })).toHaveLength(1);
      expect(screen.getByRole("button", { name: new RegExp(`Aplicar.*${name}`) })).toBeVisible();
    }
  });
  it("pagina cada grupo de forma independente", async () => {
    for (const [i, status] of ["reserved", "scheduled", "pending"].entries()) {
      const first = db.entitlements.find((item) => item.status === status)!;
      for (let n = 0; n < 30; n++) db.entitlements.push({ ...first, id: applicationId(200 + i * 100 + n) });
    }
    const user = userEvent.setup();
    mount(<ApplicationsPage />);
    await screen.findAllByRole("button", { name: "Carregar mais doses" });
    for (const [title, status, count] of [
      ["Reservadas", "reserved", 31],
      ["Agendadas", "scheduled", 31],
      ["Pendentes", "pending", 32],
    ] as const) {
      const group = within(screen.getByRole("region", { name: title }));
      await user.click(group.getByRole("button", { name: "Carregar mais doses" }));
      await waitFor(() => expect(group.getAllByRole("listitem")).toHaveLength(count));
      expect(calls.entitlements).toHaveBeenLastCalledWith(
        expect.objectContaining({ status, cursor: expect.any(String), limit: 30 }),
      );
    }
    expect(calls.entitlements).toHaveBeenCalledTimes(6);
  });
  /** As buscas da dose do link: uma chamada só, pela dose (contratos 0.37.0), sem varrer as páginas da fila. */
  const linkSearches = () => calls.entitlements.mock.calls.filter(([q]) => q.entitlementId).map(([q]) => q);
  it.each([2, 3, 0])("abre o direito do link (índice %s) com uma chamada só e limpa a URL ao fechar", async (index) => {
    const user = userEvent.setup();
    const entitlement = db.entitlements[index]!;
    mount(<ApplicationsPage entitlementId={entitlement.id} />);
    await screen.findByRole("heading", { name: "1. Pessoa e vacina" });
    expect(calls.options).toHaveBeenCalledWith({ unitId: entitlement.soldUnitId, entitlementId: entitlement.id });
    expect(linkSearches()).toEqual([
      { unitId: getMockSession().activeUnitId, entitlementId: entitlement.id, limit: 1 },
    ]);
    // A fila continua listando os três grupos, sem a dose do link (nem a pessoa).
    expect(calls.entitlements.mock.calls.filter(([q]) => !q.entitlementId).map(([q]) => q.status)).toEqual([
      "reserved",
      "scheduled",
      "pending",
    ]);
    expect(calls.entitlements.mock.calls.every(([q]) => q.personId === undefined)).toBe(true);
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(calls.replace).toHaveBeenCalledWith("/aplicacoes");
    await screen.findByText("Clara Reserva Exemplo");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(calls.options).toHaveBeenCalledTimes(1);
  });
  it("abre e aplica a dose agendada vendida em outra unidade do mesmo CNPJ (M10-2), que a fila da unidade não lista", async () => {
    const user = userEvent.setup();
    const session = getMockSession();
    const target = db.entitlements[3]!;
    target.soldUnitId = session.units[1]!.id;
    expect(session.units[1]!.legalEntityId).toBe(session.units[0]!.legalEntityId);
    mount(<ApplicationsPage entitlementId={target.id} />);
    await screen.findByRole("heading", { name: "1. Pessoa e vacina" });
    expect(screen.queryByText("Esta dose não está mais em aberto nesta unidade.")).not.toBeInTheDocument();
    expect(linkSearches()).toEqual([{ unitId: session.activeUnitId, entitlementId: target.id, limit: 1 }]);
    await screening(user);
    await next(user);
    await finish(user);
    expect(await screen.findByRole("heading", { name: "Aplicação registrada" })).toBeVisible();
    expect(calls.apply).toHaveBeenCalledWith(
      expect.objectContaining({ unitId: session.activeUnitId, entitlementId: target.id }),
    );
    expect(target).toMatchObject({ status: "applied", applicationUnitId: session.activeUnitId });
  });
  it("dose desconhecida: uma chamada só e o aviso, com a fila", async () => {
    mount(<ApplicationsPage entitlementId={applicationId(9999)} />);
    const notice = await screen.findByText("Esta dose não está mais em aberto nesta unidade.");
    expect(notice).toHaveAttribute("role", "status");
    expect(linkSearches()).toHaveLength(1);
    expect(screen.getAllByRole("region")).toHaveLength(3);
    expect(calls.options).not.toHaveBeenCalled();
  });
  it.each(["applied", "other-entity"])("avisa quando o direito está indisponível: %s", async (reason) => {
    const target = db.entitlements[2]!;
    if (reason === "applied") target.status = "applied";
    // Outra unidade de outro CNPJ: a dose avulsa não vale aqui (sem a chave da rede).
    else target.soldUnitId = getMockSession().units[2]!.id;
    mount(<ApplicationsPage entitlementId={target.id} />);
    expect(await screen.findByText("Esta dose não está mais em aberto nesta unidade.")).toHaveAttribute(
      "role",
      "status",
    );
    expect(calls.options).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Aplicar.*Ana Exemplo/ })).toBeVisible();
  });
  it("ignora identificador inválido sem fazer busca adicional", async () => {
    mount(<ApplicationsPage entitlementId="invalido" />);
    await screen.findByText("Clara Reserva Exemplo");
    expect(calls.entitlements).toHaveBeenCalledTimes(3);
    expect(calls.options).not.toHaveBeenCalled();
    expect(screen.queryByText("Esta dose não está mais em aberto nesta unidade.")).not.toBeInTheDocument();
  });
  it.each([false, true])("aplica a dose reservada, usando outro lote: %s", async (otherLot) => {
    const user = userEvent.setup();
    const target = db.entitlements[2]!;
    mount(<ApplicationsPage entitlementId={target.id} />);
    await screen.findByRole("heading", { name: "1. Pessoa e vacina" });
    await screening(user);
    await next(user);
    expect(screen.getByLabelText("Lote")).toHaveValue(db.lots[1]!.lotId);
    if (otherLot) {
      await user.selectOptions(screen.getByLabelText("Lote"), db.lots[0]!.lotId);
      await next(user);
      expect(await screen.findByText(/Informe o motivo para usar outro lote/)).toBeVisible();
      expect(calls.apply).not.toHaveBeenCalled();
      await user.type(screen.getByLabelText("Motivo para escolher outro lote"), "Troca de lote sintética.");
    }
    await finish(user);
    expect(await screen.findByRole("heading", { name: "Aplicação registrada" })).toBeVisible();
    expect(target.status).toBe("applied");
    expect(db.reservations[target.id]).toBeUndefined();
    expect(db.lots.map((lot) => lot.availableDoses)).toEqual(otherLot ? [4, 6] : [5, 5]);
    expect(calls.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        entitlementId: target.id,
        lotId: db.lots[otherLot ? 0 : 1]!.lotId,
        ...(otherLot ? { lotReason: "Troca de lote sintética." } : {}),
      }),
    );
    await user.click(screen.getByRole("button", { name: "Concluir" }));
    expect(calls.replace).toHaveBeenCalledWith("/aplicacoes");
    await waitFor(() => expect(screen.queryByRole("button", { name: /Aplicar.*Clara/ })).not.toBeInTheDocument());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("não consulta a fila sem applications.write e mantém menu para leitura ou escrita", () => {
    mount(<ApplicationsPage />, { ...getMockSession(), permissions: ["applications.read"] });
    expect(screen.getByText(/Você não tem permissão para registrar/)).toBeVisible();
    expect(calls.entitlements).not.toHaveBeenCalled();
    for (const permission of ["applications.read", "applications.write"] as const)
      expect(
        visibleNavigation([permission])
          .flatMap((g) => g.items)
          .some((i) => i.id === "applications"),
      ).toBe(true);
  });
  it("bloqueia a resposta de risco blocking e permite corrigi-la", async () => {
    const user = userEvent.setup();
    await start(user);
    await next(user);
    await user.click(
      within(screen.getByRole("group", { name: "Há impedimento identificado na triagem?" })).getByLabelText("Sim"),
    );
    expect(screen.getByRole("button", { name: "Continuar" })).toBeDisabled();
    expect(screen.getByText(/A resposta de risco impede/)).toBeVisible();
    await user.click(
      within(screen.getByRole("group", { name: "Há impedimento identificado na triagem?" })).getByLabelText("Não"),
    );
    expect(screen.getByRole("button", { name: "Continuar" })).toBeEnabled();
    expect(calls.apply).not.toHaveBeenCalled();
  });

  it("identifica o lote reservado primeiro e continua exigindo motivo para escolher outro", async () => {
    const user = userEvent.setup();
    mount(<ApplicationsPage entitlementId={db.entitlements[2]!.id} />);
    await screen.findByRole("heading", { name: "1. Pessoa e vacina" });
    await screening(user);
    await next(user);
    expect(screen.getByLabelText("Lote")).toHaveValue(db.lots[1]!.lotId);
    expect(screen.getByText("Reservado para esta dose", { selector: "span" })).toBeVisible();
    expect(screen.getAllByRole("option")[1]).toHaveTextContent("Reservado para esta dose");
    await user.selectOptions(screen.getByLabelText("Lote"), db.lots[0]!.lotId);
    await next(user);
    expect(await screen.findByText(/Informe o motivo para usar outro lote/)).toBeVisible();
    expect(calls.apply).not.toHaveBeenCalled();
  });
  it("exige motivo de risco, motivo fora do FEFO e registra comprovante com consumo", async () => {
    const user = userEvent.setup();
    await start(user);
    await screening(user, true);
    await next(user);
    expect(await screen.findByText(/Informe o motivo da confirmação/)).toBeVisible();
    await user.type(
      screen.getByLabelText("Motivo para confirmar a aplicação com risco"),
      "Avaliação sintética do profissional.",
    );
    await next(user);
    expect(screen.getByLabelText("Lote")).toHaveValue(db.lots[0]!.lotId);
    await user.selectOptions(screen.getByLabelText("Lote"), db.lots[1]!.lotId);
    await next(user);
    expect(await screen.findByText(/Informe o motivo para usar outro lote/)).toBeVisible();
    await user.type(screen.getByLabelText("Motivo para escolher outro lote"), "Justificativa sintética.");
    await finish(user);
    expect(await screen.findByRole("heading", { name: "Aplicação registrada" })).toBeVisible();
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/COREN 123456\/AL/)).toBeVisible();
    expect(dialog.getByText(/Lote LOTE-TESTE-2 · Validade 20\/02\/2028/)).toBeVisible();
    expect(dialog.getByText(/Deltoide esquerdo/)).toBeVisible();
    expect(db.entitlements[0]!.status).toBe("applied");
    expect(db.lots[1]!.availableDoses).toBe(4);
    expect(db.lots[0]!.availableDoses).toBe(5);
    expect(calls.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        riskConfirmation: "Avaliação sintética do profissional.",
        lotReason: "Justificativa sintética.",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Concluir" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Aplicar.*Ana Exemplo/ })).not.toBeInTheDocument());
  });
  it("exige responsável ativo para menor", async () => {
    const user = userEvent.setup();
    await start(user, true);
    await next(user);
    expect(await screen.findByText("Selecione o responsável presente.")).toBeVisible();
    expect(calls.apply).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText(/Responsável presente/), applicationId(80));
    await screening(user);
    await next(user);
    await finish(user);
    expect(await screen.findByText("Responsável presente: Responsável Exemplo")).toBeVisible();
  });
  it.each([
    ["application.lot_unavailable", "Lote"],
    ["application.entitlement_unavailable", undefined],
    ["package.expired", undefined],
    ["package.unit_not_allowed", undefined],
    ["application.screening_blocked", undefined],
    ["application.registry_required", undefined],
  ] as const)("mostra detail da API: %s", async (code, label) => {
    const user = userEvent.setup();
    await start(user);
    await screening(user);
    await next(user);
    calls.nextError = code;
    await finish(user);
    expect((await screen.findAllByText("Detalhe específico da API.")).length).toBeGreaterThan(0);
    if (label) expect(screen.getByLabelText(label)).toHaveAttribute("aria-invalid", "true");
    expect(db.entitlements[0]!.status).toBe("pending");
  });
  it("recarrega opções e exige nova triagem quando a versão mudou", async () => {
    const user = userEvent.setup();
    await start(user);
    await screening(user);
    await next(user);
    calls.nextError = "application.screening_outdated";
    await finish(user);
    await screen.findByRole("heading", { name: "1. Pessoa e vacina" });
    expect(calls.options).toHaveBeenCalledTimes(2);
    await next(user);
    expect(screen.getAllByRole("radio").every((r) => !(r as HTMLInputElement).checked)).toBe(true);
  });
  it("não avança com triagem incompleta e não grava dados de saúde no navegador", async () => {
    const user = userEvent.setup();
    const storage = vi.spyOn(Storage.prototype, "setItem");
    const url = window.location.href;
    await start(user);
    await next(user);
    await next(user);
    expect(await screen.findByText("Responda a todas as perguntas da triagem.")).toBeVisible();
    expect(screen.getByRole("heading", { name: "2. Triagem" })).toBeVisible();
    expect(calls.apply).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
    expect(window.location.href).toBe(url);
    storage.mockRestore();
  });
  it("requer conferência do frasco e invalida a confirmação anterior quando o lote muda", async () => {
    const user = userEvent.setup();
    await start(user);
    await screening(user);
    await next(user);
    await next(user);
    expect(await screen.findByText(/Confirme o lote e a validade/)).toBeVisible();
    await user.click(screen.getByRole("checkbox", { name: /Conferi o lote/ }));
    await user.selectOptions(screen.getByLabelText("Lote"), db.lots[1]!.lotId);
    expect(screen.getByRole("checkbox", { name: /Conferi o lote/ })).not.toBeChecked();
    await user.type(screen.getByLabelText("Motivo para escolher outro lote"), "Justificativa sintética.");
    await finish(user);
    expect(calls.apply).toHaveBeenCalledWith(
      expect.objectContaining({
        lotId: db.lots[1]!.lotId,
        verifiedLot: { lotNumber: db.lots[1]!.lotNumber, expiresOn: db.lots[1]!.expiresOn },
      }),
    );
  });
  it("sem lotes disponíveis, impede seguir para o registro", async () => {
    db.lots.forEach((lot) => {
      lot.availableDoses = 0;
    });
    const user = userEvent.setup();
    await start(user);
    await screening(user);
    await next(user);
    expect(screen.getByRole("button", { name: "Continuar" })).toBeDisabled();
    expect(screen.getByText(/Se não houver lotes disponíveis/)).toBeVisible();
    expect(calls.apply).not.toHaveBeenCalled();
  });
  it("o Aplicador, sem patients.read, aplica no menor com os responsáveis ativos das opções", async () => {
    const user = userEvent.setup();
    const admin = getMockSession("admin");
    const base = getMockSession("aplicador");
    const session = { ...base, permissions: [...base.permissions, "applications.write" as const] };
    expect(session.permissions).not.toContain("patients.read");
    db.registries[session.user.id] = db.registries[admin.user.id]!;
    // Um vínculo encerrado não aparece.
    db.patients[1]!.guardians.push({ personId: applicationId(81), name: "Responsável Encerrado", active: false });
    mount(<ApplicationsPage />, session);
    await user.click(
      await screen.findByRole("button", { name: "Aplicar Vacina de demonstração em Bia Menor Exemplo" }),
    );
    await screen.findByRole("heading", { name: "1. Pessoa e vacina" });
    const select = screen.getByLabelText(/Responsável presente/);
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Selecione o responsável", "Responsável Exemplo"]);
    await user.selectOptions(select, applicationId(80));
    await screening(user);
    await next(user);
    await finish(user);
    expect(await screen.findByRole("heading", { name: "Aplicação registrada" })).toBeVisible();
    expect(calls.apply).toHaveBeenCalledWith(expect.objectContaining({ guardianId: applicationId(80) }));
    expect(calls.patientGet).not.toHaveBeenCalled();
  });
  it("menor sem responsável ativo: a lista vem vazia e a tela pede a atualização do cadastro", async () => {
    const user = userEvent.setup();
    db.patients[1]!.guardians[0]!.active = false;
    await start(user, true);
    expect(within(screen.getByLabelText(/Responsável presente/)).getAllByRole("option")).toHaveLength(1);
    expect(screen.getByText(/Nenhum responsável com vínculo ativo/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Abrir o cadastro para vincular o responsável" })).toHaveAttribute(
      "href",
      `/pacientes/${db.patients[1]!.personId}`,
    );
    await next(user);
    expect(await screen.findByText("Selecione o responsável presente.")).toBeVisible();
    expect(calls.patientGet).not.toHaveBeenCalled();
  });
  it("adulto: as opções não trazem responsáveis e o registro vai sem responsável", async () => {
    const options = await createApplicationsData(getMockSession()).options({
      unitId: getMockSession().activeUnitId!,
      entitlementId: db.entitlements[0]!.id,
    });
    expect(options.patient).toMatchObject({ isMinor: false, guardians: [] });
    const minor = await createApplicationsData(getMockSession()).options({
      unitId: getMockSession().activeUnitId!,
      entitlementId: db.entitlements[1]!.id,
    });
    expect(minor.patient.guardians).toEqual([{ id: applicationId(80), displayName: "Responsável Exemplo" }]);
    await expect(
      createApplicationsData(getMockSession()).apply({ ...validInput(), guardianId: applicationId(80) }),
    ).rejects.toMatchObject({ code: "validation_failed" });
  });
  it("associa o detail da API ao responsável presente", async () => {
    const user = userEvent.setup();
    await start(user, true);
    await user.selectOptions(screen.getByLabelText(/Responsável presente/), applicationId(80));
    await screening(user);
    await next(user);
    calls.nextError = "application.guardian_required";
    await finish(user);
    await screen.findByRole("heading", { name: "1. Pessoa e vacina" });
    expect(screen.getByLabelText(/Responsável presente/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/Responsável presente/)).toHaveAccessibleDescription("Detalhe específico da API.");
  });
  it("sugere a próxima dose pelo maior número já aplicado", () => {
    expect(suggestedDose([])).toBe("D1");
    expect(
      suggestedDose([
        { dose: "D2", appliedAt: db.now },
        { dose: "D1", appliedAt: db.now },
      ]),
    ).toBe("D3");
  });
});

async function cardPatient(a?: C.VaccineApplication) {
  patientMockControls.latencyMs = 0;
  const p = await createPatientsMock(getMockSession()).get(patientId(1));
  return { ...p, id: a?.patient.personId ?? p.id, displayName: a?.patient.name ?? p.displayName };
}
describe("Cartão e registro profissional", () => {
  it("usa a leitura compartilhada e oculta estorno de quem aplicou", async () => {
    const a = await applied();
    mount(<PatientApplications patient={await cardPatient(a)} />);
    await userEvent.click((await screen.findAllByRole("button", { name: /^Ações:/ }))[0]!);
    expect(await screen.findByText(/Quem registrou esta aplicação não pode/)).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Excluir" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("button", { name: /^Estornar/ })).not.toBeInTheDocument();
    expect(db.recordReads).toEqual([a.patient.personId]);
  });
  it("estorna por outra pessoa, libera o espaço e mantém o histórico", async () => {
    const a = await applied();
    const session = getMockSession();
    session.user = { ...session.user, id: applicationId(300), name: "Outra Pessoa Exemplo" };
    const user = userEvent.setup();
    mount(<PatientApplications patient={await cardPatient(a)} />, session);
    await user.click(await screen.findByRole("button", { name: "Infantil" }));
    const slot = await screen.findByRole("group", { name: "Hepatite B · 1ª dose" });
    expect(within(slot).getByText("LOTE-TESTE-1")).toBeVisible();
    await selectRecordAction("Excluir");
    await user.click(screen.getByRole("button", { name: "Confirmar estorno" }));
    expect(await screen.findByText(/Informe o motivo do estorno/)).toBeVisible();
    await user.type(screen.getByLabelText("Motivo do estorno"), "Correção de registro sintético.");
    await user.click(screen.getByRole("button", { name: "Confirmar estorno" }));
    expect(await screen.findByText("Aplicação estornada")).toBeVisible();
    expect(calls.reverse).toHaveBeenCalledWith(a.id, { reason: "Correção de registro sintético." });
    expect(screen.getByText("Ana Exemplo · Vacina de demonstração").parentElement).toHaveClass("line-through");
    expect(
      within(screen.getByRole("group", { name: "Hepatite B · 1ª dose" })).getByText("sem registro"),
    ).toBeInTheDocument();
    expect(db.lots[0]!.availableDoses).toBe(5);
    expect(db.entitlements[0]!.status).toBe("pending");
    await user.click(screen.getByRole("button", { name: "Imprimir cartão" }));
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    Object.defineProperty(HTMLImageElement.prototype, "decode", {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });
    await user.click(screen.getByRole("button", { name: "Imprimir" }));
    await waitFor(() => expect(print).toHaveBeenCalled());
    expect(document.querySelector(".applications-booklet")).not.toHaveTextContent("Correção de registro sintético.");
    expect(document.body).toHaveClass("applications-printing");
    expect(calls.record).toHaveBeenCalledTimes(2);
  });
  it("remove os dados ao perder a permissão de leitura", async () => {
    const a = await applied();
    const patient = await cardPatient(a);
    const view = mount(<PatientApplications patient={patient} />);
    await screen.findByText(/Vacinador:/);
    view.rerender(
      <SessionProvider session={{ ...getMockSession(), permissions: [], networkPermissions: [] }}>
        <PatientApplications patient={patient} />
      </SessionProvider>,
    );
    expect(screen.queryByText(/Vacinador:/)).not.toBeInTheDocument();
    expect(calls.record).toHaveBeenCalledTimes(1);
  });
  it("sem permissão de leitura, não oferece nem consulta histórico", async () => {
    mount(<PatientApplications patient={await cardPatient()} />, {
      ...getMockSession(),
      permissions: [],
      networkPermissions: [],
    });
    expect(screen.queryByRole("button", { name: "Atualizar" })).not.toBeInTheDocument();
    expect(calls.record).not.toHaveBeenCalled();
  });
  it("teclado navega e Escape fecha o fluxo com retorno de foco", async () => {
    const user = userEvent.setup();
    await start(user);
    const title = screen.getByRole("heading", { name: "1. Pessoa e vacina" });
    expect(title).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Cancelar" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { name: "Aplicações" })).toHaveFocus();
  });
  it("valida, salva e remove registro profissional", async () => {
    const user = userEvent.setup();
    mount(<ProfessionalRegistry userId={applicationId(300)} />);
    await user.click(await screen.findByRole("button", { name: "Salvar registro" }));
    expect(await screen.findByText("Número do registro inválido")).toBeVisible();
    await user.type(screen.getByLabelText("Número do registro"), "987654");
    await user.type(screen.getByLabelText("UF do registro"), "al");
    await user.selectOptions(screen.getByLabelText("Conselho"), "CRM");
    await user.click(screen.getByRole("button", { name: "Salvar registro" }));
    expect(await screen.findByText("Registro profissional salvo.")).toBeVisible();
    expect(db.registries[applicationId(300)]).toEqual({ council: "CRM", number: "987654", uf: "AL", cnsHint: null });
    await user.click(screen.getByRole("button", { name: "Remover registro" }));
    expect(await screen.findByText("Registro profissional removido.")).toBeVisible();
    expect(db.registries[applicationId(300)]).toBeNull();
  });
});

describe("M09: origem, descarte e envio simulado", () => {
  it("o aplicador completa o contexto pendente com justificativa, sem segunda aplicação", async () => {
    const a = await applied();
    mount(<ApplicationRecord application={a} timezone="America/Maceio" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Completar dados da RNDS" }));
    const save = screen.getByRole("button", { name: "Confirmar complementação" });
    expect(save).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("Condição maternal na aplicação"), "1");
    await user.type(screen.getByLabelText("Grupo de atendimento do PNI"), "000210");
    await user.type(screen.getByLabelText(/Motivo da complementação/), "Conferência sintética");
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Completar dados da RNDS" })).not.toBeInTheDocument(),
    );
    expect(db.applications).toHaveLength(1);
    expect(db.applications[0]!.officialRecord).toMatchObject({ status: "pending", contextPending: false });
  });
  it("cria o envio pendente e simula falha, reprocessamento e confirmação sem duplicar aplicação", async () => {
    db.lots[0]!.lotNumber = "RNDSFALHA-EXEMPLO";
    const a = await applied();
    expect(a.officialRecord?.status).toBe("pending");
    processOfficialRecords();
    expect(db.applications[0]!.officialRecord?.status).toBe("error");
    mount(<ApplicationRecord application={db.applications[0]!} timezone="America/Maceio" />);
    expect(screen.getByText("Avulsa")).toBeVisible();
    expect(screen.getByText(/simulated.failure/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Reprocessar" }));
    expect(screen.getByText("O envio volta para a fila. A aplicação não muda.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Confirmar reprocessamento" }));
    await screen.findByText("Aguardando envio");
    expect(screen.queryByRole("button", { name: "Reprocessar" })).not.toBeInTheDocument();
    expect(db.applications).toHaveLength(1);
    processOfficialRecords();
    expect(C.officialRecordLabel(db.applications[0]!.officialRecord!)).toBe("Envio simulado (sem valor oficial)");
    expect(db.applications[0]!.officialRecord?.attempts).toBe(2);
    await expect(createApplicationsData(getMockSession()).retryOfficialRecord(a.id)).rejects.toMatchObject({
      code: "application.official_record_not_retryable",
    });
  });
  it("registro simulado nunca exibe Envio confirmado e mostra identificador, pacote e cancelamento", async () => {
    const a = await applied();
    processOfficialRecords();
    const stored = db.applications[0]!;
    stored.origin = { kind: "package", packageName: "Pacote sintético" };
    const s = getMockSession();
    s.user.id = applicationId(301);
    await createApplicationsData(s).reverse(a.id, { reason: "Descarte de teste", lossReason: "broken" });
    processOfficialRecords();
    mount(<ApplicationRecord application={stored} timezone="America/Maceio" />);
    expect(screen.getByText("Pacote: Pacote sintético")).toBeVisible();
    expect(screen.getByText("Produto descartado")).toBeVisible();
    expect(screen.getByText("Envio simulado (sem valor oficial)")).toBeVisible();
    expect(screen.getByText(/Identificador: SIM-RNDS/)).toBeVisible();
    expect(screen.getByText(/Cancelamento: Envio simulado/)).toBeVisible();
    expect(screen.queryByText("Envio confirmado")).not.toBeInTheDocument();
  });
  it("sem applications.write não oferece reprocessar; aplicação antiga não tem envio", async () => {
    await applied();
    processOfficialRecords(db, "error");
    const s = { ...getMockSession(), permissions: ["applications.read"] as C.PermissionCode[], networkPermissions: [] };
    const view = mount(<ApplicationRecord application={db.applications[0]!} timezone="America/Maceio" />, s);
    expect(screen.queryByRole("button", { name: "Reprocessar" })).not.toBeInTheDocument();
    view.unmount();
    mount(
      <ApplicationRecord application={{ ...db.applications[0]!, officialRecord: null }} timezone="America/Maceio" />,
    );
    expect(screen.getByText("Sem envio oficial")).toBeVisible();
  });
  it("exige motivo da perda com descarte e recupera a dose sem devolver ao lote", async () => {
    const a = await applied();
    const s = getMockSession();
    s.user.id = applicationId(302);
    mount(<PatientApplications patient={await cardPatient(a)} />, s);
    await selectRecordAction("Excluir");
    await userEvent.type(screen.getByLabelText("Motivo do estorno"), "Produto descartado no teste");
    await userEvent.click(screen.getByLabelText("O produto foi descartado (não volta ao estoque)"));
    await userEvent.click(screen.getByRole("button", { name: "Confirmar estorno" }));
    expect(await screen.findByText("Selecione o motivo da perda.")).toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText("Motivo da perda"), "broken");
    await userEvent.click(screen.getByRole("button", { name: "Confirmar estorno" }));
    await screen.findByText("Produto descartado");
    expect(db.lots[0]!.availableDoses).toBe(4);
    expect(db.entitlements[0]!.status).toBe("pending");
    expect(db.applications[0]!.officialRecord?.status).toBe("skipped");
  });
  it("pessoas do lote inclui origem, estornada, link e consulta auditada", async () => {
    const a = await applied();
    const s = getMockSession();
    s.user.id = applicationId(303);
    await createApplicationsData(s).reverse(a.id, { reason: "Correção de teste" });
    mount(<LotPatients lotId={a.lot.id} />);
    expect(await screen.findByRole("link", { name: a.patient.name })).toHaveAttribute(
      "href",
      `/pacientes/${a.patient.personId}`,
    );
    expect(screen.getByText("Esta consulta fica na auditoria.")).toBeVisible();
    expect(screen.getByText("Estornada")).toBeVisible();
    expect(screen.getByText("Avulsa")).toBeVisible();
    expect(db.lotReads).toEqual([a.lot.id]);
  });
  it("fila exibe Coberto pelo pacote e bloqueia dose vencida", async () => {
    db.entitlements[0]!.package = {
      packageId: applicationId(600),
      packageName: "Pacote Exemplo",
      position: 1,
      vaccineDoses: 1,
      listPrice: "100.00",
      allocatedAmount: "80.00",
      dueAt: db.now,
      usableUntil: "2026-10-01",
      expired: true,
    };
    mount(<ApplicationsPage />);
    expect(await screen.findByText("Coberto pelo pacote · Pacote Exemplo")).toBeVisible();
    expect(screen.getByRole("button", { name: /Aplicar.*Ana Exemplo/ })).toBeDisabled();
  });
});

it("dose de outra unidade autorizada avisa onde o lote será baixado e recusa outro CNPJ", async () => {
  const { reset, admin } = await import("../commerce/fixtures");
  const { packageSale } = await import("../packages/fixtures");
  const { getCommerceStore } = await import("@/mocks/commerce/store");
  reset();
  const f = await packageSale();
  const s = admin();
  const target = s.units.find((u) => u.id !== f.sale.unitId && u.legalEntityId === f.sale.legalEntityId)!;
  const other = s.units.find((u) => u.legalEntityId !== f.sale.legalEntityId)!;
  getCommerceStore(s).packages.find((p) => p.id === f.pack.id)!.versions[0]!.units = [target, other];
  const dose = f.doses[0]!;
  db.entitlements[0] = dose;
  db.patients[0]!.personId = dose.beneficiary!.personId;
  db.vaccines[0]!.id = dose.vaccineId;
  const view = mount(<ApplicationFlow entitlement={dose} onClose={() => {}} />, { ...s, activeUnitId: target.id });
  expect(
    await screen.findByText(`Dose vendida em ${f.sale.unitName}: o lote baixado é o desta unidade.`),
  ).toBeVisible();
  expect(screen.getByText(`Coberto pelo pacote · ${f.pack.name}`)).toBeVisible();
  expect(calls.statement).not.toHaveBeenCalled();
  view.unmount();
  const options = await createApplicationsData({ ...s, activeUnitId: target.id }).options({
    unitId: target.id,
    entitlementId: dose.id,
  });
  calls.options.mockResolvedValueOnce(options);
  const restricted = mount(<ApplicationFlow entitlement={dose} onClose={() => {}} />, {
    ...s,
    activeUnitId: target.id,
    units: [target],
  });
  expect(await screen.findByText("Dose vendida em outra unidade: o lote baixado é o desta unidade.")).toBeVisible();
  expect(screen.getByRole("heading", { name: "1. Pessoa e vacina" })).toBeVisible();
  expect(calls.statement).not.toHaveBeenCalled();
  restricted.unmount();
  mount(<ApplicationFlow entitlement={dose} onClose={() => {}} />, { ...s, activeUnitId: other.id });
  expect(await screen.findByText(C.problemCodeInfo("package.unit_not_allowed").message)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Continuar" })).not.toBeInTheDocument();
});

it("sugere o frasco aberto, mostra doses e hora e exige motivo ao escolher outro lote", async () => {
  const session = getMockSession("admin");
  const entitlement = db.entitlements[0]!;
  const options = await createApplicationsData(session).options({
    unitId: session.activeUnitId!,
    entitlementId: entitlement.id,
  });
  options.lots[0]!.openVial = { remainingDoses: 7, expiresAt: "2026-11-13T20:00:00Z" };
  calls.options.mockResolvedValueOnce(options);
  const user = userEvent.setup();
  mount(<ApplicationFlow entitlement={entitlement} onClose={vi.fn()} />, session);
  await screen.findByRole("heading", { name: "1. Pessoa e vacina" });
  await screening(user);
  await next(user);
  const select = screen.getByRole("combobox", { name: "Lote" });
  expect(select).toHaveValue(options.lots[0]!.lotId);
  expect(
    screen.getByRole("option", { name: /Sugerido.*Frasco aberto · restam 7 doses até 17:00/ }),
  ).toBeInTheDocument();
  expect(screen.getByText("Frasco aberto · restam 7 doses até 17:00", { selector: "span" })).toBeVisible();
  await user.selectOptions(select, options.lots[1]!.lotId);
  expect(screen.getByLabelText("Motivo para escolher outro lote")).toBeVisible();
  await next(user);
  expect(screen.getByLabelText("Motivo para escolher outro lote")).toHaveAttribute("aria-invalid", "true");
});
