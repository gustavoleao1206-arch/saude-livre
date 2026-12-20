// A ficha da vacina (ADR-0060 §2.4 a §2.12): as seis abas, o que cada perfil recebe e o fluxo da informação clínica.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import { getMockSession, type MockProfile } from "@/mocks/session";
import { catalogMockControls, catalogState, createCatalogWorkspaceMock } from "@/mocks/supplies/catalog-workspace";
import { getSuppliesStore, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
import { openCatalog, resetCatalog } from "./support";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
beforeAll(installBrowserMocks);
beforeEach(resetCatalog);

const vaccineId = supplyId(1);
const name = "Influenza sintética";
async function openSheet(section = "", profile: MockProfile = "admin", extra = "") {
  openCatalog(`?ficha=${vaccineId}${section && `&secao=${section}`}${extra}`, { profile });
  return within(await screen.findByRole("dialog", { name }));
}
/** O valor que fica embaixo de um rótulo da ficha. */
const valueOf = (root: HTMLElement, label: string) =>
  within(root).getAllByText(label, { selector: "dt" })[0]!.nextElementSibling;

describe("Geral", () => {
  it("mostra registro, embalagem, conservação e os dados fiscais, com o que falta dito por extenso", async () => {
    const sheet = await openSheet();
    const card = (await sheet.findByRole("heading", { name: "Apresentação sintética 1" })).closest("li")!;
    expect(valueOf(card, "Registro ANVISA")).toHaveTextContent("1.2345.6789.012-0");
    expect(valueOf(card, "GTIN")).toHaveTextContent("7891234567895");
    expect(valueOf(card, "Conservação")).toHaveTextContent("2 a 8 °C");
    expect(valueOf(card, "Embalagem")).toHaveTextContent(/10/);
    expect(valueOf(card, "NCM")).toHaveTextContent(/falta|não informado/i);
  });

  it("escolher uma apresentação limita a ficha a ela", async () => {
    const user = userEvent.setup();
    const sheet = await openSheet();
    await sheet.findByRole("heading", { name: "Apresentação sintética 4" });
    await user.selectOptions(sheet.getByRole("combobox", { name: "Apresentação" }), supplyId(104));
    await waitFor(() => expect(sheet.queryByRole("heading", { name: "Apresentação sintética 1" })).toBeNull());
    expect(window.location.search).toContain(`item=${supplyId(104)}`);
  });

  it("no Atendimento, o cadastro fiscal e o registro interno não chegam ao navegador", async () => {
    const detail = await createCatalogWorkspaceMock(getMockSession("recepcao")).detail(vaccineId, {
      unitId: getMockSession("recepcao").activeUnitId!,
      mode: "attendance",
    });
    expect(detail.record).toBeNull();
    expect(detail.row.management).toBeNull();
    expect(detail.products.every((p) => p.record === null)).toBe(true);
    const sheet = await openSheet("", "recepcao");
    await sheet.findByRole("heading", { name: "Apresentação sintética 1" });
    expect(sheet.queryByText("NCM")).toBeNull();
  });
});

describe("Estoque e Comercial", () => {
  it("as situações das doses da unidade somam a quantidade física", async () => {
    const sheet = await openSheet("estoque");
    const unit = await sheet.findByRole("region", { name: "Ponta Verde" });
    const number = (label: string) => Number(valueOf(unit, label)!.textContent!.replace(/\D/g, ""));
    expect(number("Física")).toBeGreaterThan(0);
    expect(number("Disponível") + number("Reservada") + number("Bloqueada") + number("Vencida")).toBe(number("Física"));
  });

  it("custo e margem só aparecem para quem tem a permissão", async () => {
    const admin = await openSheet("comercial");
    expect((await admin.findAllByText("Custo médio por dose")).length).toBeGreaterThan(0);
  });
  it.each(["recepcao", "caixa"] as const)("a %s vê o preço, sem custo nem margem", async (profile) => {
    const sheet = await openSheet("comercial", profile);
    expect((await sheet.findAllByText(/R\$/)).length).toBeGreaterThan(0);
    expect(sheet.queryByText(/custo|margem/i)).toBeNull();
    const session = getMockSession(profile);
    const data = await createCatalogWorkspaceMock(session).commercial(vaccineId, {
      unitId: session.activeUnitId!,
      mode: "attendance",
    });
    expect(JSON.stringify(data)).not.toMatch(/"averageCost":"|"margin":"/);
  });

  it("o preço fora do ar é dito na aba, e não vira zero", async () => {
    catalogMockControls.failing = ["prices"];
    const sheet = await openSheet("comercial");
    expect((await sheet.findAllByText(/indisponíveis/i)).length).toBeGreaterThan(0);
    expect(sheet.queryByText("R$ 0,00")).toBeNull();
  });
});

describe("Integrações", () => {
  it("diz qual código vale no envio e quando ele vem da vacina", async () => {
    const db = getSuppliesStore(getMockSession("admin"));
    db.vaccines[0]!.sipniCode = "33";
    db.vaccines[0]!.alsoCovers = ["varicella"];
    const sheet = await openSheet("integracoes");
    const codes = await sheet.findByRole("region", { name: "Códigos do envio" });
    expect(valueOf(codes, "SI-PNI da vacina")).toHaveTextContent(/^33 · /);
    expect(valueOf(codes, "Também conta para")).toHaveTextContent(C.VACCINE_CARD_GROUP_LABELS.varicella);
    expect(within(codes).getAllByText("(da vacina)").length).toBeGreaterThan(0);
    const missing = sheet.getByRole("region", { name: "O que falta no cadastro" });
    expect(missing).toHaveTextContent("Apresentação sintética 1");
    expect(within(missing).getAllByRole("button", { name: "Corrigir" }).length).toBeGreaterThan(0);
    expect(sheet.getByText(/Código preenchido não prova envio aceito/)).toBeVisible();
  });
});

describe("Clínica", () => {
  const CONTENT = "Texto sintético para o teste da revisão";
  it("sem ficha publicada, a tela diz que falta e não sugere nada", async () => {
    const sheet = await openSheet("clinica", "recepcao");
    expect(await sheet.findByText("Informação clínica ainda não publicada")).toBeVisible();
    expect(sheet.getAllByText(/Bula ainda não vinculada/).length).toBeGreaterThan(0);
    expect(sheet.queryByRole("button", { name: "Escrever ficha" })).toBeNull();
  });

  it("rascunho, revisão, devolução e publicação, com a fonte e o registro de quem publicou", async () => {
    const user = userEvent.setup();
    const sheet = await openSheet("clinica");
    await user.click(await sheet.findByRole("button", { name: "Escrever ficha" }));
    let dialog = within(await screen.findByRole("dialog", { name: "Nova ficha clínica" }));
    await user.type(dialog.getByLabelText(C.CATALOG_CLINICAL_FIELD_LABELS.indications), CONTENT);
    await user.type(dialog.getByLabelText("Fonte"), "Documento sintético");
    await user.click(dialog.getByRole("button", { name: "Salvar rascunho" }));
    expect(await sheet.findByText(CONTENT)).toBeVisible();

    const step = async (button: string, title: string, confirm: string) => {
      await user.click(await sheet.findByRole("button", { name: button }));
      const asked = within(await screen.findByRole("dialog", { name: title }));
      if (title === "Devolver para ajuste") await user.type(asked.getByLabelText("O que ajustar"), "Falta a edição");
      await user.click(asked.getByRole("button", { name: confirm }));
      return asked;
    };
    const refused = await step("Enviar para revisão", "Enviar para revisão", "Enviar para revisão");
    expect(await refused.findByText(/fonte e da data da fonte/)).toBeVisible();
    await user.keyboard("{Escape}");

    await user.click(await sheet.findByRole("button", { name: "Editar rascunho" }));
    dialog = within(await screen.findByRole("dialog", { name: "Editar rascunho da ficha clínica" }));
    await user.type(dialog.getByLabelText("Data da fonte"), "2026-01-10");
    await user.click(dialog.getByRole("button", { name: "Salvar rascunho" }));
    await waitFor(() => expect(sheet.getByText(/de 10\/01\/2026/)).toBeVisible());

    await step("Enviar para revisão", "Enviar para revisão", "Enviar para revisão");
    await step("Devolver para ajuste", "Devolver para ajuste", "Devolver");
    expect(await sheet.findByText(/Falta a edição/)).toBeVisible();
    await step("Enviar para revisão", "Enviar para revisão", "Enviar para revisão");

    // Sem registro profissional, ninguém publica.
    catalogMockControls.registry = null;
    const blocked = await step("Publicar", "Publicar a ficha clínica", "Publicar");
    expect((await blocked.findAllByRole("alert"))[0]).toBeVisible();
    expect(catalogState(getMockSession("admin")).sheets[0]!.status).toBe("in_review");
    await user.keyboard("{Escape}");
    catalogMockControls.registry = { council: "COREN", number: "123456", uf: "AL" };
    await step("Publicar", "Publicar a ficha clínica", "Publicar");
    expect(await sheet.findByText(/publicada em .* \(COREN 123456\/AL\)/)).toBeVisible();
  });

  it("o rascunho não sai da API no Atendimento", async () => {
    const admin = getMockSession("admin");
    await createCatalogWorkspaceMock(admin).createSheet(
      vaccineId,
      C.CatalogClinicalCreateRequestSchema.parse({ productId: null, indications: CONTENT }),
    );
    const session = getMockSession("recepcao");
    const data = await createCatalogWorkspaceMock(session).clinical(vaccineId, {
      unitId: session.activeUnitId!,
      mode: "attendance",
    });
    expect(JSON.stringify(data)).not.toContain(CONTENT);
    const sheet = await openSheet("clinica", "recepcao");
    expect(await sheet.findByText("Informação clínica ainda não publicada")).toBeVisible();
  });
});

describe("Histórico", () => {
  it("mostra quem mudou, o que mudou e quando, e some para quem não tem auditoria", async () => {
    const user = userEvent.setup();
    const admin = getMockSession("admin");
    const api = createCatalogWorkspaceMock(admin);
    const { row } = await api.detail(vaccineId, { unitId: admin.activeUnitId!, mode: "management" });
    await api.updateAliases(vaccineId, {
      version: row.version,
      aliases: [{ alias: "Gripe sintética", kind: "popular" }],
    });
    const sheet = await openSheet("historico");
    const list = await sheet.findByRole("list");
    expect(list).toHaveTextContent(admin.user.name);
    expect(list).toHaveTextContent("Gripe sintética");
    await user.click(sheet.getByRole("tab", { name: "Geral" }));
    expect(await sheet.findByText("Gripe sintética")).toBeVisible();
  });
  it("o endereço do histórico não abre a aba para quem não pode", async () => {
    const sheet = await openSheet("historico", "gerente");
    expect(await sheet.findByRole("tab", { name: "Geral", selected: true })).toBeVisible();
    expect(sheet.queryByRole("tab", { name: "Histórico" })).toBeNull();
  });
});
