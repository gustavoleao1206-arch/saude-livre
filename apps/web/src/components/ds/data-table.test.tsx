import { beforeAll, describe, it, expect } from "vitest";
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
