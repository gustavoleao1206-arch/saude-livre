// Os formulários do catálogo novo: só vai o que mudou, cadastro parecido, conflito, saída com alteração, foto e bula.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as C from "@sl/contracts";
import * as catalogData from "@/features/catalog/data";
import { getMockSession } from "@/mocks/session";
import { createCatalogMock } from "@/mocks/supplies/catalog";
import { catalogState } from "@/mocks/supplies/catalog-workspace";
import { getSuppliesStore, supplyId } from "@/mocks/supplies/store";
import { installBrowserMocks } from "../browser-mocks";
import { selectRecordAction } from "../components/record-action-test-utils";
import { openCatalog, resetCatalog } from "./support";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
beforeAll(() => {
  installBrowserMocks();
  URL.createObjectURL = vi.fn(() => "blob:sintetica");
  URL.revokeObjectURL = vi.fn();
});
beforeEach(() => {
  vi.restoreAllMocks();
  resetCatalog();
});

const admin = () => getMockSession("admin");
const db = () => getSuppliesStore(admin());
const dialog = async (name: string) => within(await screen.findByRole("dialog", { name }));
const set = (form: ReturnType<typeof within>, label: string, value: string) =>
  fireEvent.change(form.getByLabelText(label), { target: { value } });
/** Espia as gravações do cadastro, sem mudar o que elas fazem. */
function spyCatalog() {
  const api = createCatalogMock(admin());
  const spies = {
    createVaccine: vi.spyOn(api, "createVaccine"),
    updateVaccine: vi.spyOn(api, "updateVaccine"),
    updateProduct: vi.spyOn(api, "updateProduct"),
  };
  vi.spyOn(catalogData, "createCatalogData").mockReturnValue(api);
  return spies;
}
async function openSheet() {
  openCatalog(`?ficha=${supplyId(1)}`);
  const sheet = await dialog("Influenza sintética");
  await sheet.findByRole("heading", { name: "Apresentação sintética 1" });
  return sheet;
}

