"use client";
import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ArrowRight, CheckCircle2, CircleAlert, ClipboardList, FileText, Printer, ShoppingBag } from "lucide-react";
import { currency } from "./plan-model";
import { localDateTimeOf, moneyToCents, type VaccinePackage } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { NetworkBrand } from "@/components/shell/network-brand";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import { formatMoney, useCommerce, useLoad, LoadState } from "@/features/sales/shared";
import { formatDate, formatDateTimeIn } from "@/lib/format";
import { ageRange, usePackages } from "./shared";
import { catalogueOf, proposalOf, quantity, validity, type CatalogRow, type PublicProposal } from "./catalog-model";
import "@/features/sales/print.css";

export function SellPackage({ row, primary = false, until }: { row: CatalogRow; primary?: boolean; until?: string }) {
  const { can } = useCommerce();
  if (!row.href || !can("sales.write") || !can("sales.read")) return null;
  return (
    <Button asChild variant={primary ? "default" : "outline"} className="min-h-10">
      <Link
        prefetch={false}
        href={until ? row.href + "&ate=" + encodeURIComponent(until) : row.href}
        aria-label={`Vender pacote ${row.p.name}`}
      >
        <ShoppingBag aria-hidden />
        Vender pacote
      </Link>
    </Button>
  );
}

export function OfferState({ row }: { row: CatalogRow }) {
  const Icon = row.ready ? CheckCircle2 : CircleAlert;
  return (
    <div className="min-w-0 space-y-1 text-xs">
      <span
        className={`inline-flex items-start gap-1.5 rounded-md px-2 py-1 font-medium ${row.ready ? "bg-success-soft text-success" : row.p.status === "active" ? "bg-warning-soft text-warning" : "bg-muted text-muted-foreground"}`}
      >
        <Icon className="mt-px size-3.5 shrink-0" aria-hidden />
        {row.ready ? "Liberado para venda" : row.reasons[0]}
      </span>
      {row.ready && (
        <p className="text-muted-foreground">{row.today ? "Disponível hoje" : "Verificar estoque para hoje"}</p>
      )}
    </div>
  );
}

