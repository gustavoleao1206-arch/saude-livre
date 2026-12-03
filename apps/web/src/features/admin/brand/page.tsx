"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { UpdateBrandSettingsRequestSchema, type BrandSettings } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NetworkBrand } from "@/components/shell/network-brand";
import { problemMessage } from "@/lib/api/problem";
import { brandLogoProblem } from "../saas-data";
import { LoadState, useLoad } from "../components/shared";
import { SaasPage, useSaas, number } from "./shared";
export function BrandPage() {
  return (
    <SaasPage title="Marca da rede" permission="admin.settings.manage">
      <BrandContent />
    </SaasPage>
  );
}
function BrandContent() {
  const api = useSaas();
  const result = useLoad(api.brand);
  // Salvar atualiza a sessão (router.refresh) e a marca é lida de novo: o editor continua na tela enquanto isso, e a
  // mensagem de sucesso fica fora dele. A chave é só a rede: o editor já se atualiza com a resposta de cada ação, e
  // remontá-lo quando a leitura nova chega apagaria o que a pessoa digitou nesse meio-tempo.
  const [saved, setSaved] = useState("");
  return (
    <>
      <LoadState loading={result.loading && !result.data} error={result.error} retry={result.refresh} />
      <p role="status" className="text-sm">
        {saved}
      </p>
      {!result.error && result.data && (
        <BrandEditor key={result.data.tenantName} initial={result.data} setSaved={setSaved} />
      )}
    </>
  );
}
function BrandEditor({ initial, setSaved }: { initial: BrandSettings; setSaved: (message: string) => void }) {
  const api = useSaas();
  const router = useRouter();
  const [settings, setSettings] = useState(initial);
  const [name, setName] = useState(initial.displayName ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function change(action: () => Promise<BrandSettings>) {
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const next = await action();
      setSettings(next);
      setName(next.displayName ?? "");
      setSaved("Marca atualizada.");
      router.refresh();
    } catch (cause) {
      setError(problemMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-6">
      <section className="surface min-w-0 space-y-5 p-5" aria-label="Identidade da rede">
        <NetworkBrand
          brand={{ name: settings.displayName ?? settings.tenantName, logoUrl: settings.logo?.url ?? null }}
        />
        <form
          method="post"
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const parsed = UpdateBrandSettingsRequestSchema.safeParse({ displayName: name.trim() || null });
            if (!parsed.success) {
              setSaved("");
              setError(parsed.error.issues[0]!.message);
              return;
            }
            void change(() => api.updateBrand(parsed.data));
          }}
        >
          <label className="block space-y-2 text-sm">
            <span>Nome de exibição</span>
            <Input
              value={name}
              disabled={busy}
              maxLength={60}
              aria-describedby="brand-name-help"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <p id="brand-name-help" className="break-words text-sm text-muted-foreground">
            De 2 a 60 caracteres. Deixe vazio para usar o nome da rede: {settings.tenantName}.
          </p>
          <Button type="submit" loading={busy}>
            Salvar nome
          </Button>
        </form>
        <div className="space-y-3 border-t pt-5">
          <h2 className="font-semibold">Logotipo</h2>
          <p className="text-sm text-muted-foreground">PNG, JPEG ou WebP, até 200 KB. Lados de 16 a 4.096 pixels.</p>
          {settings.logo && (
            <>
              <p className="text-sm">
                {number(settings.logo.size)} bytes · {number(settings.logo.width)} × {number(settings.logo.height)}{" "}
                pixels
              </p>
              <p className="break-all font-mono text-xs">SHA-256: {settings.logo.sha256}</p>
            </>
          )}
          <label className="block space-y-2 text-sm">
            <span>{settings.logo ? "Trocar" : "Enviar logotipo"}</span>
            <Input
              className="max-w-full"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                const problem = brandLogoProblem(file);
                if (problem) {
                  setSaved("");
                  setError(problem);
                  return;
                }
                void change(() => api.uploadLogo(file));
              }}
            />
          </label>
          {settings.logo && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void change(() => api.removeLogo(settings.logo!.sha256))}
            >
              Remover
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </section>
      <section className="surface space-y-3 p-5">
        <h2 className="font-semibold">Endereços</h2>
        <p className="text-sm text-muted-foreground">
          Cadastrados pela equipe da plataforma. No login por esses endereços aparece a marca da rede.
        </p>
        {settings.domains.length ? (
          <ul className="list-inside list-disc space-y-2 text-sm">
            {settings.domains.map((domain) => (
              <li className="break-all" key={domain}>
                {domain}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">Nenhum endereço cadastrado.</p>
        )}
      </section>
    </div>
  );
}