describe("vacina", () => {
  it("cadastra, abre a ficha e já oferece a primeira apresentação com a vacina escolhida", async () => {
    const user = userEvent.setup();
    openCatalog();
    await user.click(await screen.findByRole("button", { name: "Nova vacina" }));
    const form = await dialog("Nova vacina");
    await user.click(form.getByRole("button", { name: "Cadastrar vacina" }));
    expect(form.getByLabelText("Nome da vacina *")).toHaveAttribute("aria-invalid", "true");
    set(form, "Nome da vacina *", "Vacina sintética nova");
    set(form, "Tipo de imunizante", "monoclonal_antibody");
    await user.click(form.getByRole("button", { name: "Cadastrar vacina" }));
    const sheet = await dialog("Vacina sintética nova");
    expect(await sheet.findByText("Nenhuma apresentação cadastrada")).toBeVisible();
    const saved = db().vaccines.find((v) => v.name === "Vacina sintética nova")!;
    expect(saved.immunizerType).toBe("monoclonal_antibody");
    await user.click(sheet.getByRole("button", { name: "Nova apresentação" }));
    const product = await dialog("Nova apresentação");
    expect(await product.findByLabelText("Vacina *")).toHaveValue(saved.id);
    expect(product.getByLabelText("Vacina *")).toBeDisabled();
  });

  it("editar manda só o que mudou, com a versão lida", async () => {
    const user = userEvent.setup();
    const spies = spyCatalog();
    await openSheet();
    await selectRecordAction("Alterar", "Ações: Influenza sintética");
    const form = await dialog("Editar vacina");
    const label = await form.findByLabelText("Nome da vacina *");
    await user.click(form.getByRole("button", { name: "Salvar alterações" }));
    expect(await form.findByText("Nenhuma alteração para salvar")).toBeVisible();
    expect(spies.updateVaccine).not.toHaveBeenCalled();
    await user.type(label, " 2027");
    await user.click(form.getByRole("button", { name: "Salvar alterações" }));
    await screen.findByText("Vacina atualizada.");
    expect(spies.updateVaccine).toHaveBeenCalledExactlyOnceWith(supplyId(1), {
      name: "Influenza sintética 2027",
      version: 1,
    });
  });

  it("uma linha do cartão sai de “Também conta para” quando vira a principal", async () => {
    const user = userEvent.setup();
    db().vaccines[0]!.alsoCovers = ["varicella"];
    await openSheet();
    await selectRecordAction("Alterar", "Ações: Influenza sintética");
    const form = await dialog("Editar vacina");
    const group = await form.findByLabelText(/^Linha (no|do) cartão/);
    await user.selectOptions(group, "varicella");
    await user.click(form.getByRole("button", { name: "Salvar alterações" }));
    await screen.findByText("Vacina atualizada.");
    expect(db().vaccines[0]).toMatchObject({ cardGroup: "varicella", alsoCovers: [] });
  });

  it("outra pessoa mudou antes: avisa, não grava por cima e recarrega", async () => {
    const user = userEvent.setup();
    await openSheet();
    await selectRecordAction("Alterar", "Ações: Influenza sintética");
    const form = await dialog("Editar vacina");
    await user.type(await form.findByLabelText("Nome da vacina *"), " minha");
    Object.assign(db().vaccines[0]!, { name: "Nome da outra pessoa", version: 2 });
    await user.click(form.getByRole("button", { name: "Salvar alterações" }));
    expect(await form.findByText(/foi alterado por outra pessoa/)).toBeVisible();
    expect(db().vaccines[0]!.name).toBe("Nome da outra pessoa");
    // Recarregar perde o que foi digitado: a tela pergunta antes.
    await user.click(form.getByRole("button", { name: /Recarregar/ }));
    await user.click(await screen.findByRole("button", { name: "Continuar editando" }));
    expect(form.getByLabelText("Nome da vacina *")).toHaveValue("Influenza sintética minha");
    await user.click(form.getByRole("button", { name: /Recarregar/ }));
    await user.click(await screen.findByRole("button", { name: "Descartar alterações" }));
    await waitFor(() => expect(form.getByLabelText("Nome da vacina *")).toHaveValue("Nome da outra pessoa"));
  });

  it("avisa do cadastro parecido, sem bloquear, e abre o que já existe", async () => {
    const user = userEvent.setup();
    openCatalog();
    await user.click(await screen.findByRole("button", { name: "Nova vacina" }));
    const form = await dialog("Nova vacina");
    set(form, "Nome da vacina *", "influenza SINTETICA");
    expect(await form.findByText("Já existe cadastro parecido. Confira antes de salvar.")).toBeVisible();
    expect(form.getByRole("button", { name: "Cadastrar vacina" })).toBeEnabled();
    await user.click(form.getByRole("button", { name: "Abrir este cadastro" }));
    await user.click(await screen.findByRole("button", { name: "Descartar alterações" }));
    expect(await screen.findByRole("dialog", { name: "Influenza sintética" })).toBeVisible();
  });

  it("fechar com alteração pede a decisão; sem alteração, fecha", async () => {
    const user = userEvent.setup();
    openCatalog();
    const open = async () => {
      await user.click(await screen.findByRole("button", { name: "Nova vacina" }));
      return dialog("Nova vacina");
    };
    await open();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const form = await open();
    set(form, "Nome da vacina *", "Não quero perder");
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Continuar editando" }));
    expect(form.getByLabelText("Nome da vacina *")).toHaveValue("Não quero perder");
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Descartar alterações" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("apresentação", () => {
  it("em uso, trava doses, frascos e conservação, e o resto continua editável", async () => {
    const user = userEvent.setup();
    const spies = spyCatalog();
    await openSheet();
    await selectRecordAction("Alterar", "Ações: Apresentação sintética 1");
    const form = await dialog("Editar apresentação");
    expect(await form.findByLabelText("Doses por frasco *")).toBeDisabled();
    expect(form.getByLabelText("Frascos por embalagem *")).toBeDisabled();
    expect(form.getByLabelText("Conservação mínima (°C) *")).toBeDisabled();
    set(form, "Nome comercial *", "Nome comercial corrigido");
    await user.click(form.getByRole("button", { name: "Salvar alterações" }));
    await screen.findByText("Apresentação atualizada.");
    expect(spies.updateProduct).toHaveBeenCalledExactlyOnceWith(supplyId(101), {
      tradeName: "Nome comercial corrigido",
      version: 1,
    });
  });

  it("GTIN repetido volta como erro no campo", async () => {
    const user = userEvent.setup();
    const sheet = await openSheet();
    await user.click(sheet.getByRole("button", { name: "Nova apresentação" }));
    const form = await dialog("Nova apresentação");
    set(form, "Nome comercial *", "Outra marca sintética");
    set(form, "Fabricante *", "Laboratório Exemplo 9");
    set(form, "Registro ANVISA *", "9876543210123");
    set(form, "GTIN", "7891234567895");
    await user.click(form.getByRole("button", { name: "Cadastrar apresentação" }));
    await waitFor(() => expect(form.getByLabelText("GTIN")).toHaveAttribute("aria-invalid", "true"));
    expect(db().products).toHaveLength(6);
  });
});

describe("nomes, foto e bula", () => {
  it("inclui nome alternativo e ele passa a valer na busca", async () => {
    const user = userEvent.setup();
    const sheet = await openSheet();
    await user.click(sheet.getByRole("button", { name: "Editar nomes" }));
    const form = await dialog("Nomes alternativos");
    await user.click(form.getByRole("button", { name: "Incluir nome" }));
    set(form, "Nome 1", "Gripe sintética");
    await user.click(form.getByRole("button", { name: "Salvar" }));
    expect(await sheet.findByText("Gripe sintética")).toBeVisible();
    await user.keyboard("{Escape}");
    await user.type(screen.getByRole("searchbox", { name: "Buscar no catálogo" }), "gripe sint{Enter}");
    await waitFor(() => expect(document.querySelector("[data-catalog-count]")).toHaveTextContent("1 vacina"));
  });

  it("a foto recusa tipo e tamanho errados e exige a autorização de uso", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const sheet = await openSheet();
    await user.click(sheet.getAllByRole("button", { name: "Incluir foto" })[0]!);
    const form = await dialog("Foto da apresentação");
    const input = form.getByLabelText("Arquivo da foto");
    const save = form.getByRole("button", { name: "Salvar a foto" });
    await user.upload(input, new File(["x"], "a.svg", { type: "image/svg+xml" }));
    expect(form.getByRole("alert")).toHaveTextContent("PNG, JPEG ou WebP");
    expect(save).toBeDisabled();
    await user.upload(input, new File([new Uint8Array(C.CATALOG_IMAGE_MAX_BYTES + 1)], "b.png", { type: "image/png" }));
    expect(form.getByRole("alert")).toHaveTextContent("500 KB");
    await user.upload(input, new File(["x"], "c.png", { type: "image/png" }));
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(form.getByLabelText("Autorização de uso *")).toHaveAttribute("aria-invalid", "true"));
    expect(catalogState(admin()).images).toEqual({});
  });

  it("outra pessoa trocou a foto ou a bula antes: avisa e não grava por cima", async () => {
    const user = userEvent.setup();
    const state = catalogState(admin());
    const at = (iso: string) => ({ userId: supplyId(900), name: "Outra pessoa", at: iso });
    state.images[supplyId(101)] = { url: "data:,", rights: "own", updated: at("2026-01-01T10:00:00.000Z") };
    state.leaflets[supplyId(101)] = {
      url: "https://exemplo.test/a",
      edition: null,
      documentDate: null,
      verified: at("2026-01-01T10:00:00.000Z"),
    };
    const sheet = await openSheet();
    const changed = at("2026-01-02T10:00:00.000Z");
    state.images[supplyId(101)] = { ...state.images[supplyId(101)]!, updated: changed };
    state.leaflets[supplyId(101)] = {
      ...state.leaflets[supplyId(101)]!,
      url: "https://exemplo.test/b",
      verified: changed,
    };

    await user.click(sheet.getByRole("button", { name: "Trocar foto" }));
    let form = await dialog("Foto da apresentação");
    // A autorização da foto anterior não vale para a nova.
    expect(form.getByLabelText("Autorização de uso *")).toHaveValue("");
    await user.upload(form.getByLabelText("Arquivo da foto"), new File(["x"], "c.png", { type: "image/png" }));
    await user.selectOptions(form.getByLabelText("Autorização de uso *"), "own");
    await user.click(form.getByRole("button", { name: "Salvar a foto" }));
    expect(await form.findByText(/foi alterado por outra pessoa/)).toBeVisible();
    expect(state.images[supplyId(101)]!.updated.name).toBe("Outra pessoa");
    await user.click(form.getByRole("button", { name: /Recarregar/ }));
    await user.click(await screen.findByRole("button", { name: "Descartar alterações" }));

    // A ficha recarregou: agora a pessoa viu a foto que vale e pode trocar.
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Foto da apresentação" })).toBeNull());
    await user.click(await sheet.findByRole("button", { name: "Trocar foto" }));
    form = await dialog("Foto da apresentação");
    await user.upload(form.getByLabelText("Arquivo da foto"), new File(["x"], "c.png", { type: "image/png" }));
    await user.selectOptions(form.getByLabelText("Autorização de uso *"), "own");
    await waitFor(async () => {
      await user.click(form.getByRole("button", { name: "Salvar a foto" }));
      expect(state.images[supplyId(101)]!.updated.name).toBe(admin().user.name);
    });

    const late = { ...state.leaflets[supplyId(101)]!, verified: at("2026-01-03T10:00:00.000Z") };
    await user.click(sheet.getByRole("tab", { name: "Clínica" }));
    state.leaflets[supplyId(101)] = late;
    await user.click(await sheet.findByRole("button", { name: "Tirar" }));
    await user.click(await screen.findByRole("button", { name: "Confirmar exclusão" }));
    expect(await screen.findByText(/foi alterado por outra pessoa/)).toBeVisible();
    expect(state.leaflets[supplyId(101)]).toEqual(late);
  });

  it("trocar o link da bula desfaz a confirmação, e a data não pode ser futura", async () => {
    const user = userEvent.setup();
    const sheet = await openSheet();
    await user.click(sheet.getByRole("tab", { name: "Clínica" }));
    await user.click((await sheet.findAllByRole("button", { name: "Vincular a bula" }))[0]!);
    const form = await dialog("Bula da apresentação");
    set(form, "Link da bula *", "https://exemplo.test/bula");
    await user.click(form.getByRole("checkbox"));
    expect(form.getByRole("checkbox")).toBeChecked();
    set(form, "Link da bula *", "https://exemplo.test/outra");
    await waitFor(() => expect(form.getByRole("checkbox")).not.toBeChecked());
    await user.click(form.getByRole("checkbox"));
    set(form, "Data do documento", "2999-01-01");
    await user.click(form.getByRole("button", { name: "Salvar a bula" }));
    await waitFor(() => expect(form.getByLabelText("Data do documento")).toHaveAttribute("aria-invalid", "true"));
    expect(catalogState(admin()).leaflets).toEqual({});
  });

  it("a bula só aceita link https e a confirmação de quem conferiu", async () => {
    const user = userEvent.setup();
    const sheet = await openSheet();
    await user.click(sheet.getByRole("tab", { name: "Clínica" }));
    await user.click((await sheet.findAllByRole("button", { name: "Vincular a bula" }))[0]!);
    const form = await dialog("Bula da apresentação");
    set(form, "Link da bula *", "http://exemplo.test/bula");
    const save = form.getByRole("button", { name: "Salvar a bula" });
    await user.click(save);
    await waitFor(() => expect(form.getByLabelText("Link da bula *")).toHaveAttribute("aria-invalid", "true"));
    set(form, "Link da bula *", "https://exemplo.test/bula");
    await user.click(save);
    expect(catalogState(admin()).leaflets).toEqual({});
    await user.click(form.getByRole("checkbox"));
    await user.click(save);
    expect(await sheet.findByRole("link", { name: /Abrir a bula/ })).toHaveAttribute("rel", "noopener noreferrer");
  });
});
