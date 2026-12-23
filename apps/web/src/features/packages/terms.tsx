"use client";
import { useCallback, useState } from "react";
import Link from "next/link";
import { FileCheck2, FilePen, Plus, ShieldCheck } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/sales/form-errors";
import { useCommerce, useLoad, LoadState, Section, Modal, Field, Notice, Result, Stamp } from "@/features/sales/shared";
import { PackagesPage, usePackages } from "./shared";
import { usePackageWorkspace } from "./rollout";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";
import { ContractSearch } from "./contract/contracts";
import { OfficialModelButton, UnitTermSettings } from "./contract/settings";

export function PackageTermsPage() {
  const { session, can } = useCommerce();
  if (!can("packages.read")) return <PackagesPage title="Termo do pacote">{null}</PackagesPage>;
  return (
    <Terms
      key={[
        session.tenant.id,
        session.user.id,
        session.activeUnitId,
        session.permissions.join(),
        session.networkPermissions.join(),
      ].join(":")}
    />
  );
}

const termTitle = (t: C.PackageTerm) =>
  `Versão ${t.version} · ${C.PACKAGE_TERM_STATUS_LABELS[t.status]}${t.current ? " · Atual" : ""}`;

function TermHistory({ terms, publish }: { terms: C.PackageTerm[]; publish?: (term: C.PackageTerm) => void }) {
  const active = terms.find((t) => t.current);
  const drafts = terms.filter((t) => t.status === "draft");
  const archived = terms.filter((t) => t.status === "published" && !t.current);
  return (
    <div className="grid items-start gap-4 @[960px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4">
        {active && (
          <section className="space-y-4 rounded-xl border bg-card p-5">
            <h2 className="flex items-start gap-2 font-semibold">
              <FileCheck2 className="size-5 shrink-0 text-success" aria-hidden />
              {termTitle(active)}
            </h2>
            <p className="text-xs text-muted-foreground">
              Criado por <Stamp value={active.created} />
              {active.published && (
                <>
                  {" "}
                  · Publicado por <Stamp value={active.published} />
                </>
              )}
            </p>
            <p
              className="max-h-96 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-4 text-sm leading-relaxed focus-visible:outline-2 focus-visible:outline-ring"
              tabIndex={0}
            >
              {active.body}
            </p>
          </section>
        )}
        {!active && drafts.length === 0 && (
          <section className="space-y-2 rounded-xl border bg-card p-5">
            <h2 className="font-semibold">O catálogo pode ser preparado agora</h2>
            <p className="text-sm text-muted-foreground">
              {publish
                ? "Crie o primeiro rascunho com o texto fornecido pelo jurídico. O termo valerá para novas vendas somente após a publicação."
                : "O administrador precisa publicar o termo para liberar novas vendas."}
            </p>
            <Button variant="outline" asChild>
              <Link href="/pacotes" prefetch={false}>
                Voltar ao catálogo
              </Link>
            </Button>
          </section>
        )}
        {drafts.length > 0 && publish && (
          <section aria-label="Rascunhos" className="space-y-3 rounded-xl border bg-card p-5">
            <h2 className="flex items-center gap-2 font-semibold">
              <FilePen className="size-5 shrink-0" aria-hidden />
              Rascunhos
            </h2>
            {drafts.map((t) => (
              <article key={t.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-medium">{termTitle(t)}</h3>
                  <p className="text-xs text-muted-foreground">
                    Criado por <Stamp value={t.created} />
                  </p>
                </div>
                <Button variant="outline" onClick={() => publish(t)}>
                  Publicar versão {t.version}
                </Button>
                <details className="w-full text-sm">
                  <summary className="cursor-pointer rounded-md py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
                    Ler rascunho da versão {t.version}
                  </summary>
                  <p className="whitespace-pre-wrap leading-relaxed">{t.body}</p>
                </details>
              </article>
            ))}
          </section>
        )}
      </div>
      <aside className="min-w-0 space-y-4 text-sm">
        <div className="space-y-2 rounded-xl border bg-card p-4">
          <h2 className="flex items-center gap-2 font-semibold">
            <ShieldCheck aria-hidden className="size-4 shrink-0" />
            Versão contratada
          </h2>
          <p className="leading-relaxed text-muted-foreground">
            Cada venda mantém o termo do contrato original. A versão publicada mais recente vale para novas vendas.
          </p>
          {publish && (
            <p className="leading-relaxed text-muted-foreground">
              Guarde a revisão jurídica e confira o texto com atenção antes de publicar.
            </p>
          )}
        </div>
        {archived.length > 0 && (
          <section className="space-y-2 rounded-xl border bg-card p-4">
            <h2 className="font-semibold">Versões anteriores</h2>
            {archived.map((t) => (
              <details key={t.id} className="space-y-2 border-t">
                <summary className="cursor-pointer rounded py-2 font-medium focus-visible:outline-2 focus-visible:outline-ring">
                  {termTitle(t)}
                </summary>
                <p className="text-xs text-muted-foreground">
                  Criado por <Stamp value={t.created} />
                  {t.published && (
                    <>
                      {" "}
                      · Publicado por <Stamp value={t.published} />
                    </>
                  )}
                </p>
                <p className="whitespace-pre-wrap">{t.body}</p>
              </details>
            ))}
          </section>
        )}
      </aside>
    </div>
  );
}

function Terms() {
  const api = usePackages();
  const { network, can } = useCommerce();
  const contracting = usePatientRedesign();
  const manage = network("packages.manage");
  const workspace = usePackageWorkspace();
  const state = useLoad(useCallback(() => api.terms(), [api]));
  const [draft, setDraft] = useState(false),
    [publish, setPublish] = useState<C.PackageTerm | null>(null),
    [reviewed, setReviewed] = useState(false),
    [result, setResult] = useState("");
  const current = state.data?.items.find((t) => t.current);
  const visible = state.data?.items.filter((t) => manage || t.status === "published") ?? [];
  const newDraft = manage && (
    <Button onClick={() => setDraft(true)}>{workspace && <Plus aria-hidden />}Novo rascunho</Button>
  );
  const pending = !!state.data && !state.loading && !state.error && !current;
  const latestDraft = manage ? visible.find((t) => t.status === "draft") : undefined;
  const alert = pending && (
    <p role="status" className="rounded-lg border border-warning/20 bg-warning-soft px-3 py-2 text-sm text-warning">
      Não há termo publicado.{" "}
      {latestDraft
        ? `A versão ${latestDraft.version} está em rascunho e ainda não vale. Publique o termo para liberar a venda de pacotes.`
        : "Só o Administrador publica o termo para permitir a venda de pacotes."}
    </p>
  );
  return (
    <PackagesPage title="Termo do pacote" action={newDraft} banner={alert}>
      <LoadState state={state} />
      <Result>{result}</Result>
      {workspace ? (
        state.data &&
        !state.loading &&
        !state.error && (
          <TermHistory
            terms={visible}
            publish={
              manage
                ? (t) => {
                    setReviewed(false);
                    setPublish(t);
                  }
                : undefined
            }
          />
        )
      ) : (
        <>
          <Notice>O texto passa pelo jurídico antes de publicar. Nenhum texto é preenchido automaticamente.</Notice>
          {alert}
          {newDraft}
          {visible.map((t) => (
            <Section key={t.id} title={termTitle(t)}>
              <p className="whitespace-pre-wrap break-words">{t.body}</p>
              <Stamp value={t.published ?? t.created} />
              {manage && t.status === "draft" && (
                <Button variant="outline" onClick={() => setPublish(t)}>
                  Publicar versão {t.version}
                </Button>
              )}
            </Section>
          ))}
        </>
      )}
      {contracting && can("sales.read") && can("patients.read") && <ContractSearch />}
      {contracting && manage && <UnitTermSettings />}
      {draft && manage && (
        <Modal title="Novo rascunho" onClose={() => setDraft(false)}>
          <SupplyForm
            schema={C.PackageTermDraftRequestSchema}
            defaults={{ body: "" }}
            label="Salvar rascunho"
            onSave={async (v) => {
              const saved = await api.draftTerm(v);
              setDraft(false);
              state.reload();
              setResult(
                `Rascunho da versão ${saved.version} salvo. Ele ainda não vale para as vendas: falta publicar.`,
              );
            }}
          >
            {contracting && <OfficialModelButton />}
            <Field
              name="body"
              label="Texto do termo"
              type="textarea"
              help={workspace ? "Use o texto do jurídico. Salvar o rascunho mantém o termo vigente." : undefined}
            />
          </SupplyForm>
        </Modal>
      )}
      {publish && manage && (
        <Modal title={`Publicar versão ${publish.version}`} onClose={() => setPublish(null)}>
          <SupplyForm
            schema={C.PackageTermDraftRequestSchema}
            defaults={{ body: publish.body }}
            label="Confirmar publicação"
            disabled={workspace && !reviewed}
            onSave={async () => {
              const term = await api.publishTerm(publish.id);
              setPublish(null);
              state.reload();
              setResult(
                term.current ? "Termo publicado." : "Versão publicada e arquivada. Existe uma versão mais recente.",
              );
            }}
          >
            <p>
              Depois de publicado, o texto não muda.{" "}
              {current && current.version > publish.version
                ? "Uma versão superior já está vigente. Esta ficará no histórico."
                : "A venda passa a gravar esta versão."}
            </p>
            {/* O texto rola sozinho: a confirmação, o botão e o "Fechar" ficam sempre à vista. */}
            <div
              role="region"
              aria-label={`Texto da versão ${publish.version}`}
              tabIndex={0}
              className="max-h-[32dvh] overflow-y-auto sm:max-h-[45dvh] whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-4 leading-relaxed focus-visible:outline-2 focus-visible:outline-ring"
            >
              {publish.body}
            </div>
            {workspace ? (
              <div>
                <label className="flex min-h-11 items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    checked={reviewed}
                    onChange={(e) => setReviewed(e.target.checked)}
                    className="size-4 shrink-0 accent-primary"
                  />
                  Conferi o texto e confirmo que esta versão passou pela revisão jurídica.
                </label>
                {!reviewed && (
                  <p className="text-muted-foreground">Marque a conferência para liberar o botão de publicação.</p>
                )}
              </div>
            ) : (
              <p>Confirme que o texto passou pelo jurídico.</p>
            )}
          </SupplyForm>
        </Modal>
      )}
    </PackagesPage>
  );
}
