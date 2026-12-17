"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useSession } from "@/lib/session/session-provider";
import { problemFieldErrors, problemMessage } from "@/lib/api/problem";
import { createPurchasesData } from "@/features/purchases/data";
import { createSuppliersData } from "@/features/suppliers/data";
import { createPurchaseSuggestionsData, draftDoses, suggestionDraft } from "@/features/purchases/suggestions-data";
import {
  allPages,
  dateLabel,
  Modal,
  selectClass,
  SupplyPage,
  useDebounced,
  useLoad,
} from "@/features/purchases/shared";
import { parseBrazilianMoney } from "@/features/purchases/money";
import { QuoteCreateForm } from "../quotes/create";
import { ResourceState } from "../quotes/common";
import { defaultFields, FieldError, numberLabel, SuggestionsTable, type DraftFields, type Product } from "./table";
import { PackageReview } from "./package-review";
import { usePackageWorkspace } from "@/features/packages/rollout";

export function PurchaseSuggestionsPage() {
  return (
    <SupplyPage title="Sugestão de compra" permission="purchases.write">
      <SuggestionsForm />
    </SupplyPage>
  );
}

function SuggestionsForm() {
  const session = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const packageWorkspace = usePackageWorkspace();
  const requestedUnit = params.get("unitId");
  const mismatch = requestedUnit && requestedUnit !== "0" && requestedUnit !== session.activeUnitId;
  const [vaccineId, setVaccineId] = useState(() => params.get("vaccineId") ?? "");
  const [name, setName] = useState("");
  const api = useMemo(
    () => ({
      suggestions: createPurchaseSuggestionsData(session),
      purchases: createPurchasesData(session),
      suppliers: createSuppliersData(session),
    }),
    [session],
  );
  const [quoting, setQuoting] = useState(false);
  const [coverage, setCoverage] = useState(
    () => params.get("coverageDays") ?? String(C.PURCHASE_SUGGESTION_DEFAULT_COVERAGE_DAYS),
  );
  const validation = C.PurchaseSuggestionQuerySchema.safeParse({
    unitId: session.activeUnitId,
    coverageDays: coverage,
  });
  const coverageDays = validation.success ? validation.data.coverageDays : null;
  const list = useLoad(
    useCallback(
      () =>
        coverageDays === null
          ? Promise.resolve(null)
          : api.suggestions.list({ unitId: session.activeUnitId, coverageDays }),
      [api, session.activeUnitId, coverageDays],
    ),
  );
  const coverageError = !validation.success
    ? validation.error.issues[0]?.message
    : problemFieldErrors(list.error).find((issue) => issue.path === "coverageDays")?.message;
  const [edits, setEdits] = useState<Record<string, DraftFields>>({});
  const [supplier, setSupplier] = useState<C.SupplierListItem | null>(null);
  const [search, setSearch] = useState("");
  const query = useDebounced(search);
  const sellers = useLoad(
    useCallback(
      () => allPages((cursor) => api.suppliers.list({ status: "active", q: query || undefined, cursor, limit: 100 })),
      [api, query],
    ),
  );
  const [expectedOn, setExpectedOn] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const latch = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [failure, setFailure] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure) errorRef.current?.focus();
  }, [failure]);
  const errors = failure?.fields ?? {};
  const allItems = [...(list.data?.items ?? [])].sort(
    (a, b) => Number(a.suggestedDoses === 0) - Number(b.suggestedDoses === 0),
  );
  const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR").trim();
  const term = normalize(name);
  const items = allItems.filter((item) =>
    vaccineId ? item.vaccineId === vaccineId : !term || normalize(item.vaccineName).includes(term),
  );
  const products = items.filter((item) => item.suggestedDoses > 0).flatMap((item) => item.products);
  const selected = products.filter((product) => {
    const fields = edits[product.id] ?? defaultFields(product);
    return Number(fields.packs) > 0 && !!fields.packPrice.trim();
  });
  const totalDoses = selected.reduce((total, product) => {
    const packs = Number((edits[product.id] ?? defaultFields(product)).packs);
    return total + (Number.isInteger(packs) ? draftDoses(packs, product.dosesPerPack) : 0);
  }, 0);
  const ready = coverageDays !== null && !!list.data && !list.loading && !list.error && products.length > 0;
  const supplierOptions = (sellers.data ?? []).filter((item) => item.status === "active");
  if (supplier && !supplierOptions.some((item) => item.id === supplier.id)) supplierOptions.unshift(supplier);

  async function submit() {
    if (latch.current || !ready) return;
    setFailure(null);
    const fields: Record<string, string> = {};
    for (const product of products) {
      const line = edits[product.id] ?? defaultFields(product);
      const packs = Number(line.packs);
      if (!Number.isInteger(packs) || packs < 0 || packs > 100000) {
        fields[`${product.id}-packs`] = "Informe de 0 a 100.000 embalagens inteiras";
      }
    }
    const lines = selected.map((product) => {
      const line = edits[product.id] ?? defaultFields(product);
      let packPrice = line.packPrice;
      try {
        packPrice = C.UnitPriceSchema.parse(parseBrazilianMoney(line.packPrice, 4));
      } catch (error) {
        fields[`${product.id}-packPrice`] = error instanceof Error ? error.message : "Informe o preço";
      }
      return { productId: product.id, packs: Number(line.packs), packPrice };
    });
    if (Object.keys(fields).length) {
      setFailure({ message: "Confira os campos indicados antes de criar o rascunho.", fields });
      return;
    }
    latch.current = true;
    setSaving(true);
    try {
      const body = suggestionDraft({
        unitId: session.activeUnitId,
        supplierId: supplier?.id ?? "",
        lines,
        expectedOn,
        notes,
      });
      const order = await api.purchases.create(body);
      if (mounted.current) router.push(`/compras/${order.id}`);
    } catch (error) {
      for (const issue of problemFieldErrors(error)) {
        const match = /^items\.(\d+)\.(\w+)$/.exec(issue.path);
        const product = match ? selected[Number(match[1])] : undefined;
        fields[product ? `${product.id}-${match![2]}` : issue.path] = issue.message;
      }
      if (mounted.current) setFailure({ message: problemMessage(error), fields });
    } finally {
      latch.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function edit(product: Product, value: Partial<DraftFields>) {
    setEdits((previous) => ({
      ...previous,
      [product.id]: { ...(previous[product.id] ?? defaultFields(product)), ...value },
    }));
  }

  return (
    <>
      <Link href="/compras" className="text-link underline">
        Voltar aos pedidos
      </Link>
      {packageWorkspace &&
        params.get("origem") === "pacotes" &&
        requestedUnit &&
        !mismatch &&
        vaccineId &&
        params.get("vaccineId") === vaccineId && (
          <PackageReview
            unitId={requestedUnit}
            vaccineId={vaccineId}
            from={params.get("from") ?? ""}
            to={params.get("to") ?? ""}
          />
        )}
      <form
        method="post"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="min-w-0 space-y-6"
      >
        {failure && (
          <div
            ref={errorRef}
            role="alert"
            tabIndex={-1}
            className="space-y-2 rounded-lg border border-danger/40 bg-danger-soft p-4 text-sm text-danger focus-visible:outline-2 focus-visible:outline-ring"
          >
            <p>{failure.message}</p>
            {Object.entries(errors).length > 0 && (
              <ul className="list-inside list-disc">
                {Object.entries(errors).map(([id, message]) => (
                  <li key={id}>{message}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        <fieldset disabled={saving} className="min-w-0 space-y-6">
          <legend className="sr-only">Preparar sugestão de compra</legend>
          <div className="surface grid gap-5 p-4 sm:grid-cols-2 sm:p-6">
            <div>
              <p className="text-sm text-muted-foreground">Unidade ativa</p>
              <p className="mt-1 text-lg font-semibold">
                {session.units.find((unit) => unit.id === session.activeUnitId)?.name}
              </p>
              <p className="mt-2 text-sm text-muted-foreground">
                Planeje a reposição e confira as quantidades antes de criar o pedido.
              </p>
            </div>
            <div className="space-y-3">
              <label htmlFor="coverageDays" className="text-sm font-medium">
                Cobertura (dias)
              </label>
              <Input
                id="coverageDays"
                type="number"
                min={7}
                max={180}
                step={1}
                value={coverage}
                onChange={(event) => setCoverage(event.target.value)}
                aria-invalid={!!coverageError}
                aria-describedby={`coverage-help${coverageError ? " coverageDays-error" : ""}`}
              />
              <p id="coverage-help" className="text-sm text-muted-foreground">
                De 7 a 180 dias. A sugestão nunca fica negativa.
              </p>
              <FieldError id="coverageDays" message={coverageError} />
              <div className="flex flex-wrap gap-2" role="group" aria-label="Atalhos de cobertura">
                {[15, 30, 60, 90].map((days) => (
                  <Button
                    key={days}
                    type="button"
                    variant="outline"
                    aria-pressed={coverageDays === days}
                    onClick={() => setCoverage(String(days))}
                  >
                    {days} dias
                  </Button>
                ))}
              </div>
            </div>
          </div>
          {mismatch && (
            <p role="status" className="rounded-xl border bg-muted p-4 text-sm">
              O link aponta para outra unidade. A previsão e os pedidos usam a unidade ativa acima. Troque de unidade no
              seletor para conferir a outra previsão.
            </p>
          )}
          {list.data && allItems.length > 0 && (
            <div className="space-y-4">
              <section className="grid gap-3 sm:grid-cols-3" aria-label="Reposição no período">
                {(
                  [
                    ["Falta antes do remanejamento", "suggestedBeforeTransfers"],
                    ["Possível remanejar", "transferable"],
                    ["Compra residual", "suggestedDoses"],
                  ] as const
                ).map(([title, key]) => (
                  <div
                    className={`surface p-4 ${key === "suggestedDoses" ? "border-primary/40 bg-primary/5" : ""}`}
                    key={key}
                  >
                    <p className="text-sm text-muted-foreground">{title}</p>
                    <p className="mt-1 text-xl font-semibold tabular-nums">
                      {items.some((item) => item.history !== "none" || item.minimum > 0 || item.demand > 0)
                        ? `${numberLabel(items.reduce((sum, item) => sum + item[key], 0))} doses`
                        : "A conferir"}
                    </p>
                  </div>
                ))}
              </section>
              <div className="flex flex-wrap items-end gap-3">
                <label className="min-w-0 flex-1 space-y-1 text-sm font-medium">
                  <span>Filtrar por vacina</span>
                  <Input
                    type="search"
                    value={
                      vaccineId ? (allItems.find((item) => item.vaccineId === vaccineId)?.vaccineName ?? "") : name
                    }
                    placeholder="Nome da vacina"
                    onChange={(event) => {
                      setVaccineId("");
                      setName(event.target.value);
                    }}
                  />
                </label>
                {(vaccineId || name) && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setVaccineId("");
                      setName("");
                    }}
                  >
                    Ver todas
                  </Button>
                )}
              </div>
              <p className="text-sm text-muted-foreground" aria-live="polite">
                {numberLabel(items.length)} de {numberLabel(allItems.length)} vacinas em {dateLabel(list.data.today)}.{" "}
                {numberLabel(items.filter((i) => i.history === "none").length)} sem saída recente.
                {(vaccineId || term) && " Os totais, o rascunho e a cotação incluem somente as vacinas exibidas."}
              </p>
              {!items.length && <p role="status">Nenhuma vacina encontrada. Revise o filtro.</p>}
            </div>
          )}
          <div className="min-h-96 min-w-0" aria-busy={list.loading}>
            <ResourceState state={list} />
            {!list.loading && !list.error && list.data?.items.length === 0 && (
              <p role="status" className="rounded-xl border p-6">
                Ainda não há dados para sugerir compras nesta unidade
              </p>
            )}
            {items.length > 0 && (
              <SuggestionsTable
                items={items}
                coverageDays={list.data!.coverageDays}
                financial={list.data!.financial}
                edits={edits}
                errors={errors}
                onEdit={edit}
              />
            )}
          </div>
          <section aria-labelledby="draft-title" className="surface space-y-5 p-4 sm:p-6">
            <h2 id="draft-title" className="text-lg font-semibold">
              Rascunho do pedido
            </h2>
            <p className="text-sm text-muted-foreground">
              Só entram linhas com embalagens e preço preenchidos. As apresentações são alternativas: escolha as que
              deseja comprar; não é necessário incluir todas. Até 50 itens por pedido.
            </p>
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <label htmlFor="supplier-search" className="text-sm font-medium">
                  Buscar fornecedor
                </label>
                <Input
                  id="supplier-search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Nome ou CNPJ"
                />
              </div>
              <div className="space-y-2">
                <label htmlFor="supplierId" className="text-sm font-medium">
                  Fornecedor
                </label>
                <select
                  id="supplierId"
                  className={selectClass}
                  value={supplier?.id ?? ""}
                  aria-required="true"
                  aria-invalid={!!errors.supplierId}
                  aria-describedby={errors.supplierId ? "supplierId-error" : undefined}
                  onChange={(event) =>
                    setSupplier(supplierOptions.find((item) => item.id === event.target.value) ?? null)
                  }
                >
                  <option value="">Selecione</option>
                  {supplierOptions.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.tradeName ?? item.corporateName}
                    </option>
                  ))}
                </select>
                <FieldError id="supplierId" message={errors.supplierId} />
              </div>
              <div className="space-y-2">
                <label htmlFor="expectedOn" className="text-sm font-medium">
                  Previsão de entrega
                </label>
                <Input
                  id="expectedOn"
                  type="date"
                  value={expectedOn}
                  onChange={(event) => setExpectedOn(event.target.value)}
                  aria-invalid={!!errors.expectedOn}
                  aria-describedby={errors.expectedOn ? "expectedOn-error" : undefined}
                />
                <FieldError id="expectedOn" message={errors.expectedOn} />
              </div>
              <div className="space-y-2">
                <label htmlFor="notes" className="text-sm font-medium">
                  Observações
                </label>
                <Textarea
                  id="notes"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  aria-invalid={!!errors.notes}
                  aria-describedby={errors.notes ? "notes-error" : undefined}
                />
                <FieldError id="notes" message={errors.notes} />
              </div>
            </div>
            {sellers.loading && (
              <p role="status" className="text-sm">
                Buscando fornecedores ativos…
              </p>
            )}
            {sellers.error ? <LoadError error={sellers.error} retry={sellers.reload} /> : null}
            {!sellers.loading && !sellers.error && sellers.data?.length === 0 && (
              <p role="status" className="text-sm">
                Nenhum fornecedor ativo encontrado nesta busca.
              </p>
            )}
            <p aria-live="polite" className="text-lg font-semibold">
              {numberLabel(selected.length)} {selected.length === 1 ? "item" : "itens"} · {numberLabel(totalDoses)}{" "}
              doses no rascunho
            </p>
            <p className="rounded-lg border bg-muted p-4 text-sm">
              O pedido nasce como rascunho e segue as alçadas de aprovação de sempre. Nada é aprovado nem enviado
              sozinho.
            </p>
            <Button type="submit" loading={saving} disabled={!ready} className="h-auto min-h-11 whitespace-normal">
              Criar rascunho do pedido
            </Button>
            <Button type="button" variant="outline" disabled={!ready} onClick={() => setQuoting(true)}>
              Pedir cotação
            </Button>
            <p className="text-sm text-muted-foreground">
              Para cotar, entram as linhas com embalagens preenchidas; o preço não é necessário.
            </p>
          </section>
        </fieldset>
      </form>
      {quoting && (
        <Modal title="Pedir cotação" onClose={() => setQuoting(false)}>
          <QuoteCreateForm
            initialItems={products
              .filter((p) => Number((edits[p.id] ?? defaultFields(p)).packs) > 0)
              .map((p) => ({ productId: p.id, packs: Number((edits[p.id] ?? defaultFields(p)).packs) }))}
          />
        </Modal>
      )}
    </>
  );
}

function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <div role="alert" className="space-y-3 rounded-lg border border-danger/40 bg-danger-soft p-4 text-sm text-danger">
      <p>{problemMessage(error)}</p>
      <Button type="button" variant="outline" onClick={retry}>
        Tentar de novo
      </Button>
    </div>
  );
}
