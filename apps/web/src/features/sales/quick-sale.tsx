"use client";
import { UsePackageDose } from "@/features/packages/use-package-dose";
import { usePackages } from "@/features/packages/shared";
import { usePackageWorkspace } from "@/features/packages/rollout";
import { ReviewQuote, type ChosenOffer } from "@/features/packages/offer-checkout";
import { Fragment, Suspense, useState, useEffect, useMemo, useRef, useCallback, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { createAppointmentsData } from "@/features/appointments/data";
import { CatalogReturn, catalogArrival } from "@/features/catalog/workspace/arrival";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { allPages, dateTime, LoadState, Notice, useCommerce, useLoad } from "./shared";
import { readShortcut } from "./quick-sale-shortcut";
import { saleContext } from "./quick-sale-data";
import { AgreementPicker, useAgreements } from "./quick-sale-agreement";
import {
  agreementPrices,
  recheckAgreement,
  appointmentRows,
  asCart,
  asPerson,
  available,
  contractPrices,
  countLabel,
  itemIssues,
  itemKey,
  matchingRights,
  newRow,
  quote,
  type Cart,
  type Contexts,
  type Person,
  type Row,
} from "./quick-sale-model";
import { isConflict, useDraftGuard, useSaleDraft } from "./use-sale-draft";
import { Commitments, Identification } from "./quick-sale-people";
import { CartItem, ItemFinder } from "./quick-sale-items";
import { SaleReview, Summary } from "./quick-sale-summary";
import { usePdv } from "./rollout";
import { DosesOnly, UsedDoses, useEditorDoses } from "./pdv/used-doses";
import { withUsed } from "./pdv/doses";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";
import { arrivingPatient, recordHref } from "@/features/patients/redesign/return";
import type { OpenRecord } from "@/features/packages/contract/parties";

export function QuickSale({ id, offer }: { id?: string; offer?: ChosenOffer }) {
  return (
    <Suspense fallback={<p>Carregando venda…</p>}>
      <StartSale key={id ?? offer?.id} id={id} offer={offer} />
    </Suspense>
  );
}
type Seed = {
  offer?: ChosenOffer;
  sale?: C.Sale;
  cart: Cart;
  person: Person | null;
  packageId?: string;
  info?: string;
};

function StartSale({ id, offer }: { id?: string; offer?: ChosenOffer }) {
  const params = useSearchParams();
  const { session, unitId, sales, can, patients, timezone } = useCommerce();
  // A gravação automática inclui o id na URL sem desmontar o carrinho aberto.
  const [start] = useState(() => ({
    draft: id ?? params.get("rascunho"),
    appointment: params.get("agendamento"),
    origin: params.get("origem"),
    catalog: catalogArrival(params, session),
    arriving: arrivingPatient(params),
  }));
  const state = useLoad(
    useCallback(async (): Promise<Seed> => {
      const forbidden = () => new ProblemError(problemFromCode("access.forbidden"));
      // (ADR-0065) Quem acabou de ser cadastrado a partir daqui. Sem conseguir ler, a venda abre do mesmo jeito.
      const arrived =
        start.arriving && can("patients.read") ? await patients.get(start.arriving).catch(() => undefined) : undefined;
      const newcomer = arrived?.isPatient && arrived.status === "active" ? asPerson(arrived) : null;
      if (start.draft) {
        const sale = await sales.get(start.draft);
        if (sale.unitId !== unitId) throw forbidden();
        return {
          sale,
          cart: asCart(sale),
          person: newcomer ?? sale.items.find((i) => i.beneficiary)?.beneficiary ?? null,
        };
      }
      const cart = asCart();
      if (offer) {
        cart.rows = [
          {
            ...newRow({ itemKind: "package", itemId: offer.id, itemName: offer.name }, idempotencyKey(), null),
            packageQuote: offer.quote,
          },
        ];
        return {
          cart,
          person: null,
          offer,
          info: "Pacote do catálogo · Confira o beneficiário e o pagador antes de cobrar.",
        };
      }
      if (start.appointment) {
        if (!can("appointments.read") || !can("patients.read") || !can("sales.read")) throw forbidden();
        const a = await createAppointmentsData(session).get(start.appointment);
        if (a.unitId !== unitId) throw forbidden();
        const [patient, context] = await Promise.all([patients.get(a.patient.id), saleContext(session, a.patient.id)]);
        if (!patient.isPatient || patient.status !== "active") throw forbidden();
        const person = asPerson(patient);
        cart.rows = appointmentRows(a, context, person, C.localDateTimeOf(new Date(), timezone).date);
        const summary = cart.rows.length
          ? countLabel(cart.rows.length, "item", "itens") + " em aberto. Confira as doses antes de continuar."
          : "Nenhuma dose a importar. Confira os compromissos e direitos já contratados.";
        return { cart, person, info: "Agenda · " + dateTime(a.startsAt, timezone) + " · " + summary };
      }
      if (start.origin) {
        if (!can("patients.read")) throw forbidden();
        const source = readShortcut(session, start.origin);
        if (!source)
          return {
            cart,
            person: null,
            info: "O atalho expirou. Selecione o paciente para consultar os direitos novamente.",
          };
        const patient = await patients.get(source.personId);
        if (!patient.isPatient || patient.status !== "active") throw forbidden();
        return { cart, person: asPerson(patient), packageId: source.saleItemId };
      }
      // (ADR-0060) A vacina escolhida no catálogo entra no carrinho com o preço da tabela. Nada é gravado até aqui.
      const vaccineId = start.catalog?.vaccineId;
      if (vaccineId) {
        const { items } = await sales.currentPrices({ unitId });
        const found = items.find((p) => p.itemKind === "vaccine" && p.itemId === vaccineId);
        if (!found)
          return {
            cart,
            person: null,
            info: "A vacina do catálogo está sem preço nesta unidade e não entrou na venda.",
          };
        cart.rows = [newRow(found, idempotencyKey(), null)];
        return { cart, person: null, info: `${found.itemName} veio do catálogo · Escolha quem vai receber a dose.` };
      }
      return { cart, person: newcomer };
    }, [start, sales, can, patients, session, unitId, timezone, offer]),
  );
  const seed = state.data;
  if (!seed)
    return (
      <>
        <LoadState state={state} />
        {!!state.error && (
          <Link className="text-link underline" href="/vendas">
            Voltar ao balcão
          </Link>
        )}
      </>
    );
  if (seed.sale && seed.sale.status !== "draft")
    return (
      <Notice>
        {C.SALE_STATUS_LABELS[seed.sale.status]} ·{" "}
        <Link className="underline" href={`/vendas/${seed.sale.id}`}>
          Abrir venda
        </Link>
      </Notice>
    );
  return (
    <>
      {!start.draft && <CatalogReturn arrival={start.catalog} />}
      <Editor seed={seed} />
    </>
  );
}

function useTables(cart: Cart) {
  const { can, companies, unitId, sales } = useCommerce();
  const { customerKind, contractId } = cart;
  const company = customerKind === "company";
  const table = useLoad(useCallback(() => sales.currentPrices({ unitId }), [sales, unitId]));
  const contracts = useLoad(
    useCallback(
      async () =>
        company && can("companies.read")
          ? (await allPages((cursor) => companies.contracts({ unitId, status: "active", cursor }))).filter(
              (c) => c.inForce && c.payer === "company" && c.units.some((u) => u.id === unitId),
            )
          : [],
      [can, companies, unitId, company],
    ),
  );
  const contract = useLoad(
    useCallback(
      async () => (company && contractId && can("companies.read") ? companies.contract(contractId) : null),
      [can, companies, company, contractId],
    ),
  );
  const active = contract.data?.inForce && contract.data.units.some((u) => u.id === unitId) ? contract.data : null;
  const agreements = useAgreements(cart);
  const agreement = agreements.data?.find((a) => a.contractId === cart.agreement?.contractId);
  const prices = useMemo(
    () =>
      company ? (active ? contractPrices(active, unitId) : []) : agreementPrices(table.data?.items ?? [], agreement),
    [company, active, table.data, agreement, unitId],
  );
  return {
    table,
    contract,
    contracts,
    active,
    agreements,
    agreement,
    prices,
    limit: table.data?.discountLimitPercent ?? "0.00",
  };
}

// Não soma saldos de respostas diferentes. A chave vazia representa venda sem beneficiário individual.
function useContexts(cart: Cart, person: Person | null, others: readonly string[]) {
  const { can, session } = useCommerce();
  const personal = can("patients.read") && can("sales.read");
  const persons = personal
    ? [
        ...new Set([person?.personId, ...cart.rows.map((r) => r.beneficiary?.personId), ...others].filter(Boolean)),
      ].sort()
    : [];
  if (!persons.length && personal && cart.payer) persons.push(cart.payer.personId);
  if (!persons.length || cart.rows.some((r) => r.itemKind === "vaccine" && !r.beneficiary)) persons.push("");
  const ids = persons.join(",");
  const load = useCallback(async () => {
    const map = new Map<string, C.SaleContext>();
    const list = ids.split(",");
    for (let i = 0; i < list.length; i += 4) {
      await Promise.all(
        list.slice(i, i + 4).map(async (id) => {
          map.set(id, await saleContext(session, id || undefined));
        }),
      );
    }
    return { map, checkedAt: new Date().toISOString() };
  }, [ids, session]);
  const state = useLoad(load);
  return { state, load };
}

function warnings(cart: Cart, contexts: Contexts, id: string, compositions?: Map<string, string[]>) {
  const messages = new Set<string>();
  const seen = new Set<string>();
  for (const r of cart.rows) {
    const data = contexts.get(r.beneficiary?.personId ?? "");
    if (matchingRights(r, data, compositions?.get(r.itemId)).length)
      messages.add(r.itemName + " · " + r.beneficiary?.name + " já tem uma compra com saldo de doses.");
    if (r.itemKind !== "service") {
      const key = itemKey(r) + ":" + r.beneficiary?.personId;
      if (seen.has(key)) messages.add(r.itemName + " aparece mais de uma vez para o mesmo beneficiário.");
      seen.add(key);
    }
  }
  for (const c of contexts.values()) {
    if (c.truncated) messages.add("A consulta de compromissos está parcial. Confira o cadastro antes de prosseguir.");
    if (c.drafts.some((d) => d.id !== id))
      messages.add("Outro rascunho foi encontrado para o mesmo atendimento. Confira antes de prosseguir.");
  }
  return [...messages];
}

function observeConnection(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}
function Editor({ seed }: { seed: Seed }) {
  const { can, unitId, session, sales, timezone } = useCommerce();
  const router = useRouter();
  const [cart, setCart] = useState(() => recheckAgreement(seed.cart, seed.cart, null, seed.person)),
    [person, setPerson] = useState(seed.person);
  const [info, setInfo] = useState(seed.info);
  const [outcome, setOutcome] = useState<C.Sale>();
  const [review, setReview] = useState<{ sale: C.Sale; overlap: string[]; approval: boolean }>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>();
  const [reprice, setReprice] = useState(false);
  const running = useRef(false);
  const live = useRef(false);
  const online = useSyncExternalStore(
    observeConnection,
    () => navigator.onLine,
    () => true,
  );
  const company = cart.customerKind === "company";
  const { table, contracts, contract, agreements, agreement, prices, limit, active } = useTables(cart);
  const pack = usePackages();
  const enhanced = usePackageWorkspace();
  const packageIds =
    enhanced && can("packages.read")
      ? [...new Set(cart.rows.filter((r) => r.itemKind === "package").map((r) => r.itemId))].sort().join(",")
      : "";
  const compositions = useLoad(
    useCallback(async () => {
      const map = new Map<string, string[]>();
      const ids = packageIds ? packageIds.split(",") : [];
      for (let at = 0; at < ids.length; at += 4) {
        await Promise.all(
          ids.slice(at, at + 4).map(async (id) => {
            const data = await pack.get(id);
            map.set(
              id,
              data.current.items.map((i) => i.vaccineId),
            );
          }),
        );
      }
      return map;
    }, [packageIds, pack]),
  );
  const hasOffer = cart.rows.some((r) => r.packageQuote);
  const stale =
    !!table.data &&
    cart.rows.some(
      (r) =>
        r.packageQuote &&
        !prices.some(
          (p) =>
            p.itemKind === "package" &&
            p.itemId === r.itemId &&
            // Pelo convênio, vale o preço do contrato: a proposta do catálogo não se aplica.
            (!!p.agreement || p.price === r.packageQuote?.price),
        ),
    );
  const needsComposition = !!packageIds && !compositions.data;
  const pdv = usePdv();
  const doses = useEditorDoses(pdv);
  const { state, load } = useContexts(cart, person, doses.people);
  const contexts: Contexts = state.data?.map ?? new Map();
  const selected = contexts.get(person?.personId ?? "") ?? contexts.get("") ?? contexts.values().next().value;
  const stockIssues = itemIssues(cart.rows, contexts);
  const contracting = usePatientRedesign();
  const value = useMemo(
    () => quote(cart, prices, limit, unitId, contracting),
    [cart, prices, limit, unitId, contracting],
  );
  const conflict = isConflict(error);
  const draft = useSaleDraft(
    seed.sale,
    cart,
    value,
    prices,
    !online ||
      !!stale ||
      needsComposition ||
      !!review ||
      busy ||
      !!outcome ||
      reprice ||
      conflict ||
      !!table.error ||
      !!contract.error,
  );
  const blocked = conflict || draft.conflict;
  const lock = busy || draft.uncertain || blocked;
  const invalidContract = company && cart.contractId && !active;
  const invalidAgreement = !!cart.agreement && !agreement;
  const block = stale
    ? "O preço mudou. Use Revisar proposta no item do carrinho."
    : needsComposition
      ? "Confira a composição dos pacotes."
      : !online
        ? "Aguardando conexão para salvar ou confirmar."
        : reprice
          ? "Revise a tabela e salve o rascunho novamente."
          : invalidContract
            ? "O contrato não está vigente nesta unidade."
            : invalidAgreement && !agreements.error
              ? agreements.loading
                ? "Conferindo o convênio."
                : "O convênio não vale hoje nesta unidade."
              : table.error || contract.error || (cart.agreement && agreements.error)
                ? "Confira a tabela de preços."
                : state.error || !state.data
                  ? "Confira a disponibilidade da unidade."
                  : stockIssues.size
                    ? "Confira os itens sinalizados antes de continuar."
                    : undefined;
  useDraftGuard(!outcome && !blocked && (draft.changed || draft.uncertain), !outcome && (busy || draft.saving));
  const { reload: reloadContext } = state,
    { reload: reloadTable } = table,
    { reload: reloadContract } = contract,
    { reload: reloadContracts } = contracts,
    { reload: reloadAgreements } = agreements;
  const refresh = useCallback(() => {
    reloadContext();
    reloadTable();
    reloadContract();
    reloadContracts();
    reloadAgreements();
  }, [reloadContext, reloadTable, reloadContract, reloadContracts, reloadAgreements]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (review || busy || outcome) return;
    const visible = () => {
      if (document.visibilityState !== "hidden" && navigator.onLine) refresh();
    };
    const timer = window.setInterval(visible, 60000);
    window.addEventListener("focus", visible);
    window.addEventListener("online", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", visible);
      window.removeEventListener("online", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh, review, busy, outcome]);
  function edit(patch: Partial<Cart>, selected = person) {
    setError(undefined);
    setCart((current) => recheckAgreement(current, { ...current, ...patch }, person, selected));
  }
  /** Com o convênio escolhido, o item coberto sai pelo preço dele: o desconto que havia é tirado. */
  function agree(next: { contractId: string; confirmed: boolean } | null) {
    const offer = agreements.data?.find((a) => a.contractId === next?.contractId);
    const covered = new Set(offer?.items.map(itemKey));
    const rows = cart.rows.map((r) => (covered.has(itemKey(r)) ? { ...r, discount: { ...r.discount, value: "" } } : r));
    edit({
      agreement: next,
      rows,
      ...(rows.some((r) => covered.has(itemKey(r))) && { discount: { ...cart.discount, value: "" } }),
    });
  }
  function choose(next: Person | null) {
    setPerson(next);
    if (next && !company)
      edit(
        { rows: cart.rows.map((r) => (r.itemKind !== "service" && !r.beneficiary ? { ...r, beneficiary: next } : r)) },
        next,
      );
  }
  /** A dose já paga entra no lugar de uma cobrança: sai uma dose da linha, nunca a linha inteira por engano. */
  function takeDose(id: string, row?: Row) {
    if (!doses.add(id)) {
      setInfo("Este atendimento já tem o máximo de doses escolhidas. Encaminhe estas antes de escolher outras.");
      return;
    }
    if (!row) return;
    const left = Number(row.quantity) - 1;
    edit({
      rows:
        left >= 1
          ? cart.rows.map((r) => (r.key === row.key ? { ...r, quantity: String(left) } : r))
          : cart.rows.filter((r) => r.key !== row.key),
    });
  }
  /** O rascunho saiu, e a escolha das doses fica. */
  function discarded() {
    if (window.location.pathname.endsWith("/vendas/nova")) {
      draft.forget();
      window.history.replaceState(null, "", withUsed("/vendas/nova", doses.ids));
    } else router.replace(withUsed("/vendas/nova", doses.ids));
  }
  function complete(sale: C.Sale) {
    if (!live.current) return;
    setOutcome(sale);
    const owes = sale.billing === "counter" && C.moneyToCents(sale.openBalance) > 0n;
    // No PDV, o atendimento continua na mesma área, com ou sem saldo a receber (ADR-0063).
    const stay = sale.status === "confirmed" && (pdv || owes);
    const href = `/vendas/${sale.id}${stay ? "?acao=receber" : ""}`;
    router.replace(pdv && stay ? withUsed(href, doses.ids) : href);
  }
  async function run(action: () => Promise<void>) {
    if (running.current || draft.saving || blocked) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      if (live.current) {
        setReview(undefined);
        setError(e);
        if (e instanceof ProblemError && e.code === "sale.price_changed") setReprice(true);
        refresh();
      }
    } finally {
      running.current = false;
      if (live.current) setBusy(false);
    }
  }
  async function importAppointment(id: string) {
    if (!person || !can("appointments.read")) return;
    const [a, c] = await Promise.all([createAppointmentsData(session).get(id), saleContext(session, person.personId)]);
    if (!live.current) return;
    const rows = appointmentRows(a, c, person, C.localDateTimeOf(new Date(), timezone).date).filter(
      (next) => !cart.rows.some((r) => r.sourceAppointmentItemId === next.sourceAppointmentItemId),
    );
    if (!rows.length) setInfo("Nenhum item novo para vender. Confira o carrinho e as doses já contratadas.");
    else if (rows.length + cart.rows.length > C.MAX_SALE_ITEMS)
      setInfo("A importação ultrapassaria o limite de itens por venda.");
    else {
      edit({ rows: [...cart.rows, ...rows] });
      setInfo(
        countLabel(rows.length, "item trazido", "itens trazidos") +
          " da agenda. Confira o beneficiário e a previsão de atendimento.",
      );
    }
    reloadContext();
  }
  /** Abre a ficha para vincular ou corrigir. Com o rascunho salvo, volta para ele; sem como salvar, usa outra aba. */
  const openRecord: OpenRecord = (personId, focus) => {
    if (!value.input || block || draft.priceChanged || lock || draft.saving) {
      window.open(recordHref(personId, undefined, focus), "_blank", "noopener");
      return;
    }
    void run(async () => {
      const sale = await draft.save();
      if (sale && live.current) router.push(recordHref(personId, { place: "orcamento", sale: sale.id }, focus));
    });
  };
  /** Sem nada no carrinho não há o que salvar: a ficha abre aqui e a volta já traz a pessoa. */
  const newRecord = () => {
    const empty = !draft.sale && !cart.rows.length && !cart.payer && !person && !cart.notes.trim() && !lock;
    if (empty) router.push(recordHref(null, { place: "orcamento" }));
    else openRecord(null);
  };
  async function save() {
    const result = await draft.save(reprice || draft.priceChanged);
    if (result && live.current) {
      setReprice(false);
      reloadContext();
    }
  }
  async function proceed() {
    if (!value.input || block || draft.priceChanged || draft.uncertain) return;
    const sale = await draft.save();
    if (!sale || !live.current) return;
    if (sale.status !== "draft") {
      complete(sale);
      return;
    }
    if (
      sale.total !== value.totals?.total ||
      sale.items.some((i) => prices.find((p) => itemKey(p) === itemKey(i))?.price !== i.listPrice)
    )
      throw new ProblemError(problemFromCode("sale.price_changed"));
    if (hasOffer) {
      const book = await pack.offers(unitId);
      const today = C.localDateTimeOf(new Date(book.asOf), timezone).date;
      for (const line of sale.items) {
        const q = line.priceSource ? undefined : line.packageQuote;
        if (!q) continue;
        const active = book.packages.find((p) => p.id === line.itemId);
        if (
          book.termId !== q.termId ||
          active?.price !== q.price ||
          active.validFrom !== q.validFrom ||
          (q.expires && q.expires < today) ||
          line.package?.versionId !== q.versionId
        )
          throw new ProblemError(
            problemFromCode("sale.price_changed", {
              detail: "A oferta mudou ou venceu. Use Revisar proposta no item do carrinho.",
            }),
          );
      }
    }
    const { map: latest } = await load();
    if (!live.current) return;
    const issues = itemIssues(cart.rows, latest);
    if (issues.size) throw new ProblemError(problemFromCode("validation_failed", { detail: [...issues.values()][0] }));
    setReview({ sale, overlap: warnings(cart, latest, sale.id, compositions.data), approval: value.totals.approval });
  }
  async function confirm() {
    if (!review) return;
    const { id, version } = review.sale;
    try {
      const result = await sales.confirm(id, { version });
      complete(result);
    } catch (e) {
      // Quando se perde a resposta, o registro existente é a fonte do resultado. Nunca iniciar outra venda.
      const current = await sales.get(id).catch(() => null);
      if (current && current.status !== "draft") {
        complete(current);
        return;
      }
      throw e;
    }
  }
  if (outcome)
    return (
      <Notice>
        {C.SALE_STATUS_LABELS[outcome.status]} ·{" "}
        <Link href={`/vendas/${outcome.id}`} className="underline">
          Abrir venda
        </Link>
      </Notice>
    );
  const people = new Map<string, Person>();
  if (person) people.set(person.personId, person);
  for (const r of cart.rows) if (r.beneficiary) people.set(r.beneficiary.personId, r.beneficiary);
  return (
    <div className="grid min-w-0 gap-4 pb-28 text-sm lg:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)] lg:items-start lg:pb-0">
      <fieldset disabled={lock} className="min-w-0 space-y-4">
        {!online && (
          <p role="alert" className="rounded-lg bg-warning-soft p-3 text-warning">
            Sem conexão. Mantenha esta aba aberta para preservar a edição até o próximo salvamento.
          </p>
        )}
        {info && (
          <p role="status" className="rounded-lg bg-muted p-3">
            {info}
          </p>
        )}
        <Identification
          cart={cart}
          person={person}
          choose={choose}
          edit={edit}
          locked={!!draft.sale || draft.saving}
          contracts={contracts.data ?? []}
          contract={active}
          records={contracting ? { open: openRecord, create: newRecord } : undefined}
        >
          {!company && (
            <AgreementPicker agreements={agreements.data ?? []} state={agreements} cart={cart} choose={agree} />
          )}
        </Identification>
        {company && (
          <>
            <LoadState state={contracts} />
            <LoadState state={contract} />
            {invalidContract && !contract.loading && <Notice>Contrato indisponível nesta unidade.</Notice>}
          </>
        )}
        {person && contexts.get(person.personId) && (
          <Commitments
            person={person}
            context={contexts.get(person.personId)!}
            saleId={draft.sale?.id}
            focusPackage={seed.person?.personId === person.personId ? seed.packageId : undefined}
            importAppointment={(id) => void run(() => importAppointment(id))}
            busy={busy || draft.saving}
            used={doses.ids}
            use={pdv ? (id) => takeDose(id) : undefined}
          />
        )}
        {pdv && <UsedDoses doses={doses} />}
        <div className="surface min-w-0 space-y-4 p-4">
          <LoadState state={table} />
          {!!packageIds && <LoadState state={compositions} />}
          {(stale || reprice) && hasOffer && (
            <Link className="text-link underline" href="/pacotes">
              Revisar oferta no catálogo
            </Link>
          )}
          <LoadState state={state} />
          <ItemFinder
            key={cart.customerKind}
            prices={prices}
            stocks={selected?.vaccines ?? []}
            company={company}
            beneficiary={person}
            full={cart.rows.length >= C.MAX_SALE_ITEMS}
            add={(choice) => {
              const row = newRow(choice, idempotencyKey(), person);
              edit({ rows: [...cart.rows, row] });
            }}
          />
          {!cart.rows.length && (
            <p className="text-sm text-muted-foreground">
              Busque um item para começar. A leitura do código consulta a apresentação cadastrada.
            </p>
          )}
          {cart.rows.map((row, i) => {
            const context = contexts.get(row.beneficiary?.personId ?? "");
            const stock = context?.vaccines.find((v) => v.vaccineId === row.itemId);
            const canApply =
              !!stock &&
              available(stock) > 0 &&
              (!row.sourceAppointmentItemId ||
                !!context?.appointments.some(
                  (a) =>
                    ["arrived", "in_service"].includes(a.status) &&
                    a.itemIds.includes(row.sourceAppointmentItemId!) &&
                    C.localDateTimeOf(new Date(a.startsAt), timezone).date ===
                      C.localDateTimeOf(new Date(), timezone).date,
                ));
            const change = (patch: Partial<Row>) =>
              edit({ rows: cart.rows.map((r) => (r.key === row.key ? { ...r, ...patch } : r)) });
            return (
              <Fragment key={row.key}>
                <CartItem
                  row={row}
                  index={i + 1}
                  prices={prices}
                  stock={stock}
                  company={company}
                  change={change}
                  remove={() => edit({ rows: cart.rows.filter((r) => r.key !== row.key) })}
                  split={
                    row.itemKind === "vaccine" &&
                    !row.sourceAppointmentItemId &&
                    !row.discount.value &&
                    Number(row.quantity) > 1 &&
                    Number.isInteger(Number(row.quantity)) &&
                    Number(row.quantity) <= C.MAX_DOSES_PER_ITEM &&
                    cart.rows.length < C.MAX_SALE_ITEMS
                      ? () => {
                          const rows = [...cart.rows];
                          rows.splice(
                            i,
                            1,
                            { ...row, quantity: String(Number(row.quantity) - 1) },
                            newRow(row, idempotencyKey(), row.beneficiary),
                          );
                          edit({ rows });
                        }
                      : undefined
                  }
                  availablePeople={[...people.values()]}
                  total={value.totals?.lines[i]}
                  duplicate={!!matchingRights(row, context, compositions.data?.get(row.itemId)).length}
                  canApply={canApply}
                  canIdentify={can("patients.read")}
                  payer={cart.payer}
                  setPayer={(payer) => edit({ payer })}
                  openRecord={openRecord}
                  problem={stockIssues.get(row.key)}
                />
                {row.packageQuote && !prices.find((p) => itemKey(p) === itemKey(row))?.agreement && (
                  <ReviewQuote
                    model={row.itemId}
                    quote={row.packageQuote}
                    accept={(next) => {
                      change({ packageQuote: next });
                      setReprice(false);
                      refresh();
                      compositions.reload();
                    }}
                  />
                )}
                {row.beneficiary && (
                  <UsePackageDose
                    personId={row.beneficiary.personId}
                    rights={matchingRights(row, context, compositions.data?.get(row.itemId)).filter(
                      (r) => !doses.ids.includes(r.id),
                    )}
                    use={pdv && row.itemKind === "vaccine" ? (id) => takeDose(id, row) : undefined}
                  />
                )}
              </Fragment>
            );
          })}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
            <details className="min-w-0 flex-1 basis-44" open={!!seed.sale?.notes || undefined}>
              <summary className="cursor-pointer py-2 text-sm font-medium">Observações</summary>
              <Textarea
                aria-label="Observações da venda"
                value={cart.notes}
                onChange={(e) => edit({ notes: e.target.value })}
                maxLength={500}
              />
            </details>
            <div className="space-y-1 text-right">
              <Button size="sm" variant="ghost" onClick={refresh} disabled={!online || state.loading || table.loading}>
                <RefreshCw aria-hidden />
                Atualizar preços e saldo
              </Button>
              {state.data && (
                <p className="text-xs text-muted-foreground">Posição · {dateTime(state.data.checkedAt, timezone)}</p>
              )}
            </div>
          </div>
        </div>
      </fieldset>
      {pdv && !cart.rows.length && doses.ids.length > 0 && !draft.uncertain && !blocked ? (
        <DosesOnly doses={doses} draft={draft.sale} saving={draft.saving} discarded={discarded} />
      ) : (
        <Summary
          cart={cart}
          draft={draft}
          quote={value}
          limit={limit}
          agreed={cart.rows.some((r) => prices.some((p) => p.agreement && itemKey(p) === itemKey(r)))}
          changeDiscount={(discount) => edit({ discount })}
          block={block}
          busy={busy}
          online={online}
          error={error}
          conflict={blocked}
          completed={complete}
          save={() => void run(save)}
          proceed={() => void run(proceed)}
        />
      )}
      {review && (
        <SaleReview
          sale={review.sale}
          overlap={review.overlap}
          approve={review.approval}
          busy={busy}
          online={online}
          onClose={() => setReview(undefined)}
          confirm={() => void run(confirm)}
        />
      )}
    </div>
  );
}
