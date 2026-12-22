"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { CircleAlert, Printer, Send } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { recordHref, type FocusField } from "@/features/patients/redesign/return";
import { usePdv } from "@/features/sales/rollout";
import { CommercePage, dateTime, LoadState, Modal, SupplyError, useCommerce, useLoad } from "@/features/sales/shared";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError } from "@/lib/api/problem";
import { createPackageTermData } from "../term-data";
import { choiceRequest, type ContractChoice } from "./choice";
import { TermDocument } from "./document";
import { ContractParties } from "./parties";
import { TermStatus } from "./status";
import "@/features/sales/print.css";

/** (ADR-0065) A conferência, a prévia, a impressão e o envio do termo de UM pacote vendido ou orçado. */
export function TermPage({ id, itemId }: { id: string; itemId: string }) {
  return (
    <CommercePage title="Contratação e termo">
      <Term id={id} itemId={itemId} />
    </CommercePage>
  );
}
export function Term({ id, itemId }: { id: string; itemId: string }) {
  const { session } = useCommerce();
  const api = useMemo(() => createPackageTermData(session), [session]);
  const state = useLoad(useCallback(() => api.view(id, itemId), [api, id, itemId]));
  if (state.error instanceof ProblemError && state.error.code === "resource.not_found")
    return (
      <div role="alert" className="surface space-y-3 p-6">
        <p>Este item não está mais na venda. Quando o orçamento é salvo de novo, o endereço do termo muda.</p>
        <Link className="text-link underline" href={`/vendas/${id}`}>
          Abrir a venda e escolher o pacote
        </Link>
      </div>
    );
  if (!state.data) return <LoadState state={state} />;
  const { saleItemId, saleVersion, partiesVersion, fingerprint, document } = state.data;
  return (
    <Loaded
      // Qualquer leitura nova que mude a conferência recomeça a tela: as escolhas vêm sempre junto com a prévia.
      key={[saleItemId, saleVersion, partiesVersion, fingerprint, document?.id, document?.status].join(":")}
      first={state.data}
      api={api}
      reload={state.reload}
    />
  );
}

/** As escolhas gravadas, com os nomes que o servidor devolveu para o termo. */
const choiceOf = ({ content }: C.PackageTermView): ContractChoice | null =>
  content.contractor || content.legalRepresentative || content.financialGuardian
    ? {
        beneficiaryId: content.beneficiary.personId,
        contractor: content.contractor,
        legalRepresentative: content.legalRepresentative,
        debtAssumedBy: content.financialGuardian,
      }
    : null;

