import { beforeAll, describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ColumnDef } from "@tanstack/react-table";
import { installBrowserMocks } from "../../../tests/browser-mocks";
import { DataTable } from "./data-table";
type Row = { id: string; name: string; status: string };
const data: Row[] = [
  { id: "1", name: "Carla", status: "Agendado" },
  { id: "2", name: "Ana", status: "Pendente" },
  { id: "3", name: "Bruno", status: "Agendado" },
];
const columns: ColumnDef<Row>[] = [
  { accessorKey: "name", header: "Nome" },
  { accessorKey: "status", header: "Situação", filterFn: "equalsString" },
];
beforeAll(installBrowserMocks);
describe("DataTable", () => {
  it("ordena, busca, filtra e pagina", async () => {
    const user = userEvent.setup();
    render(
      <DataTable
        data={data}
        columns={columns}
        caption="Agenda"
        pageSize={2}
        filter={{ column: "status", label: "Situação", options: ["Agendado", "Pendente"] }}
      />,
    );
    expect(screen.queryByText("Bruno")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Próxima página" }));
    expect(screen.getByText("Bruno")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Página anterior" }));
    await user.click(screen.getByRole("button", { name: "Nome" }));
    expect(within(screen.getAllByRole("row")[1]!).getByText("Ana")).toBeVisible();
    await user.type(screen.getByRole("textbox", { name: "Buscar em Agenda" }), "Carla");
    expect(screen.queryByText("Ana")).not.toBeInTheDocument();
    await user.clear(screen.getByRole("textbox", { name: "Buscar em Agenda" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Situação" }), "Pendente");
    expect(screen.getByText("Ana")).toBeVisible();
    expect(screen.queryByText("Carla")).not.toBeInTheDocument();
  });
  it("seleciona linhas, muda densidade e visibilidade", async () => {
    const user = userEvent.setup();
    render(<DataTable data={data} columns={columns} caption="Agenda" />);
    await user.click(screen.getByRole("checkbox", { name: "Selecionar página" }));
    expect(screen.getByText("3 registro(s) selecionado(s)")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Confortável" }));
    expect(screen.getByRole("button", { name: "Compacta" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Colunas visíveis" }));
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Situação" }));
    expect(screen.queryByRole("columnheader", { name: "Situação" })).not.toBeInTheDocument();
  });
  it("apresenta estados vazio e carregando", () => {
    const { rerender } = render(<DataTable data={[]} columns={columns} caption="Agenda" />);
    expect(screen.getByText("Nenhum resultado encontrado")).toBeVisible();
    rerender(<DataTable data={[]} columns={columns} caption="Agenda" loading />);
    expect(screen.getAllByText("Carregando registros")).toHaveLength(3);
  });
});

it("usa busca neutra por padrão e aceita placeholder e rótulo específicos", () => {
  const { rerender } = render(<DataTable data={data} columns={columns} caption="Agenda" />);
  expect(screen.getByRole("textbox", { name: "Buscar em Agenda" })).toHaveAttribute("placeholder", "Buscar…");
  rerender(
    <DataTable
      data={data}
      columns={columns}
      caption="Agenda"
      search={{ placeholder: "Nome do agendamento", label: "Buscar agendamento" }}
    />,
  );
  expect(screen.getByRole("textbox", { name: "Buscar agendamento" })).toHaveAttribute(
    "placeholder",
    "Nome do agendamento",
  );
});

it("desliga a busca sem manter um filtro invisível e preserva paginação cliente explícita", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<DataTable data={data} columns={columns} caption="Agenda" pageSize={2} />);
  await user.type(screen.getByRole("textbox"), "Carla");
  expect(screen.queryByText("Ana")).not.toBeInTheDocument();
  rerender(
    <DataTable
      data={data}
      columns={columns}
      caption="Agenda"
      search={false}
      pagination={{ mode: "client" }}
      pageSize={2}
    />,
  );
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByText("Ana")).toBeVisible();
  expect(screen.getByText("Página 1 de 2")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(screen.getByText("Bruno")).toBeVisible();
});

it("cursor ignora filtros locais e pageSize e delega navegação sem alterar os dados", async () => {
  const user = userEvent.setup();
  const onNext = vi.fn();
  const onPrevious = vi.fn();
  const props = {
    data,
    columns,
    caption: "Agenda",
    pageSize: 1,
    filter: { column: "status", label: "Situação", options: ["Pendente"] },
  };
  const { rerender } = render(<DataTable {...props} />);
  await user.type(screen.getByRole("textbox"), "Ana");
  await user.selectOptions(screen.getByRole("combobox"), "Pendente");
  rerender(
    <DataTable
      {...props}
      pagination={{ mode: "cursor", hasNext: true, onNext, hasPrevious: true, onPrevious, pageLabel: "Página 2" }}
    />,
  );
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  expect(screen.getAllByRole("row")).toHaveLength(4);
  expect(screen.getByText("3 registro(s) nesta página")).toBeVisible();
  expect(screen.getByText("Página 2")).toHaveAttribute("aria-live", "polite");
  expect(screen.queryByText(/Página .* de/)).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Próxima página" }));
  await user.click(screen.getByRole("button", { name: "Página anterior" }));
  expect(onNext).toHaveBeenCalledTimes(1);
  expect(onPrevious).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole("row")).toHaveLength(4);
});

it("cursor desabilita navegação indisponível, suporta opções omitidas e preserva vazio/carregamento", async () => {
  const user = userEvent.setup();
  const onNext = vi.fn();
  const onPrevious = vi.fn();
  const props = { data: [] as Row[], columns, caption: "Agenda" };
  const { rerender } = render(<DataTable {...props} pagination={{ mode: "cursor", hasNext: false, onNext }} />);
  expect(screen.getByRole("button", { name: "Página anterior" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Próxima página" })).toBeDisabled();
  expect(screen.getByText("Nenhum resultado encontrado")).toBeVisible();
  rerender(<DataTable {...props} pagination={{ mode: "cursor", hasNext: true, onNext, hasPrevious: true }} />);
  expect(screen.getByRole("button", { name: "Página anterior" })).toBeDisabled();
  rerender(
    <DataTable {...props} pagination={{ mode: "cursor", hasNext: true, onNext, hasPrevious: false, onPrevious }} />,
  );
  expect(screen.getByRole("button", { name: "Página anterior" })).toBeDisabled();
  rerender(
    <DataTable
      {...props}
      loading
      pagination={{ mode: "cursor", hasNext: true, onNext, hasPrevious: true, onPrevious }}
    />,
  );
  expect(screen.getByRole("region", { name: "Agenda" })).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("region", { name: "Agenda" })).toHaveAttribute("tabindex", "0");
  expect(screen.getByRole("columnheader", { name: /Nome/ })).toHaveAttribute("scope", "col");
  expect(screen.getAllByText("Carregando registros")).toHaveLength(3);
  await user.click(screen.getByRole("button", { name: "Próxima página" }));
  await user.click(screen.getByRole("button", { name: "Página anterior" }));
  expect(onNext).not.toHaveBeenCalled();
  expect(onPrevious).not.toHaveBeenCalled();
});
