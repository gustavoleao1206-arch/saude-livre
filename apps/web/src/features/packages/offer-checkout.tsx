"use client";
import { useState, useCallback, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { LoadState, Notice, useCommerce, useLoad, formatMoney } from "@/features/sales/shared";
import { catalogueOf } from "./catalog-model";
import { usePackages } from "./shared";

export type ChosenOffer = {
  id: string;
  name: string;
  quote: C.PackageQuote;
};

export function PackageStart({ children }: { children: (offer?: ChosenOffer) => ReactNode }) {
  const query = useSearchParams();
  // Um rascunho que o balcão acabou de gravar mantém a seleção em memória.
  const [origin] = useState(() => new URLSearchParams(query.toString()));
  if (!origin.has("pacote") || origin.has("rascunho") || origin.has("origem") || origin.has("agendamento"))
    return children();
  return <Validate params={origin}>{children}</Validate>;
}

function Validate({ params, children }: { params: URLSearchParams; children: (offer?: ChosenOffer) => ReactNode }) {
  const { unitId, session, timezone, can } = useCommerce();
  const api = usePackages();
  const [confirmed, setConfirmed] = useState(false);
  const model = params.get("pacote")!;
  const allowed =
    C.UuidSchema.safeParse(model).success &&
    params.get("unidade") === unitId &&
    can("sales.read") &&
    can("packages.read");
  const state = useLoad(
    useCallback(async () => {
      if (!allowed) return null;
      const [item, book] = await Promise.all([api.get(model), api.offers(unitId)]);
      const origin = session.units.find((u) => u.id === unitId)!;
      const row = catalogueOf([item], book, origin, session.units)[0]!;
      const expires = params.get("ate");
      const expired =
        expires !== null &&
        (!C.IsoDateSchema.safeParse(expires).success ||
          expires < C.localDateTimeOf(new Date(book.asOf), timezone).date);
      const changes = [
        params.get("versao") !== item.current.id ? "composição ou condições" : null,
        params.get("termo") !== book.termId ? "termo" : null,
        params.get("preco") !== row.price ? "preço" : null,
        params.has("vigencia") && params.get("vigencia") !== row.validFrom ? "vigência da tabela" : null,
      ].filter(Boolean);
      const offer: ChosenOffer | null =
        row.ready && book.termId && row.price && row.validFrom
          ? {
              id: item.id,
              name: item.name,
              quote: {
                unitId,
                versionId: item.current.id,
                termId: book.termId,
                price: row.price,
                validFrom: row.validFrom,
                expires,
              },
            }
          : null;
      return { offer, changes, expired, row };
    }, [allowed, api, model, unitId, session.units, params, timezone]),
  );
  const data = state.data;
  if (data?.offer && !data.expired && (!data.changes.length || confirmed)) return children(data.offer);
  return (
    <section className="space-y-4 rounded-xl border bg-card p-5">
      <LoadState state={state} />
      {!allowed ? (
        <Notice>Confira o acesso e a unidade de origem da oferta.</Notice>
      ) : (
        data &&
        (data.expired ? (
          <Notice>A proposta venceu. Confira os valores atuais no catálogo antes de iniciar outra venda.</Notice>
        ) : !data.offer ? (
          <Notice>O pacote ainda não pode ser vendido. {data.row.reasons.join(" · ")}</Notice>
        ) : (
          <>
            <h2 className="text-lg font-semibold">A oferta mudou</h2>
            <p role="alert">Confira as alterações em {data.changes.join(", ")} antes de continuar.</p>
            <p>
              {data.offer.name} · Versão {data.row.p.current.number} · {formatMoney(data.offer.quote.price)}
            </p>
            <p>{data.row.items.map((i) => i.doses + " × " + i.name).join(" · ")}</p>
            <p>
              {data.row.p.current.usageMonths
                ? data.row.p.current.usageMonths + " meses para usar as doses"
                : "Sem prazo de uso"}
            </p>
            <Link className="me-3 text-link underline" href="/pacotes/termo" target="_blank" rel="noopener">
              Conferir termo
            </Link>
            <Button onClick={() => setConfirmed(true)}>Usar condições atuais</Button>
          </>
        ))
      )}
      <div>
        <Link href="/pacotes" className="text-link underline">
          Voltar ao catálogo
        </Link>
      </div>
    </section>
  );
}

/** A revisão mantém a venda e o beneficiário. Só troca os termos do rascunho depois da conferência. */
export function ReviewQuote({
  model,
  quote,
  accept,
}: {
  model: string;
  quote: C.PackageQuote;
  accept: (next: C.PackageQuote) => void;
}) {
  const [open, show] = useState(false);
  const { can } = useCommerce();
  if (!can("packages.read")) return <Notice>Peça ao responsável pelo catálogo para conferir a proposta.</Notice>;
  return (
    <section className="rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>
          Proposta · {formatMoney(quote.price)}
          {quote.expires && " · até " + quote.expires.split("-").reverse().join("/")}
        </p>
        <Button type="button" variant="outline" aria-expanded={open} onClick={() => show(!open)}>
          {open ? "Fechar conferência" : "Revisar proposta"}
        </Button>
      </div>
      {open && (
        <CurrentQuote
          model={model}
          quote={quote}
          accept={(next) => {
            accept(next);
            show(false);
          }}
        />
      )}
    </section>
  );
}
function CurrentQuote({
  model,
  quote,
  accept,
}: {
  model: string;
  quote: C.PackageQuote;
  accept: (next: C.PackageQuote) => void;
}) {
  const { session, unitId, timezone } = useCommerce();
  const api = usePackages();
  const state = useLoad(
    useCallback(async () => {
      const [item, book] = await Promise.all([api.get(model), api.offers(unitId)]);
      const unit = session.units.find((u) => u.id === unitId)!;
      const row = catalogueOf([item], book, unit, session.units)[0]!;
      const today = C.localDateTimeOf(new Date(book.asOf), timezone).date;
      const expired = !!quote.expires && quote.expires < today;
      const updated =
        row.ready && book.termId && row.price && row.validFrom
          ? {
              unitId,
              versionId: item.current.id,
              termId: book.termId,
              price: row.price,
              validFrom: row.validFrom,
              expires: expired ? today : quote.expires,
            }
          : null;
      return { row, expired, updated };
    }, [api, model, unitId, session.units, timezone, quote]),
  );
  if (!state.data) return <LoadState state={state} />;
  const { row, expired, updated } = state.data;
  if (!updated) return <Notice>{row.reasons.join(" · ") || "Oferta indisponível. Consulte o catálogo."}</Notice>;
  const changed =
    expired ||
    updated.termId !== quote.termId ||
    updated.price !== quote.price ||
    updated.versionId !== quote.versionId ||
    updated.validFrom !== quote.validFrom;
  return (
    <div className="grid gap-2 border-t pt-3">
      <strong>
        {row.p.name} · v{row.p.current.number} · {formatMoney(updated.price)}
      </strong>
      <p>{row.items.map((i) => i.doses + " × " + i.name).join(" · ")}</p>
      <p>Uso após a venda · {row.p.current.usageMonths ? row.p.current.usageMonths + " meses" : "Sem prazo"}</p>
      {expired && (
        <p role="alert">
          A proposta venceu. A nova proposta valerá somente até hoje, {updated.expires?.split("-").reverse().join("/")}.
        </p>
      )}
      {updated.termId !== quote.termId && (
        <p role="alert">O termo mudou. Confira a versão publicada antes de continuar.</p>
      )}
      {updated.versionId !== quote.versionId && (
        <p role="alert">A composição ou as condições mudaram. Revise o pacote no catálogo.</p>
      )}
      <div className="flex flex-wrap gap-4">
        <Link href="/pacotes/termo" target="_blank" rel="noopener" className="text-link underline">
          Conferir termo
        </Link>
        <Link href="/pacotes" target="_blank" rel="noopener" className="text-link underline">
          Abrir catálogo
        </Link>
      </div>
      {changed ? (
        <Button className="h-auto min-h-11 whitespace-normal" type="button" onClick={() => accept(updated)}>
          Conferi e quero atualizar o rascunho
        </Button>
      ) : (
        <p>As condições continuam vigentes.</p>
      )}
    </div>
  );
}