function Loaded({
  first,
  api,
  reload,
}: {
  first: C.PackageTermView;
  api: ReturnType<typeof createPackageTermData>;
  reload: () => void;
}) {
  const { can, timezone } = useCommerce();
  const router = useRouter();
  const [view, setView] = useState(first);
  const [choice, setChoice] = useState(() => choiceOf(first));
  const [error, setError] = useState<unknown>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState<"parties" | "print" | "send" | "cancel">();
  const [dialog, setDialog] = useState<"send" | "cancel">();
  const [paper, setPaper] = useState<C.PackageTermPrint>();
  const { saleId: id, saleItemId: itemId, content, document: live } = view;
  const draft = content.saleNumber === null;
  const locked = C.partiesLocked(live?.status) || !view.canWrite || view.saleStatus === "cancelled";
  const from = { place: "termo" as const, sale: id, item: itemId };

  // Cada escolha é gravada na hora. Um clique durante a gravação espera a vez, e vale o último.
  const waiting = useRef<{ choice: ContractChoice } | null>(null);
  const writing = useRef(false);
  async function choose(next: ContractChoice) {
    setChoice(next);
    waiting.current = { choice: next };
    if (writing.current) return;
    writing.current = true;
    setBusy("parties");
    setError(undefined);
    let current = view;
    try {
      while (waiting.current) {
        const wanted: ContractChoice = waiting.current.choice;
        waiting.current = null;
        current = await api.parties(id, itemId, {
          version: current.partiesVersion,
          parties: choiceRequest(wanted, wanted.beneficiaryId) ?? {},
        });
      }
      setView(current);
      setStatus("Escolhas salvas. A prévia foi atualizada.");
    } catch (e) {
      waiting.current = null;
      setChoice(choiceOf(current));
      setView(current);
      setError(e);
    } finally {
      writing.current = false;
      setBusy(undefined);
    }
  }
  /** Um dado do cadastro mudou depois das escolhas: gravar as mesmas escolhas registra a nova conferência. */
  const confirmReview = () => choice && void choose(choice);

  const attempt = useRef<{ fingerprint: string; key: string }>(undefined);
  async function run(kind: "print" | "send" | "cancel", action: () => Promise<void>) {
    if (busy) return;
    setBusy(kind);
    setError(undefined);
    setStatus("");
    try {
      await action();
    } catch (e) {
      setError(e);
      setDialog(undefined);
      // O que está na tela ficou velho: a prévia nova aparece com o motivo da recusa.
      if (e instanceof ProblemError && e.code.startsWith("package_term.")) {
        const fresh = await api.view(id, itemId).catch(() => null);
        if (fresh) {
          setView(fresh);
          setChoice(choiceOf(fresh));
        }
      }
    } finally {
      setBusy(undefined);
    }
  }
  const print = (documentId: string | null) =>
    run("print", async () => setPaper(await api.print(id, itemId, { documentId })));
  const send = () =>
    run("send", async () => {
      if (attempt.current?.fingerprint !== view.fingerprint)
        attempt.current = { fingerprint: view.fingerprint, key: idempotencyKey() };
      setView(await api.send(id, itemId, { fingerprint: view.fingerprint }, attempt.current.key));
      setDialog(undefined);
      setStatus(
        view.signature === "simulated"
          ? "Envio simulado registrado. Nenhum convite saiu."
          : "Convites enviados. Cada pessoa assina pelo próprio contato.",
      );
    });
  const cancel = (reason: string) =>
    run("cancel", async () => {
      setView(await api.cancel(id, itemId, { documentId: live!.id, reason }));
      setDialog(undefined);
      setStatus("Convites cancelados. O documento anterior continua guardado no histórico.");
    });
  useEffect(() => {
    if (!paper) return;
    document.body.classList.add("commerce-printing");
    const done = () => setPaper(undefined);
    window.addEventListener("afterprint", done);
    const timer = window.setTimeout(() => window.print(), 100);
    return () => {
      clearTimeout(timer);
      document.body.classList.remove("commerce-printing");
      window.removeEventListener("afterprint", done);
    };
  }, [paper]);

  const blocking = view.pendencies.length > 0;
  const kind = live
    ? "original"
    : draft
      ? "draft"
      : view.pendencies.some((p) => p.blocks === "print")
        ? "incomplete"
        : "original";
  const patients = can("patients.write");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words text-sm">
          <strong>{content.packageName}</strong> · {content.beneficiary.name} ·{" "}
          {draft ? "Orçamento" : `Venda nº ${content.saleNumber}`} · {content.unit.name}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <TermStatus status={live?.status} />
          <Link className="text-sm text-link underline" href={draft ? `/vendas/${id}/editar` : `/vendas/${id}`}>
            {draft ? "Abrir o orçamento" : "Abrir a venda"}
          </Link>
        </div>
      </div>
      <SupplyError error={error} reload={reload} />
      <p
        role="status"
        aria-live="polite"
        className={status ? "rounded-lg bg-info-soft p-3 text-sm text-info" : "sr-only"}
      >
        {status}
      </p>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] lg:items-start">
        <div className="min-w-0 space-y-4 text-sm">
          {live && live.changedSince.length > 0 && (
            <Attention title="Mudou no cadastro depois do envio">
              <ChangeList items={live.changedSince} />
              <p>
                {live.status === "signed"
                  ? "O termo assinado continua como estava no dia da assinatura."
                  : "O documento enviado não muda. Para usar os dados novos, cancele o envio e confira outra vez."}
              </p>
            </Attention>
          )}
          {!live && view.changedSinceReview.length > 0 && (
            <Attention title="Mudou no cadastro desde a última conferência">
              <ChangeList items={view.changedSinceReview} />
              {!locked && (
                <Button type="button" size="sm" variant="outline" disabled={!!busy} onClick={confirmReview}>
                  Conferi os dados novos
                </Button>
              )}
            </Attention>
          )}
          {live || !view.canWrite ? null : (
            <div id="contratacao" tabIndex={-1} className="scroll-mt-28 rounded-xl bg-card outline-none">
              <ContractParties
                beneficiary={content.beneficiary}
                payer={view.payer}
                value={choice}
                onChange={(next) => void choose(next)}
                disabled={locked || (!!busy && busy !== "parties")}
                heading="Quem contrata e quem assina"
                savable={false}
                openRecord={(personId, focus) => router.push(recordHref(personId, from, focus))}
              />
            </div>
          )}
          {view.pendencies.length > 0 && (
            <section aria-labelledby="pendencias" className="surface space-y-3 p-4">
              <h2 id="pendencias" className="font-semibold">
                O que falta
              </h2>
              <ul className="space-y-2">
                {view.pendencies.map((p) => (
                  <li key={p.code} className="flex flex-wrap items-start justify-between gap-2 border-t pt-2">
                    <span className="flex min-w-0 flex-1 basis-48 items-start gap-2 break-words">
                      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
                      <span>
                        {p.label}
                        {p.blocks === "send" && (
                          <span className="block text-muted-foreground">
                            Só impede o envio. A impressão já funciona.
                          </span>
                        )}
                      </span>
                    </span>
                    <Resolve pendency={p} view={view} canEditPeople={patients} from={from} />
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section aria-labelledby="assinaturas" className="surface space-y-3 p-4">
            <h2 id="assinaturas" className="font-semibold">
              {live ? "Assinaturas" : "Quem vai assinar"}
            </h2>
            <Signers signers={view.signers} live={!!live} />
            {live && (
              <p className="text-muted-foreground">
                {live.status === "signed"
                  ? `Assinado em ${dateTime(live.signedAt!, timezone)}. O original é preservado.`
                  : `Enviado em ${dateTime(live.sent.at, timezone)}, por ${live.sent.name}.`}
              </p>
            )}
            {!live && view.signature === "unavailable" && (
              <p>O envio para assinatura eletrônica ainda não está ligado. Use a impressão enquanto isso.</p>
            )}
            {view.signature === "simulated" && (
              <p className="font-medium text-warning">Ambiente de teste: o envio é simulado e nenhum convite sai.</p>
            )}
            {view.canWrite ? (
              <div className="flex flex-wrap gap-2">
                {!live && view.signature !== "unavailable" && (
                  <Button
                    type="button"
                    disabled={blocking || !!busy}
                    aria-describedby={blocking ? "envio-bloqueado" : undefined}
                    onClick={() => setDialog("send")}
                  >
                    <Send aria-hidden />
                    Enviar para assinatura
                  </Button>
                )}
                <Button
                  type="button"
                  variant={!live && view.signature !== "unavailable" ? "outline" : "default"}
                  loading={busy === "print"}
                  disabled={!!busy}
                  onClick={() => void print(live?.id ?? null)}
                >
                  <Printer aria-hidden />
                  {live ? "Imprimir de novo" : kind === "original" ? "Imprimir" : "Imprimir prévia"}
                </Button>
                {live?.status === "sent" && (
                  <Button type="button" variant="ghost" disabled={!!busy} onClick={() => setDialog("cancel")}>
                    Cancelar envio
                  </Button>
                )}
              </div>
            ) : (
              <p>Seu papel permite consultar. A impressão e o envio pedem permissão de venda.</p>
            )}
            {!live && blocking && view.canWrite && view.signature !== "unavailable" && (
              <p id="envio-bloqueado" className="text-muted-foreground">
                O envio libera quando a lista “O que falta” estiver vazia.
              </p>
            )}
          </section>
          {view.history.length > 0 && (
            <details className="surface p-4">
              <summary className="cursor-pointer font-semibold">Envios cancelados ({view.history.length})</summary>
              <ul className="mt-3 space-y-3">
                {view.history.map((d) => (
                  <li key={d.id} className="space-y-1 border-t pt-3">
                    <p>
                      Enviado em {dateTime(d.sent.at, timezone)}, por {d.sent.name}
                    </p>
                    {d.cancelled && (
                      <p className="break-words text-muted-foreground">
                        Cancelado em {dateTime(d.cancelled.at, timezone)}, por {d.cancelled.name}: {d.cancelled.reason}
                      </p>
                    )}
                    {view.canWrite && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!!busy}
                        onClick={() => void print(d.id)}
                      >
                        Imprimir este documento
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <section aria-label="Prévia do termo" aria-busy={busy === "parties"} className="surface min-w-0 p-4 sm:p-6">
          <p className="mb-4 text-xs text-muted-foreground">
            {draft
              ? "Na tela e no orçamento impresso, o CPF fica mascarado."
              : "Na tela, o CPF fica mascarado. No documento impresso ou enviado, ele sai completo."}
          </p>
          <TermDocument
            timeZone={timezone}
            content={content}
            kind={kind}
            signers={live?.signers}
            sha256={live?.sha256}
          />
        </section>
      </div>
      {dialog === "send" && (
        <Modal
          title="Enviar para assinatura"
          description="Cada pessoa recebe o convite no próprio contato. Confira antes de enviar."
          onClose={() => !busy && setDialog(undefined)}
        >
          <Signers signers={view.signers} />
          <p className="text-sm">
            {content.financialGuardian
              ? `${content.financialGuardian.name} assume a dívida e assina.`
              : `${content.contractor?.name} contrata e responde pela dívida.`}{" "}
            Depois do envio, o documento não muda.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" disabled={!!busy} onClick={() => setDialog(undefined)}>
              Revisar
            </Button>
            <Button type="button" loading={busy === "send"} disabled={!!busy} onClick={() => void send()}>
              Confirmar envio
            </Button>
          </div>
        </Modal>
      )}
      {dialog === "cancel" && (
        <CancelDialog busy={busy === "cancel"} onClose={() => !busy && setDialog(undefined)} onConfirm={cancel} />
      )}
      {paper &&
        createPortal(
          <div className="commerce-receipt">
            <TermDocument
              timeZone={timezone}
              content={paper.content}
              kind={paper.kind}
              signers={paper.signers}
              sha256={paper.sha256}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}

function Attention({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="space-y-2 rounded-xl border border-warning/40 bg-warning-soft p-4 text-warning"
    >
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}
const ChangeList = ({ items }: { items: readonly string[] }) => (
  <ul className="list-disc pl-5">
    {items.map((i) => (
      <li key={i}>{i}</li>
    ))}
  </ul>
);
function Signers({ signers, live = false }: { signers: readonly C.PackageTermSigner[]; live?: boolean }) {
  const { timezone } = useCommerce();
  if (!signers.length) return <p className="text-sm">Escolha quem contrata para montar a lista.</p>;
  return (
    <ul className="space-y-2 text-sm">
      {signers.map((s) => (
        <li key={s.role} className="min-w-0 break-words border-t pt-2">
          <p className="text-muted-foreground">{C.PACKAGE_TERM_SIGNER_ROLE_LABELS[s.role]}</p>
          <p className="font-medium">{s.name}</p>
          <p>
            {s.destination ? `${s.channel === "whatsapp" ? "WhatsApp" : "E-mail"} ${s.destination}` : "Sem contato"}
          </p>
          {live && <p>{s.signedAt ? `Assinou em ${dateTime(s.signedAt, timezone)}` : "Ainda não assinou"}</p>}
        </li>
      ))}
    </ul>
  );
}

const PERSON_FIELD: Partial<Record<C.PackageTermPendencyCode, FocusField>> = {
  contractor_document_missing: "cpf",
  financial_guardian_document_missing: "cpf",
  beneficiary_birth_date_missing: "nascimento",
  contractor_contact_missing: "contato",
  financial_guardian_contact_missing: "contato",
  signers_same_contact: "contato",
};
/** Abre só o lugar que resolve a pendência. Quem não pode resolver lê a quem pedir. */
function Resolve({
  pendency: p,
  view,
  canEditPeople,
  from,
}: {
  pendency: C.PackageTermPendency;
  view: C.PackageTermView;
  canEditPeople: boolean;
  from: Parameters<typeof recordHref>[1];
}) {
  const { network, can } = useCommerce();
  const pdv = usePdv();
  const link = (href: string, label: string) => (
    <Button asChild size="sm" variant="outline">
      <Link href={href} prefetch={false}>
        {label}
      </Link>
    </Button>
  );
  const ask = (text: string) => <span className="text-muted-foreground">{text}</span>;
  if (p.code === "sale_not_confirmed") return link(`/vendas/${view.saleId}/editar`, "Abrir o orçamento");
  switch (p.target) {
    case "parties":
      return view.canWrite ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            const section = document.getElementById("contratacao");
            section?.scrollIntoView?.({ block: "start" });
            section?.focus();
          }}
        >
          Escolher
        </Button>
      ) : null;
    case "person":
      return canEditPeople && p.personId
        ? link(recordHref(p.personId, from, PERSON_FIELD[p.code]), "Completar o cadastro")
        : ask("Peça a quem edita os cadastros.");
    case "payment":
      return can("sales.write")
        ? link(`/vendas/${view.saleId}${pdv ? "?acao=receber" : ""}`, "Registrar o pagamento")
        : null;
    case "settings":
      return network("packages.manage")
        ? link("/pacotes/termo#dados-da-unidade", "Preencher os dados da unidade")
        : ask("O administrador da rede preenche.");
    case "unit":
      return network("admin.units.manage")
        ? link("/unidades", "Abrir unidades")
        : ask("O administrador da rede preenche.");
    case "package":
      return ask("O prazo vem da versão vendida. Defina o prazo do pacote para as próximas vendas.");
    default:
      return null;
  }
}

function CancelDialog({
  busy,
  onClose,
  onConfirm,
}: {
  busy: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const short = reason.trim().length < 3;
  const [tried, setTried] = useState(false);
  return (
    <Modal
      title="Cancelar envio"
      description="Os convites deixam de valer. O documento enviado continua guardado."
      onClose={onClose}
    >
      <div className="space-y-1 text-sm">
        <label htmlFor="motivo-cancelamento" className="font-medium">
          Motivo
        </label>
        <Textarea
          id="motivo-cancelamento"
          value={reason}
          maxLength={300}
          aria-invalid={tried && short}
          aria-describedby="motivo-ajuda"
          onChange={(e) => setReason(e.target.value)}
        />
        <p
          id="motivo-ajuda"
          role={tried && short ? "alert" : undefined}
          className={tried && short ? "text-danger" : ""}
        >
          {tried && short ? "Escreva o motivo, com 3 letras ou mais." : "Não escreva CPF, telefone nem dado de saúde."}
        </p>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          Manter envio
        </Button>
        <Button
          type="button"
          variant="destructive"
          loading={busy}
          disabled={busy}
          onClick={() => {
            setTried(true);
            if (!short) onConfirm(reason.trim());
          }}
        >
          Cancelar envio
        </Button>
      </div>
    </Modal>
  );
}
