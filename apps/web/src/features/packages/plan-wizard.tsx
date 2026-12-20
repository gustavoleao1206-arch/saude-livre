"use client";
import { useCallback, useEffect, useRef, useState, Suspense, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, CheckCircle2, FilePenLine, Save, ShoppingBag } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { LoadState, useCommerce, useLoad, allPages, dateTime } from "@/features/sales/shared";
import { problemMessage, problemFieldErrors } from "@/lib/api/problem";
import { CatalogReturn, catalogArrival } from "@/features/catalog/workspace/arrival";
import { PackagesPage, usePackages } from "./shared";
import { ConcurrentPlan, planStore, type PlanRecord } from "./plan-store";
import {
  ageLabel,
  currency,
  emptyPlan,
  percentLabel,
  planIssues,
  planPayload,
  simulate,
  type Plan,
} from "./plan-model";
import { Composition, Conditions, Identity, Preview } from "./plan-fields";
import { quantity, validity, searchKey, catalogueOf } from "./catalog-model";
import { suggestPrice } from "./price-transfer";
import { idempotencyKey } from "@/lib/api/idempotency";
import { SellPackage } from "./catalog-offer";

const sections = ["Identificação", "Vacinas e doses", "Preço e condições", "Revisão"];
export function PlanWizard() {
  return (
    <PackagesPage title="Novo pacote" manage>
      <Suspense fallback={<p>Carregando assistente…</p>}>
        <OpenPlan />
      </Suspense>
    </PackagesPage>
  );
}
function OpenPlan() {
  const params = useSearchParams();
  const copy = params.get("duplicar");
  const { unitId, session } = useCommerce();
  const arrival = copy ? null : catalogArrival(params, session);
  const api = usePackages();
  const storage = ["v1", session.tenant.id, session.user.id, unitId, copy ?? "new"].join(".");
  const state = useLoad(
    useCallback(async () => {
      const [models, book, record] = await Promise.all([
        allPages((cursor) => api.list({ cursor, limit: 100 })),
        api.offers(unitId),
        planStore(storage).catch(() => undefined),
      ]);
      const source = copy ? models.find((m) => m.id === copy) : undefined;
      if (book.unitId !== unitId) throw new Error("Unidade alterada");
      return { models, book, source, record };
    }, [storage, copy, unitId, api]),
  );
  if (!state.data) return <LoadState state={state} />;
  if (copy && !state.data.source)
    return (
      <p role="alert">
        Modelo de origem indisponível.{" "}
        <Link className="text-link underline" href="/pacotes">
          Voltar ao catálogo
        </Link>
      </p>
    );
  return (
    <>
      <CatalogReturn arrival={arrival} />
      <Wizard key={storage} storage={storage} vaccineId={arrival?.vaccineId} {...state.data} />
    </>
  );
}

