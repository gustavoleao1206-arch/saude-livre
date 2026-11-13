import { expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import * as C from "@sl/contracts";
import { SupplyError } from "@/features/purchases/shared";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
it("mostra o detail abaixo da mensagem do catálogo como texto", () => {
  const detail = "O lote tem saldo em unidades em que você não aprova ajustes: a correção vale para a rede inteira.";
  render(<SupplyError error={new ProblemError(problemFromCode("access.forbidden", { detail }))} />);
  const alert = screen.getByRole("alert");
  const message = within(alert).getByText(C.problemCodeInfo("access.forbidden").message);
  expect(message.nextElementSibling).toHaveTextContent(detail);
});
