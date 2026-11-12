"use client";
// Erros que escapam de uma rota — inclusive do layout do grupo (app) (ex.: GET /me com a API fora
// do ar ou 429): o error.tsx de um segmento não captura o layout do mesmo segmento.
import { ErrorScreen } from "@/components/shell/error-screen";

export default function RouteError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center p-4 sm:p-6">
      <ErrorScreen error={error} retry={retry} />
    </main>
  );
}
