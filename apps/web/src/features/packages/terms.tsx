"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/sales/form-errors";
import { useCommerce, useLoad, LoadState, Section, Modal, Field, Notice, Result, Stamp } from "@/features/sales/shared";
import { PackagesPage, usePackages } from "./shared";
export function PackageTermsPage() {
  return (
    <PackagesPage title="Termo do pacote">
      <Terms />
    </PackagesPage>
  );
}
function Terms() {
  const api = usePackages();
  const { network } = useCommerce();
  const manage = network("packages.manage");
  const state = useLoad(useCallback(() => api.terms(), [api]));
  const [draft, setDraft] = useState(false),
    [publish, setPublish] = useState<C.PackageTerm | null>(null),
    [result, setResult] = useState("");
  return (
    <>
      <LoadState state={state} />
      <Result>{result}</Result>
      <Notice>O texto passa pelo jurídico antes de publicar. Nenhum texto é preenchido automaticamente.</Notice>
      {state.data && !state.data.items.some((t) => t.current) && (
        <p role="status">
          Não há termo publicado. Só o Administrador publica o termo para permitir a venda de pacotes.
        </p>
      )}
      {manage && <Button onClick={() => setDraft(true)}>Novo rascunho</Button>}
      {state.data?.items
        .filter((t) => manage || t.status === "published")
        .map((t) => (
          <Section
            key={t.id}
            title={`Versão ${t.version} · ${C.PACKAGE_TERM_STATUS_LABELS[t.status]}${t.current ? " · Atual" : ""}`}
          >
            <p className="whitespace-pre-wrap break-words">{t.body}</p>
            <Stamp value={t.published ?? t.created} />
            {manage && t.status === "draft" && (
              <Button variant="outline" onClick={() => setPublish(t)}>
                Publicar versão {t.version}
              </Button>
            )}
          </Section>
        ))}
      {draft && (
        <Modal title="Novo rascunho" onClose={() => setDraft(false)}>
          <SupplyForm
            schema={C.PackageTermDraftRequestSchema}
            defaults={{ body: "" }}
            label="Salvar rascunho"
            onSave={async (v) => {
              await api.draftTerm(v);
              setDraft(false);
              state.reload();
              setResult("Rascunho salvo.");
            }}
          >
            <Field name="body" label="Texto do termo" type="textarea" />
          </SupplyForm>
        </Modal>
      )}
      {publish && (
        <Modal title={`Publicar versão ${publish.version}`} onClose={() => setPublish(null)}>
          <SupplyForm
            schema={C.PackageTermDraftRequestSchema}
            defaults={{ body: publish.body }}
            label="Confirmar publicação"
            onSave={async () => {
              await api.publishTerm(publish.id);
              setPublish(null);
              state.reload();
              setResult("Termo publicado.");
            }}
          >
            <p>Depois de publicado, o texto não muda. A venda passa a gravar esta versão.</p>
            <p>Confirme que o texto passou pelo jurídico.</p>
            <p className="whitespace-pre-wrap break-words">{publish.body}</p>
          </SupplyForm>
        </Modal>
      )}
    </>
  );
}
