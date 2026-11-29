import { selectRecordAction } from "../../../../tests/components/record-action-test-utils";
import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProfileScreen } from "./profile-screen";
import { getMockSession } from "@/mocks/session";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import * as data from "../data";
const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
const session = getMockSession("recepcao");
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));
vi.mock("@/lib/session/session-provider", () => ({ useSession: () => session }));
vi.mock("../data", () => ({
  getProfile: vi.fn(),
  listSessions: vi.fn(),
  listTrustedDevices: vi.fn(),
  changePassword: vi.fn(),
  revokeSession: vi.fn(),
  revokeOtherSessions: vi.fn(),
  revokeTrustedDevice: vi.fn(),
  revokeAllTrustedDevices: vi.fn(),
}));
vi.mock("@/features/auth/components/enrollment-screen", () => ({
  EnrollmentScreen: ({ onComplete }: { onComplete: () => void }) => (
    <button onClick={onComplete}>Concluir cadastro compartilhado</button>
  ),
}));
const sessionItems = [true, false].map((current) => ({
  id: current ? "current" : "other",
  current,
  pendingStep: null,
  userAgent: current ? "Chrome" : "Firefox",
  ipHint: "192.0.x.x",
  createdAt: "2026-11-06T12:00:00Z",
  lastSeenAt: "2026-11-06T12:00:00Z",
  expiresAt: "2026-11-06T16:00:00Z",
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(data.getProfile).mockResolvedValue(session);
  vi.mocked(data.listSessions).mockResolvedValue({ items: sessionItems });
  vi.mocked(data.listTrustedDevices).mockResolvedValue({
    items: [{ ...sessionItems[0]!, lastUsedAt: "2026-11-06T12:00:00Z" }],
  });
});
it("carrega dados somente leitura e reutiliza cadastro opcional", async () => {
  const user = userEvent.setup();
  render(<ProfileScreen />);
  expect(await screen.findByText(session.user.email)).toBeVisible();
  expect(screen.getByText("Recepção")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Ativar MFA" }));
  vi.mocked(data.getProfile).mockResolvedValue({ ...session, user: { ...session.user, mfaEnrolled: true } });
  await user.click(screen.getByRole("button", { name: "Concluir cadastro compartilhado" }));
  expect(await screen.findByText(/Autenticador ativo/)).toBeVisible();
});
it("sessão aguardando o MFA aparece com o aviso e pode ser encerrada (S5)", async () => {
  vi.mocked(data.listSessions).mockResolvedValue({
    items: [
      sessionItems[0]!,
      { ...sessionItems[1]!, id: "pending", userAgent: "Edge", pendingStep: "mfa_required" as const },
    ],
  });
  vi.mocked(data.revokeSession).mockResolvedValue();
  const user = userEvent.setup();
  render(<ProfileScreen />);
  const sessions = await screen.findByRole("region", { name: "Sessões ativas" });
  const pending = within(sessions).getByText(/Aguardando o código do MFA: a senha foi digitada corretamente/);
  expect(pending).toBeVisible();
  expect(within(sessions).getAllByText(/Aguardando/)).toHaveLength(1);
  await selectRecordAction("Excluir", "Ações: Sessão: Edge");
  await user.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  await waitFor(() => expect(data.revokeSession).toHaveBeenCalledWith("pending"));
});
it("trata erro de carga e permite tentar novamente", async () => {
  vi.mocked(data.getProfile).mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")));
  const user = userEvent.setup();
  render(<ProfileScreen />);
  await user.click(await screen.findByRole("button", { name: "Tentar novamente" }));
  expect(await screen.findByText(session.user.email)).toBeVisible();
});
it("troca senha e associa erro da senha atual", async () => {
  vi.mocked(data.changePassword)
    .mockRejectedValueOnce(new ProblemError(problemFromCode("auth.current_password_invalid")))
    .mockResolvedValue();
  const user = userEvent.setup();
  render(<ProfileScreen />);
  await screen.findByText(session.user.email);
  fireEvent.change(screen.getByLabelText("Senha atual"), { target: { value: "AcessoDemo123!" } });
  fireEvent.change(screen.getByLabelText("Nova senha", { exact: true }), {
    target: { value: "Minha frase nova 2026!" },
  });
  fireEvent.change(screen.getByLabelText("Confirme a nova senha"), { target: { value: "Minha frase nova 2026!" } });
  await user.click(screen.getByRole("button", { name: "Alterar senha" }));
  expect(screen.getByLabelText("Senha atual")).toHaveAccessibleDescription("A senha atual não confere.");
  await user.click(screen.getByRole("button", { name: "Alterar senha" }));
  expect(await screen.findByText(/Senha alterada/)).toBeVisible();
  expect(screen.getByLabelText("Senha atual")).toHaveValue("");
});
it.each([
  ["Ações: Sessão: Firefox", "revokeSession", "other"],
  ["Encerrar todas as outras", "revokeOtherSessions", undefined],
  ["Ações: Dispositivo: Chrome", "revokeTrustedDevice", "current"],
  ["Remover todos", "revokeAllTrustedDevices", undefined],
] as const)("exige confirmação de %s, trata erro e permite repetir", async (label, method, id) => {
  vi.mocked(data[method])
    .mockRejectedValueOnce(new ProblemError(problemFromCode("internal_error")))
    .mockResolvedValue();
  const user = userEvent.setup();
  render(<ProfileScreen />);
  await screen.findByText(session.user.email);
  if (id) await selectRecordAction("Excluir", label);
  else await user.click(screen.getByRole("button", { name: label }));
  expect(data[method]).not.toHaveBeenCalled();
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: id ? "Voltar" : "Cancelar" }));
  expect(data[method]).not.toHaveBeenCalled();
  if (id) await selectRecordAction("Excluir", label);
  else await user.click(screen.getByRole("button", { name: label }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: id ? "Confirmar exclusão" : "Confirmar" }),
  );
  expect(within(screen.getByRole("dialog")).getByText(problemFromCode("internal_error").title)).toBeVisible();
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: id ? "Confirmar exclusão" : "Confirmar" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  if (id) expect(data[method]).toHaveBeenLastCalledWith(id);
  else expect(data[method]).toHaveBeenLastCalledWith();
});
it("encerrar sessão atual volta ao login; listas vazias são explícitas", async () => {
  const user = userEvent.setup();
  const { unmount } = render(<ProfileScreen />);
  await screen.findByText(session.user.email);
  await selectRecordAction("Excluir", "Ações: Sessão: Chrome");
  await user.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  expect(replace).toHaveBeenCalledWith("/login");
  unmount();
  vi.mocked(data.listSessions).mockResolvedValue({ items: [] });
  vi.mocked(data.listTrustedDevices).mockResolvedValue({ items: [] });
  render(<ProfileScreen />);
  expect(await screen.findByText("Nenhuma sessão ativa.")).toBeVisible();
  expect(screen.getByText("Nenhum dispositivo confiável.")).toBeVisible();
});
