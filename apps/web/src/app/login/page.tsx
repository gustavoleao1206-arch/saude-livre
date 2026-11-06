import Link from "next/link";
import { BrandLogo } from "@/components/shell/brand-logo";
import { Button } from "@/components/ui/button";
export default function Login() {
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <div className="surface w-full max-w-md space-y-6 p-8">
        <BrandLogo />
        <h1 className="text-2xl font-semibold">Até logo!</h1>
        <p className="text-sm text-muted-foreground">
          Esta é uma demonstração. O acesso com autenticação estará disponível em uma próxima etapa.
        </p>
        <Button asChild>
          <Link href="/dashboard">Voltar à demonstração</Link>
        </Button>
      </div>
    </main>
  );
}
