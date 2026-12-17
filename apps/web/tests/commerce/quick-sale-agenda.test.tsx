import { beforeAll, beforeEach, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import type { SessionContext } from "@sl/contracts";
import { SessionProvider } from "@/lib/session/session-provider";
import { makeAppointmentsStore, type AppointmentsStore } from "@/mocks/appointments/data";
import { NewAppointmentPage } from "@/features/appointments/new";
import { ScheduleDose, readShortcut } from "@/features/sales/quick-sale-shortcut";
import { admin, reset } from "./fixtures";
import { installBrowserMocks } from "../browser-mocks";

const state = vi.hoisted(() => ({
  params: new URLSearchParams(),
  db: undefined as AppointmentsStore | undefined,
  get: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => state.params,
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, onNavigate }: { href: string; children: ReactNode; onNavigate?: () => void }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        onNavigate?.();
      }}
    >
      {children}
    </a>
  ),
}));
vi.mock("@/features/appointments/data", async () => {
  const { createAppointmentsMock } = await import("@/mocks/appointments/data");
  return { createAppointmentsData: (session: SessionContext) => createAppointmentsMock(session, state.db) };
});
vi.mock("@/features/patients/data", () => ({
  createPatientsData: () => ({ get: state.get, search: async () => ({ items: [] }) }),
}));
vi.mock("@/features/sales/data", () => ({
  createSalesData: () => ({ entitlements: async () => ({ items: state.db!.entitlements, nextCursor: null }) }),
}));

beforeAll(installBrowserMocks);
beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  reset();
  state.db = makeAppointmentsStore(admin());
  state.params = new URLSearchParams();
});
it("Agendar dose transfere a pessoa somente na memória da aba e revalida o direito na agenda", async () => {
  const session = admin(),
    person = state.db!.patients[0]!,
    dose = state.db!.entitlements[0]!;
  state.get.mockResolvedValue({
    id: person.id,
    displayName: person.name,
    status: "active",
    isPatient: true,
    age: 30,
    isMinor: false,
  });
  const view = render(
    <SessionProvider session={session}>
      <ScheduleDose personId={person.id} entitlementId={dose.id} />
    </SessionProvider>,
  );
  const link = screen.getByRole("link", { name: "Agendar dose" });
  const href = link.getAttribute("href")!;
  expect(href).not.toContain(person.id);
  expect(href).not.toContain("patientId");
  fireEvent.click(link);
  view.unmount();
  state.params = new URL(href, "http://localhost").searchParams;
  expect(readShortcut({ ...session, activeUnitId: "outra" }, "dose:" + dose.id)).toBeUndefined();
  expect(readShortcut({ ...session, user: { ...session.user, id: "outra" } }, "dose:" + dose.id)).toBeUndefined();
  render(
    <SessionProvider session={session}>
      <NewAppointmentPage />
    </SessionProvider>,
  );
  await screen.findByText("Escolha até 10 doses (1/10).");
  expect(state.get).toHaveBeenCalledWith(person.id);
  expect(state.db!.appointments).toHaveLength(0);
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 121000);
  expect(readShortcut(session, "dose:" + dose.id)).toBeUndefined();
});
it("não oferece ação de agenda sem permissão para agendar", () => {
  const session = admin();
  render(
    <SessionProvider
      session={{ ...session, permissions: session.permissions.filter((p) => p !== "appointments.manage") }}
    >
      <ScheduleDose personId="p" entitlementId="e" />
    </SessionProvider>,
  );
  expect(screen.queryByRole("link")).toBeNull();
});
