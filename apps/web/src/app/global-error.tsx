"use client";
// Erro no próprio layout raiz: substitui o documento inteiro (sem os providers do app).
import "./globals.css";
import { ErrorScreen } from "@/components/shell/error-screen";

export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <html lang="pt-BR" className="h-full antialiased">
      <body className="flex min-h-full flex-col items-center justify-center p-4 sm:p-6">
        <title>Erro · SAÚDE LIVRE CRM</title>
        <ErrorScreen error={error} retry={retry} />
      </body>
    </html>
  );
}
