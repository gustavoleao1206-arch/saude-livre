"use client";
// Erros de uma página da área logada (ex.: GET /me da própria página falhou numa navegação no
// cliente): a tela de erro aparece dentro do shell, que continua funcionando.
import { ErrorScreen } from "@/components/shell/error-screen";

export default function RouteError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div className="py-8">
      <ErrorScreen error={error} retry={retry} />
    </div>
  );
}
