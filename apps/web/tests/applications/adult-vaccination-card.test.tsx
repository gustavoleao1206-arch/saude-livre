import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { AdultVaccinationCard } from "@/features/applications/adult-vaccination-card";
import { PatientApplications } from "@/features/applications/history";
import { PrintVaccinationCard } from "@/features/applications/vaccination-card";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { createPatientsMock } from "@/mocks/patients/data";
import { patientId, patientMockControls, resetPatientsStore } from "@/mocks/patients/store";
import { applicationsStore as db, resetApplicationsStore } from "@/mocks/applications/store";
import { createApplicationsData } from "@/mocks/applications/data";
import { getSuppliesStore, resetSuppliesStore, suppliesMockControls, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";

const calls = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/features/applications/data", () => ({
  createApplicationsData: (session: C.SessionContext) => {
    const api = createApplicationsData(session);
    return {
      ...api,
      recordExternalDose: (id: string, input: C.ExternalDoseCreateRequest) => {
        calls.create(id, input);
        return api.recordExternalDose(id, input);
      },
    };
  },
}));
vi.mock("@/features/catalog/data", async () => ({
  createCatalogData: (await import("@/mocks/supplies/catalog")).createCatalogMock,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
beforeAll(installBrowserMocks);
beforeEach(() => {
  resetPatientsStore();
  resetApplicationsStore();
  resetSuppliesStore();
  patientMockControls.latencyMs = 0;
  suppliesMockControls.latencyMs = 0;
  calls.create.mockClear();
  vi.useFakeTimers({ toFake: ["Date"] });
  // Na unidade ainda é 05/12, embora em UTC já seja 06/12.
  vi.setSystemTime(new Date("2026-12-06T01:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const patient = () => createPatientsMock(getMockSession()).get(patientId(1));
const mount = (node: ReactNode) =>
  render(
    <StrictMode>
      <SessionProvider session={getMockSession()}>{node}</SessionProvider>
    </StrictMode>,
  );
async function application() {
  return createApplicationsData(getMockSession()).apply({
    unitId: getMockSession().activeUnitId!,
    entitlementId: db.entitlements[0]!.id,
    lotId: db.lots[0]!.lotId,
    dose: "D1",
    route: "intramuscular",
    site: "left_deltoid",
    screeningVersion: 1,
    screening: db.screening.questions.map((q) => ({ questionId: q.id, answer: "no" })),
  });
}
it.each([
  ["2008-12-05", "Adulto"],
  ["1960-01-01", "Adulto"],
  ["2008-12-06", "Infantil"],
  [null, "Infantil"],
])("o nascimento %s abre %s usando a data da unidade; a troca é só local", async (birthDate, expected) => {
  const storage = vi.spyOn(Storage.prototype, "setItem");
  const log = vi.spyOn(console, "log");
  const url = window.location.href;
  mount(<PatientApplications patient={{ ...(await patient()), birthDate }} />);
  const selector = within(await screen.findByRole("group", { name: "Modelo do cartão" }));
  expect(selector.getByRole("button", { name: expected!, pressed: true })).toBeVisible();
  const other = expected === "Adulto" ? "Infantil" : "Adulto";
  await userEvent.setup().click(selector.getByRole("button", { name: other }));
  expect(selector.getByRole("button", { name: other, pressed: true })).toBeVisible();
  expect(screen.getByRole("region", { name: other === "Adulto" ? "Frente" : "Grade 1 do cartão" })).toBeVisible();
  expect(storage).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
  expect(window.location.href).toBe(url);
});
it("capa tem somente nome e nascimento sobre a imagem local", async () => {
  const p = { ...(await patient()), birthDate: "1990-02-15" };
  mount(<AdultVaccinationCard patient={p} items={[]} timezone="America/Maceio" />);
  const cover = within(screen.getByRole("region", { name: "Capa do cartão" }));
  expect(cover.getAllByRole("term").map((term) => term.textContent)).toEqual(["Nome", "Data de nascimento"]);
  expect(cover.getByText(p.displayName)).toBeVisible();
  expect(cover.getByText("15/02/1990")).toBeVisible();
  expect(cover.queryByText(p.cpfHint!)).not.toBeInTheDocument();
  expect(cover.getByAltText("Saúde Livre · Carteira de vacinas · Adulto")).toHaveAttribute(
    "src",
    "/brand/carteira-vacinas-adulto-capa.jpg",
  );
});
it("as grades seguem a ordem, os espaços e as células em branco do impresso", async () => {
  const onAdd = vi.fn();
  mount(<AdultVaccinationCard patient={await patient()} items={[]} timezone="America/Maceio" onAdd={onAdd} />);
  for (const [index, columns] of C.ADULT_VACCINATION_CARD_SIDES.entries()) {
    const side = within(screen.getByRole("region", { name: index === 0 ? "Frente" : "Verso" }));
    expect(side.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(columns.map((c) => c.title));
    side.getAllByRole("table").forEach((table, i) => {
      const column = columns[i]!;
      expect(within(table).getByRole("columnheader")).toHaveAttribute("scope", "col");
      expect(within(table).getAllByRole("cell")).toHaveLength(4);
      expect(within(table).getAllByRole("group")).toHaveLength(column.slots);
      for (const slot of C.adultCardSlots(column)) {
        const group = within(within(table).getByRole("group", { name: `${column.title} · espaço ${slot.position}` }));
        expect(group.getByText("sem registro")).toBeInTheDocument();
        expect(group.getAllByRole("term").map((term) => term.textContent)).toEqual([
          "Data:",
          "Lote:",
          "Unid.:",
          "Ass.:",
        ]);
        expect(
          group.getByRole("button", { name: `Adicionar dose: ${column.title} · espaço ${slot.position}` }),
        ).toBeVisible();
      }
      for (const blank of table.querySelectorAll(".adult-card-blank td")) expect(blank).toBeEmptyDOMElement();
    });
  }
  await userEvent.setup().click(screen.getByRole("button", { name: "Adicionar dose: Pneumo · espaço 2" }));
  expect(onAdd).toHaveBeenCalledExactlyOnceWith(C.adultCardSlotTarget(C.adultCardSlot("adult:pneumo:2")));
  expect(screen.queryByRole("region", { name: "Outras vacinas" })).not.toBeInTheDocument();
});
it("mostra data no fuso da aplicação, lote, unidade, assinatura e vacina na Pneumo e nas Outras", async () => {
  const a = await application();
  a.applied.at = "2026-11-22T01:00:00Z";
  a.vaccine = { ...a.vaccine, cardGroup: "pneumo23", name: "Pneumo 23 sintética" };
  const others = { ...a, id: "outra", vaccine: { ...a.vaccine, cardGroup: null, name: "Vacina sem linha sintética" } };
  mount(<AdultVaccinationCard patient={await patient()} items={[a, others]} timezone="UTC" />);
  const pneumo = within(screen.getByRole("group", { name: "Pneumo · espaço 1" }));
  for (const value of ["21/11/2026", a.lot.number, a.unit.name, `${a.applied.name} · COREN 123456/AL`, a.vaccine.name])
    expect(pneumo.getByText(value)).toBeVisible();
  expect(
    within(screen.getAllByRole("group", { name: "Outras · espaço 1" })[0]!).getByText(others.vaccine.name),
  ).toBeVisible();
  expect(pneumo.queryByRole("button")).not.toBeInTheDocument();
});
it.each(["Clínica sintética", ""])(
  "dose externa usa data civil e Unid. Outro local: %s; sobra vai para Outras vacinas",
  async (placeName) => {
    const p = await patient();
    const external = await createApplicationsData(getMockSession()).recordExternalDose(p.id, {
      vaccineName: "Febre Amarela sintética",
      cardGroup: "yellow_fever",
      dose: "DU",
      appliedOn: "2026-11-20",
      lotNumber: "EXT-123",
      place: "public_network",
      placeName,
      source: "vaccination_card",
    });
    const surplus = { ...external, id: "sobra", appliedOn: "2026-11-21" };
    const voided = {
      ...external,
      id: "anulada",
      vaccine: { ...external.vaccine, name: "Dose anulada sintética" },
      voided: { ...external.recorded, reason: "Correção sintética" },
    };
    mount(<AdultVaccinationCard patient={p} items={[]} externalDoses={[external, surplus, voided]} timezone="UTC" />);
    const slot = within(screen.getByRole("group", { name: "Febre Amarela · espaço 1" }));
    for (const text of [
      "20/11/2026",
      "EXT-123",
      `Outro local · ${placeName || C.EXTERNAL_DOSE_PLACE_LABELS.public_network}`,
    ])
      expect(slot.getByText(text)).toBeVisible();
    expect(slot.getByText("Ass.", { exact: false }).nextElementSibling?.textContent?.trim()).toBe("");
    expect(slot.queryByText(external.vaccine.name)).not.toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Outras vacinas" })).getByText("21/11/2026")).toBeVisible();
    expect(screen.queryByText("Dose anulada sintética")).not.toBeInTheDocument();
  },
);
async function openAdultSlot(name: string) {
  mount(<PatientApplications patient={{ ...(await patient()), birthDate: "1990-02-15" }} />);
  const user = userEvent.setup();
  await user.click((await screen.findAllByRole("button", { name }))[0]!);
  await waitFor(() => expect(screen.getByLabelText("Vacina", { exact: true })).toBeEnabled());
  return user;
}
it("Adicionar Pneumo espaço 2 oferece as duas linhas ativas, sugere D2 e permite a linha fora do catálogo", async () => {
  const catalog = getSuppliesStore(getMockSession());
  const base = catalog.vaccines[0]!;
  catalog.vaccines.push(
    { ...base, id: supplyId(710), name: "Pneumo conjugada sintética", cardGroup: "pneumococcal" },
    { ...base, id: supplyId(711), name: "Pneumo 23 sintética", cardGroup: "pneumo23" },
    { ...base, id: supplyId(712), name: "Pneumo inativa sintética", cardGroup: "pneumo23", status: "inactive" },
  );
  const user = await openAdultSlot("Adicionar dose: Pneumo · espaço 2");
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription("Pneumo");
  expect(screen.getByLabelText("Dose", { exact: true })).toHaveValue("D2");
  const select = screen.getByLabelText("Vacina", { exact: true });
  expect(within(select).getByRole("option", { name: "Pneumo conjugada sintética" })).toBeInTheDocument();
  expect(within(select).getByRole("option", { name: "Pneumo 23 sintética" })).toBeInTheDocument();
  expect(within(select).queryByRole("option", { name: "Pneumo inativa sintética" })).not.toBeInTheDocument();
  expect(within(select).queryByRole("option", { name: "Influenza sintética" })).not.toBeInTheDocument();
  await user.selectOptions(select, "outside");
  expect(screen.getByLabelText("Nome da vacina")).toHaveValue("Pneumo");
  const line = screen.getByLabelText("Linha no cartão");
  expect(
    within(line)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual([C.VACCINE_CARD_GROUP_LABELS.pneumococcal, C.VACCINE_CARD_GROUP_LABELS.pneumo23]);
  await user.selectOptions(line, "pneumo23");
  await user.type(screen.getByLabelText("Data da aplicação"), "2026-11-20");
  await user.click(screen.getByRole("button", { name: "Registrar dose" }));
  await waitFor(() =>
    expect(calls.create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ vaccineId: null, vaccineName: "Pneumo", cardGroup: "pneumo23", dose: "D2" }),
    ),
  );
});
it("Adicionar Outras começa sem nome e envia cardGroup nulo", async () => {
  const user = await openAdultSlot("Adicionar dose: Outras · espaço 1");
  await user.selectOptions(screen.getByLabelText("Vacina", { exact: true }), "outside");
  expect(screen.getByLabelText("Nome da vacina")).toHaveValue("");
  expect(screen.queryByLabelText("Linha no cartão")).not.toBeInTheDocument();
  await user.type(screen.getByLabelText("Nome da vacina"), "Vacina externa sintética");
  await user.type(screen.getByLabelText("Data da aplicação"), "2026-11-20");
  await user.click(screen.getByRole("button", { name: "Registrar dose" }));
  await waitFor(() =>
    expect(calls.create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        vaccineId: null,
        vaccineName: "Vacina externa sintética",
        cardGroup: null,
        dose: "DU",
      }),
    ),
  );
});
it.each(["Adulto", "Infantil"])("a impressão recebe a escolha %s", async (model) => {
  mount(<PatientApplications patient={{ ...(await patient()), birthDate: "1990-02-15" }} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: model }));
  await user.click(screen.getByRole("button", { name: "Imprimir cartão" }));
  const root = within(document.querySelector<HTMLElement>(".applications-booklet")!);
  expect(root.getByLabelText(model === "Adulto" ? "Frente" : "Grade 1 do cartão")).toBeInTheDocument();
  expect(root.queryByRole("button", { hidden: true })).not.toBeInTheDocument();
  if (model === "Adulto") {
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
      "A carteira sai em duas folhas (frente e verso), no tamanho do modelo impresso, no centro da folha A4. Imprima frente e verso e recorte.",
    );
    expect(root.getAllByRole("group", { hidden: true })).toHaveLength(
      C.ADULT_VACCINATION_CARD_SIDES.flat().reduce((total, c) => total + c.slots, 0),
    );
  }
});
it("espera a imagem da capa decodificar antes de imprimir", async () => {
  let ready!: () => void;
  const decode = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        ready = resolve;
      }),
  );
  const original = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "decode");
  Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, value: decode });
  const print = vi.spyOn(window, "print").mockImplementation(() => {});
  try {
    mount(
      <PrintVaccinationCard
        model="adult"
        patient={await patient()}
        items={[]}
        timezone="America/Maceio"
        onClose={vi.fn()}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Imprimir" }));
    expect(decode).toHaveBeenCalledOnce();
    expect(print).not.toHaveBeenCalled();
    ready();
    await waitFor(() => expect(print).toHaveBeenCalledOnce());
  } finally {
    if (original) Object.defineProperty(HTMLImageElement.prototype, "decode", original);
    else Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
  }
});