function Wizard({
  storage,
  record,
  models,
  source,
  vaccineId,
  book: initialBook,
}: {
  /** (ADR-0060) A vacina do atalho do catálogo. */
  vaccineId?: string;
  storage: string;
  record: PlanRecord | null | undefined;
  models: C.VaccinePackage[];
  source?: C.VaccinePackage;
  book: C.PackageOfferBook;
}) {
  const api = usePackages();
  const { session, unitId, timezone, network } = useCommerce();
  const resumed = !!record && !record.result;
  const offered = vaccineId ? initialBook.vaccines.find((v) => v.id === vaccineId) : undefined;
  const [plan, setPlan] = useState<Plan>(() =>
    resumed
      ? record.plan
      : offered
        ? { ...emptyPlan(), items: [{ id: offered.id, count: "1", interval: "" }] }
        : emptyPlan(source),
  );
  const [book, setBook] = useState(initialBook);
  const [saved, setSaved] = useState<C.VaccinePackageDetail>();
  const [revision, setRevision] = useState(record);
  const transient = useRef<{ snapshot: string; request: string } | null>(null);
  const volatile = record === undefined;
  const [message, setMessage] = useState(
    resumed
      ? "Rascunho retomado neste navegador." +
          (vaccineId && !record.plan.items.some((i) => i.id === vaccineId)
            ? " A vacina do catálogo não entrou nele: inclua em Vacinas e doses."
            : "")
      : vaccineId
        ? offered
          ? offered.name + " já está em Vacinas e doses, com uma dose. Ajuste antes de salvar."
          : "A vacina do catálogo não pode entrar num pacote: ela precisa estar ativa e ter a linha do cartão de vacinas."
        : source
          ? "Cópia de " + source.name + ". Revise o conteúdo e escolha outro nome."
          : "",
  );
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [accepted, accept] = useState(false);
  const guard = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const section = plan.step;
  const calc = simulate(plan, book.vaccines);
  const unit = session.units.find((u) => u.id === unitId)!;
  const issues = planIssues(plan);
  if (models.some((m) => C.normalizeCatalogName(m.name) === C.normalizeCatalogName(plan.name)) && searchKey(plan.name))
    issues.push({ step: 0, field: "name", message: "Já existe um pacote com esse nome. Escolha outro." });
  if (calc.lines.some((v) => !v.v))
    issues.push({ step: 1, field: "items", message: "Retire a vacina indisponível ou sem linha de cartão." });
  if (calc.issue) issues.push({ step: 2, field: "amount", message: calc.issue });
  if (
    plan.units.some(
      (id) => !session.units.some((u) => u.id === id && (book.intercompany || u.legalEntityId === unit.legalEntityId)),
    )
  )
    issues.push({
      step: 2,
      field: "units",
      message: "Confira as unidades adicionais. O intercâmbio entre esses CNPJs não está habilitado.",
    });
  const status = saved
    ? "Modelo criado"
    : volatile
      ? "Sem armazenamento local"
      : busy
        ? "Salvando…"
        : dirty
          ? "Alterações ainda não salvas"
          : revision && !revision.result
            ? "Salvo neste navegador · " + dateTime(revision.at, timezone)
            : "Rascunho neste navegador";
  const patch = (d: Partial<Plan>) => {
    setPlan((p) => ({ ...p, ...d }));
    setDirty(true);
    setError("");
    setMessage("");
    accept(false);
  };
  useEffect(() => {
    function warn(e: BeforeUnloadEvent) {
      if (busy || dirty) {
        e.preventDefault();
        e.returnValue = true;
      }
    }
    function block(e: Event) {
      if (busy || (dirty && !window.confirm("Há mudanças sem salvar. Deseja sair mesmo assim?"))) e.preventDefault();
    }
    window.addEventListener("beforeunload", warn);
    window.addEventListener("package-view-will-change", block);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("package-view-will-change", block);
    };
  }, [dirty, busy]);
  // O cabeçalho permanece montado entre etapas. Não atrasar o foco até o quadro seguinte,
  // pois ele pode interromper a correção do campo que o operador acabou de selecionar.
  const focus = () => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  };
  function go(next: number) {
    const first = issues.find((i) => i.step < next);
    if (next > section && first) {
      patch({ step: first.step });
      setError(first.message);
      focus();
      return;
    }
    patch({ step: next });
    focus();
  }
  async function persist(create: boolean) {
    if (guard.current || conflict) return;
    if (create && issues.length) {
      go(3);
      return;
    }
    if (create && !accepted) {
      setError("Confirme a revisão das condições.");
      return;
    }
    guard.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    let local = false;
    try {
      const body = create ? C.VaccinePackageCreateRequestSchema.parse(planPayload(plan)) : null;
      if (volatile && body) {
        const snapshot = JSON.stringify(body);
        if (transient.current?.snapshot !== snapshot) transient.current = { snapshot, request: idempotencyKey() };
        const result = await api.create(body, transient.current.request);
        setDirty(false);
        setSaved(result);
        return;
      }
      const attempt = await planStore(storage, { plan, revision: revision?.revision ?? null });
      if (!attempt) throw new Error();
      setRevision(attempt);
      setDirty(false);
      local = true;
      if (!body) {
        setMessage("Rascunho salvo. Para retomar, abra Novo pacote nesta unidade e neste navegador.");
        return;
      }
      const result = await api.create(body, attempt.request);
      setSaved(result);
      try {
        await planStore(storage, { plan, revision: attempt.revision, result: result.id });
      } catch {
        setMessage(
          "O servidor confirmou o cadastro. Confira o rascunho atualizado em outra aba antes de reutilizá-lo.",
        );
      }
    } catch (e) {
      if (e instanceof ConcurrentPlan) {
        setConflict(true);
        setError("Outra aba alterou este rascunho. Seus campos foram mantidos e a outra versão foi preservada.");
      } else if (volatile) {
        setError(problemFieldErrors(e)[0]?.message ?? problemMessage(e));
      } else if (local) {
        setError(
          (problemFieldErrors(e)[0]?.message ?? problemMessage(e)) +
            " O rascunho está salvo. Confira a conexão e tente novamente.",
        );
      } else
        setError(
          "Não foi possível guardar o rascunho neste navegador. Mantenha a aba aberta e confira as permissões de armazenamento.",
        );
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  async function refresh() {
    if (guard.current) return;
    guard.current = true;
    setBusy(true);
    try {
      const latest = await api.offers(unitId);
      if (latest.unitId !== unitId) throw new Error();
      setBook(latest);
      accept(false);
      setError("");
      setMessage("Preços, termo e disponibilidade atualizados.");
    } catch {
      setError("A consulta falhou. Mantivemos os campos e a última posição carregada. Tente novamente.");
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  if (saved) {
    const ready = catalogueOf([saved], book, unit, session.units)[0]!;
    return (
      <div className="mx-auto max-w-2xl space-y-4 rounded-xl border bg-card p-6">
        <div className="flex gap-3">
          <CheckCircle2 aria-hidden className="shrink-0 text-success" />
          <div>
            <h2 role="status" className="text-lg font-semibold">
              Pacote criado
            </h2>
            <p>
              {saved.name} · {quantity(saved.current.items.length, saved.current.totalDoses)}
            </p>
          </div>
        </div>
        {message && <p>{message}</p>}
        {!ready.ready && (
          <p className="rounded-lg bg-muted p-3 text-sm">Para liberar a venda · {ready.reasons.join(" · ")}</p>
        )}
        <div className="flex flex-wrap gap-2">
          {network("sales.prices.manage") && !ready.price && (
            <Button asChild>
              <Link
                onNavigate={() =>
                  suggestPrice(session, saved.id, calc.amount === null ? null : C.centsToMoney(calc.amount))
                }
                href={"/vendas/precos?pacote=" + saved.id + "&unidade=" + unitId}
              >
                Cadastrar preço
              </Link>
            </Button>
          )}
          {!book.termId && (
            <Button variant="outline" asChild>
              <Link href="/pacotes/termo">Abrir termo</Link>
            </Button>
          )}
          <SellPackage row={ready} primary />
          <Button asChild variant="outline">
            <Link href={"/pacotes/" + saved.id}>Abrir {saved.name}</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/pacotes">Ver no catálogo</Link>
          </Button>
        </div>
        <Button variant="ghost" disabled={busy} onClick={refresh}>
          Conferir liberação da venda
        </Button>
        {error && <p role="alert">{error}</p>}
      </div>
    );
  }
  const summary = (
    <div className="space-y-3 text-sm">
      <p className="text-base font-semibold">{plan.name.trim() || "Novo pacote"}</p>
      <p>{quantity(plan.items.length, calc.doses)}</p>
      <ol className="grid gap-2 border-y py-3">
        {calc.lines.map(({ line, v, qty }, i) => (
          <li key={line.id} className="flex items-start gap-2">
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs">
              {i + 1}
            </span>
            <span className="flex-1">{v?.name ?? "Revisar vacina"}</span>
            <span className="tabular-nums">× {qty}</span>
          </li>
        ))}
        {!plan.items.length && <li className="text-muted-foreground">As vacinas entram aqui na ordem escolhida.</li>}
      </ol>
      <dl className="space-y-3">
        <Row title="Faixa etária">
          {plan.min || plan.max ? [ageLabel(plan.min), ageLabel(plan.max)].join(" — ") : "Sem limites"}
        </Row>
        <Row title="Uso">
          {!plan.limited || !Number(plan.months)
            ? plan.limited
              ? "A definir"
              : "Sem prazo"
            : validity(Number(plan.months))}
        </Row>
        <Row title="Avulsos">{currency(calc.loose)}</Row>
        <Row title="Simulação">{currency(calc.amount)}</Row>
        {calc.difference !== null && (
          <Row title={calc.difference < 0n ? "Acima dos avulsos" : calc.difference === 0n ? "Diferença" : "Economia"}>
            {currency(calc.difference < 0n ? -calc.difference : calc.difference)}{" "}
            {calc.difference > 0n && "(" + percentLabel(calc.percent) + ")"}
          </Row>
        )}
      </dl>
      <p className="border-t pt-3 text-xs text-muted-foreground">
        {book.termId ? "Termo publicado" : "Sem termo publicado. Você pode salvar o modelo."}
      </p>
    </div>
  );
  const fields = { plan, patch, calc, models, book };
  return (
    <div className="space-y-4">
      <div
        className="grid grid-cols-2 gap-1 rounded-xl border bg-card p-1 sm:grid-cols-4"
        aria-label="Etapas do pacote"
        role="group"
      >
        {sections.map((label, i) => (
          <button
            key={label}
            type="button"
            aria-current={section === i ? "step" : undefined}
            disabled={busy}
            onClick={() => go(i)}
            className="flex min-w-0 items-center gap-2 rounded-lg p-2 text-left text-sm font-medium text-muted-foreground hover:bg-muted focus-visible:outline-2 aria-[current=step]:bg-primary aria-[current=step]:text-primary-foreground"
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-current text-xs">
              {i < section && !issues.some((v) => v.step === i) ? <Check aria-hidden className="size-4" /> : i + 1}
            </span>
            {label}
          </button>
        ))}
      </div>
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(15rem,28%)]">
        <fieldset
          className="min-w-0 space-y-4 rounded-xl border bg-card p-4 text-card-foreground sm:p-5"
          disabled={busy}
        >
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <h2 className="scroll-mt-24 text-lg font-semibold" ref={heading} tabIndex={-1}>
              {section + 1} de 4 · {sections[section]}
            </h2>
            <span role="status" className="text-xs text-muted-foreground">
              {status}
            </span>
          </div>
          {volatile && (
            <p role="alert" className="text-sm text-warning">
              Armazenamento indisponível. Os campos desta aba serão perdidos ao sair. Você ainda pode cadastrar o pacote
              no servidor.
            </p>
          )}
          {message && (
            <p role="status" className="rounded-lg bg-muted p-3 text-sm">
              {message}
            </p>
          )}
          {section === 0 ? (
            <Identity {...fields} />
          ) : section === 1 ? (
            <Composition {...fields} />
          ) : section === 2 ? (
            <Conditions {...fields} />
          ) : (
            <Preview {...fields} go={go} />
          )}
          {section >= 2 && (
            <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              <span>Posição de {dateTime(book.asOf, timezone)}</span>
              <Button type="button" variant="ghost" size="sm" onClick={refresh}>
                Atualizar condições
              </Button>
            </div>
          )}
          {section === 3 && (
            <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
              <input type="checkbox" className="size-5" checked={accepted} onChange={(e) => accept(e.target.checked)} />
              Conferi o modelo e autorizo o cadastro no catálogo.
            </label>
          )}
          {error && (
            <p role="alert" className="rounded-lg border border-destructive/50 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          {conflict && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (window.confirm("Abrir a versão salva e descartar as alterações desta aba?"))
                  window.location.reload();
              }}
            >
              Recarregar rascunho
            </Button>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 [&_button]:min-h-11">
            <Button type="button" variant="outline" onClick={() => void persist(false)} disabled={conflict || volatile}>
              <FilePenLine aria-hidden />
              Salvar rascunho
            </Button>
            <div className="flex flex-wrap gap-1">
              {section > 0 && (
                <Button type="button" variant="ghost" onClick={() => go(section - 1)}>
                  <ArrowLeft aria-hidden />
                  Voltar
                </Button>
              )}
              {section === 3 ? (
                <Button type="button" disabled={conflict || !accepted} onClick={() => void persist(true)}>
                  <Save aria-hidden />
                  Salvar pacote
                </Button>
              ) : (
                <Button type="button" onClick={() => go(section + 1)}>
                  Continuar
                  <ArrowRight aria-hidden />
                </Button>
              )}
            </div>
          </div>
        </fieldset>
        <aside className="hidden min-w-0 space-y-3 rounded-xl border bg-card p-4 lg:block">
          <h2 className="flex items-center gap-2 font-semibold">
            <ShoppingBag className="size-4" aria-hidden />
            Resumo
          </h2>
          {summary}
        </aside>
        <details className="min-w-0 rounded-xl border bg-card px-4 lg:hidden">
          <summary className="cursor-pointer py-3 text-sm font-medium">
            Resumo · {quantity(plan.items.length, calc.doses)}
          </summary>
          <div className="pb-4">{summary}</div>
        </details>
      </div>
    </div>
  );
}
function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-1">
      <dt className="text-muted-foreground">{title}</dt>
      <dd className="font-medium tabular-nums">{children}</dd>
    </div>
  );
}