function OfferPaper({ proposal: p, logoUrl }: { proposal: PublicProposal; logoUrl: string | null }) {
  return (
    <article className="min-w-0 space-y-5 rounded-lg border bg-card p-4 text-card-foreground [overflow-wrap:anywhere] sm:p-6 print:border-0 print:bg-white print:text-black">
      <header className="space-y-1 border-b pb-4">
        <div className="text-lg">
          <NetworkBrand brand={{ name: p.clinic, logoUrl }} />
        </div>
        <p>{p.unitName}</p>
      </header>
      <div>
        <p className="text-sm font-medium">Proposta de vacinação · Versão {p.version}</p>
        <h2 className="text-2xl font-semibold tracking-tight">{p.name}</h2>
        <p>
          {p.age} · {quantity(p.items.length, p.count)}
        </p>
      </div>
      <table className="w-full table-fixed text-left">
        <caption className="sr-only">Composição do pacote</caption>
        <thead>
          <tr>
            <th className="py-2 font-medium" scope="col">
              Vacina
            </th>
            <th className="w-16 text-right font-medium" scope="col">
              Doses
            </th>
          </tr>
        </thead>
        <tbody>
          {p.items.map((item, i) => (
            <tr className="break-inside-avoid border-t" key={i}>
              <td className="py-2">{item.name}</td>
              <td className="text-right tabular-nums">{item.doses}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="break-inside-avoid rounded-lg bg-muted/70 p-4 tabular-nums">
        <p>Valor avulso de {currency(moneyToCents(p.listed))}</p>
        <p className="text-xl font-semibold">Pacote por {formatMoney(p.price)}</p>
        <p>{p.difference}</p>
      </div>
      <div className="break-inside-avoid space-y-2">
        <p>
          <strong>Proposta válida até {formatDate(p.validUntil)}.</strong> Os valores e as condições serão conferidos na
          venda.
        </p>
        <p>
          {p.usage === "Sem prazo"
            ? "Sem prazo para usar as doses."
            : `Prazo de uso de ${p.usage} após a confirmação da venda.`}
        </p>
        <p>Atendimento em {p.units.join(" · ")}, conforme as condições contratadas.</p>
        <p>
          As datas de aplicação e a indicação de cada vacina dependem da avaliação clínica. A proposta não reserva
          doses.
        </p>
      </div>
    </article>
  );
}

function ProposalContent({ original }: { original: CatalogRow }) {
  const api = usePackages();
  const { unitId, timezone, session } = useCommerce();
  const unit = session.units.find((u) => u.id === unitId)!;
  const state = useLoad(
    useCallback(async () => {
      const [p, book] = await Promise.all([api.get(original.p.id), api.offers(unitId)]);
      const row = catalogueOf([p], book, unit, session.units)[0]!;
      return { row, asOf: book.asOf };
    }, [api, original.p.id, session.units, unit, unitId]),
  );
  const [until, setUntil] = useState<string | null>(null);
  const latest = state.data && !state.error && !state.loading ? state.data.row : null;
  const changed =
    latest &&
    (latest.href !== original.href || latest.loose !== original.loose || latest.p.version !== original.p.version);
  const today = state.data ? localDateTimeOf(new Date(state.data.asOf), timezone).date : "";
  const expiry = until ?? today;
  const valid = expiry.length === 10 && expiry >= today;
  const proposal = latest
    ? proposalOf(latest, session.brand?.name ?? session.tenant.name, unit.name, ageRange(latest.p), expiry)
    : null;
  useEffect(() => {
    // Ctrl+P e o botão imprimem a mesma projeção pública, sem a moldura do CRM ou dados internos.
    document.body.classList.add("commerce-printing");
    return () => document.body.classList.remove("commerce-printing");
  }, []);
  if (!latest) return <LoadState state={state} />;
  if (!proposal)
    return (
      <p role="alert">
        As condições mudaram. {latest.reasons.join(". ")}. Atualize o catálogo antes de oferecer este pacote.
      </p>
    );
  return (
    <>
      <div
        role="region"
        aria-label="Conteúdo da proposta"
        tabIndex={0}
        className="min-h-24 space-y-4 overflow-y-auto px-1 focus-visible:outline-2 focus-visible:outline-ring"
      >
        {changed && (
          <p role="alert" className="rounded-lg bg-warning-soft p-3 text-warning">
            A oferta foi atualizada.{" "}
            {original.price &&
              latest.price &&
              latest.price !== original.price &&
              `O valor passou de ${formatMoney(original.price)} para ${formatMoney(latest.price)}. `}
            {original.p.current.number !== latest.p.current.number &&
              `A composição passou para a versão ${latest.p.current.number}. `}
            Confira as condições vigentes antes de continuar.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium">
          <span>Validade da proposta</span>
          <div>
            <DatePicker
              label={expiry ? `Validade da proposta em ${formatDate(expiry)}` : "Escolher validade da proposta"}
              value={expiry ? new Date(expiry + "T12:00:00") : undefined}
              onChange={(date) =>
                setUntil(
                  date
                    ? [
                        date.getFullYear(),
                        String(date.getMonth() + 1).padStart(2, "0"),
                        String(date.getDate()).padStart(2, "0"),
                      ].join("-")
                    : "",
                )
              }
            />
          </div>
        </div>
        {valid ? (
          <>
            <OfferPaper proposal={proposal} logoUrl={session.brand?.logoUrl ?? null} />
            {createPortal(
              <div className="commerce-receipt">
                <OfferPaper proposal={proposal} logoUrl={session.brand?.logoUrl ?? null} />
              </div>,
              document.body,
            )}
          </>
        ) : (
          <p role="alert" className="text-danger">
            Escolha uma data a partir de hoje para visualizar e imprimir.
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2 border-t bg-popover pt-3">
        <Button variant="outline" disabled={!valid} onClick={() => window.print()}>
          <Printer aria-hidden />
          Imprimir ou salvar em PDF
        </Button>
        {valid && <SellPackage row={latest} primary until={expiry} />}
      </div>
    </>
  );
}

export function PreviewOffer({ row }: { row: CatalogRow }) {
  const [open, setOpen] = useState(false);
  if (!row.ready) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="min-h-10">
          <FileText aria-hidden />
          Visualizar como cliente
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[95dvh] min-w-0 flex-col overflow-y-auto sm:max-w-2xl [&_button]:min-h-10">
        <DialogTitle className="pe-10">Proposta para o cliente</DialogTitle>
        <DialogDescription>A impressão inclui apenas a proposta. Nenhuma mensagem será enviada.</DialogDescription>
        {open && <ProposalContent original={row} />}
      </DialogContent>
    </Dialog>
  );
}

export function CommercialActions({ model }: { model: VaccinePackage }) {
  const api = usePackages();
  const { unitId, session, network, can, timezone } = useCommerce();
  const unit = session.units.find((u) => u.id === unitId)!;
  const book = useLoad(
    useCallback(async () => {
      const offers = await api.offers(unitId);
      return catalogueOf([model], offers, unit, session.units)[0]!;
    }, [api, unitId, model, unit, session.units]),
  );
  if (!book.data || book.loading || book.error) return <LoadState state={book} />;
  const row = book.data;
  return (
    <section aria-label="Condições de venda" className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap justify-between gap-2">
        <div className="space-y-0.5">
          <p className="text-xl font-semibold tabular-nums">
            {row.price === null ? "Sem preço vigente" : formatMoney(row.price)}
          </p>
          {row.price !== null && row.priceSource && (
            <p className="text-xs text-muted-foreground">
              Tabela da {row.priceSource === "unit" ? "unidade" : "rede"}
              {row.validFrom && ` desde ${formatDateTimeIn(row.validFrom, timezone)}`}
            </p>
          )}
        </div>
        <OfferState row={row} />
      </div>
      {row.ready ? (
        <>
          <p className="text-sm">
            {row.today
              ? "Há pelo menos uma dose livre de cada vacina na unidade. A equipe clínica confirma a indicação e a agenda."
              : `Para hoje, consulte a disponibilidade de ${row.uncovered.map((i) => i.name).join(", ")}. Você pode vender para uso futuro.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <SellPackage row={row} primary />
            <PreviewOffer row={row} />
          </div>
        </>
      ) : (
        <>
          {row.reasons.length > 1 && (
            <ul className="list-inside list-disc space-y-1">
              {row.reasons.slice(1).map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2 text-sm">
            {row.reasons.includes("Termo sem publicação") &&
              (network("packages.manage") ? (
                <Button asChild variant="outline">
                  <Link href="/pacotes/termo">
                    Abrir termo <ArrowRight aria-hidden />
                  </Link>
                </Button>
              ) : (
                <p>O administrador precisa publicar o termo após a revisão jurídica.</p>
              ))}
            {(row.price === null || row.loose === null) &&
              (network("sales.prices.manage") && can("sales.read") ? (
                <Button asChild variant="outline">
                  <Link href={`/vendas/precos?pacote=${model.id}&unidade=${unitId}`}>
                    Configurar preços <ArrowRight aria-hidden />
                  </Link>
                </Button>
              ) : (
                <p>Peça à gestão para conferir os preços da unidade e da rede.</p>
              ))}
          </div>
        </>
      )}
    </section>
  );
}

export function CompareOffers({ rows }: { rows: CatalogRow[] }) {
  const vaccines = new Map(rows.flatMap((row) => row.items.map((i) => [i.id, i.name] as const)));
  const metrics: [string, (row: CatalogRow) => string][] = [
    ["Valor do pacote", (row) => (row.price === null ? "Sem preço" : formatMoney(row.price))],
    ["Total avulso", (row) => (row.loose === null ? "Faltam preços" : currency(moneyToCents(row.loose)))],
    ["Diferença", (row) => row.difference ?? "Não calculável"],
    ["Faixa comercial", (row) => ageRange(row.p)],
    ["Prazo após a venda", (row) => validity(row.p.current.usageMonths)],
    ["Composição", (row) => quantity(row.items.length, row.p.current.totalDoses)],
    ...Array.from(vaccines, ([id, name]): [string, (row: CatalogRow) => string] => [
      name,
      (row) => {
        const item = row.items.find((i) => i.id === id);
        return item ? `${item.doses} ${item.doses === 1 ? "dose" : "doses"}` : "Não inclui";
      },
    ]),
  ];
  function cells(key: string, render: (row: CatalogRow) => ReactNode, mark = false) {
    return (
      <tr key={key} className={`block border-t p-2 md:table-row ${mark ? "bg-muted/60" : ""}`}>
        <th scope="row" className="block p-2 align-top font-medium md:table-cell">
          {key}
        </th>
        {rows.map((row) => (
          <td key={row.p.id} className="block p-2 align-top md:table-cell">
            <div className="text-xs text-muted-foreground md:hidden">{row.p.name}</div>
            {render(row)}
          </td>
        ))}
      </tr>
    );
  }
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button disabled={rows.length < 2} className="min-h-10">
          <ClipboardList aria-hidden />
          Comparar ({rows.length})
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[95dvh] min-w-0 grid-cols-[minmax(0,1fr)] overflow-y-auto [overflow-wrap:anywhere] sm:max-w-5xl [&_button]:min-h-10 [&_button]:max-w-full [&_button]:whitespace-normal [&_button]:h-auto [&_button]:py-2">
        <DialogTitle className="pe-10">Comparar ofertas</DialogTitle>
        <DialogDescription>Condições na unidade ativa. As linhas destacadas mostram diferenças.</DialogDescription>
        <table className="block w-full table-fixed text-left text-sm md:table">
          <caption className="sr-only">Comparação de pacotes por condição e por vacina</caption>
          <thead className="sr-only md:not-sr-only md:table-header-group">
            <tr>
              <th className="p-2" scope="col">
                Condição
              </th>
              {rows.map((row) => (
                <th scope="col" className="p-2" key={row.p.id}>
                  {row.p.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="block md:table-row-group">
            {cells("Situação", (row) => (
              <OfferState row={row} />
            ))}
            {metrics.map(([label, read], i) => (
              <Fragment key={i}>{cells(label, read, new Set(rows.map(read)).size > 1)}</Fragment>
            ))}
            {cells("Proposta", (row) => (row.ready ? <PreviewOffer row={row} /> : "Aguarda liberação"))}
          </tbody>
        </table>
      </DialogContent>
    </Dialog>
  );
}
