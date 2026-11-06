import { connection } from "next/server";
import { serverApi } from "@/lib/api/server";

// Página provisória da Fase 0 — será substituída pelo App Shell (tarefa T-0001).
export default async function Home() {
  await connection();
  const { data, error } = await serverApi()
    .GET("/api/v1/health")
    .catch(() => ({ data: undefined, error: true }));
  const apiOk = !error && data?.status === "ok";

  return (
    <main className="flex flex-1 items-center justify-center bg-[#F5F7FA] p-6">
      <section className="w-full max-w-md rounded-xl bg-white p-8 shadow-sm">
        <p className="text-sm font-medium text-[#1E2D5A]/70">Fase 0 — fundação técnica</p>
        <h1 className="mt-1 text-2xl font-semibold text-[#1E2D5A]">SAÚDE LIVRE CRM</h1>
        <p className="mt-4 text-sm text-neutral-700">
          API:{" "}
          <span data-testid="api-status" className="font-medium">
            {apiOk ? "disponível" : "indisponível"}
          </span>
        </p>
      </section>
    </main>
  );
}
