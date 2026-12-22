import { beforeEach, expect, it, vi } from "vitest";
import { getMockSession } from "@/mocks/session";
import { patientId } from "@/mocks/patients/store";
import DetailPage from "@/app/(app)/pacientes/[id]/page";
import EditPage from "@/app/(app)/pacientes/[id]/editar/page";

const navigation = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("next/navigation", () => navigation);
vi.mock("@/lib/session/server", () => ({ requireSession: async () => getMockSession() }));
vi.mock("@/lib/session/session-provider", () => ({ SessionSync: () => null }));
vi.mock("@/features/patients/detail", () => ({ PatientDetailPage: () => null }));
vi.mock("@/features/patients/form", () => ({ PatientFormPage: () => null }));
beforeEach(() => {
  navigation.notFound.mockClear();
});
it.each([DetailPage, EditPage])("rota rejeita id inválido antes de renderizar a tela", async (page) => {
  await expect(
    page({ params: Promise.resolve({ id: "id-invalido" }), searchParams: Promise.resolve({}) }),
  ).rejects.toThrow("NEXT_NOT_FOUND");
  expect(navigation.notFound).toHaveBeenCalledOnce();
});
it.each([DetailPage, EditPage])("rota aceita UUID válido", async (page) => {
  await expect(
    page({ params: Promise.resolve({ id: patientId(1) }), searchParams: Promise.resolve({}) }),
  ).resolves.toBeDefined();
  expect(navigation.notFound).not.toHaveBeenCalled();
});
