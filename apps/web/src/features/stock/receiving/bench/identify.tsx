"use client";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CircleCheck, Plus, ScanBarcode, Search, TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { count, day } from "../../center/common";
import { CodeReader, type CodeRead } from "../../scan/code-reader";
import { allPages, dateLabel, SupplyBadge, useLoad, useStock, useSupplies } from "../../shared";
import { useDesk } from "../desk";
import { fieldId } from "../fields";
import type { BoxReading } from "../form";
import { deniedMessage } from "../registry";
import { Part, ProductSummary, type ItemDesk } from "./parts";
import { QuickRegister } from "./quick-register";
import { boxDifferences, identifiedByOf, lotsFromBox, searchCatalog } from "./rules";

const FOUND_BY: Record<C.ReceiptIdentifiedBy, string> = {
  supplier_code: "Identificada pelo vínculo deste fornecedor",
  gtin: "Identificada pelo código de barras",
  anvisa: "Identificada pelo registro na Anvisa",
  box: "Identificada pela caixa lida",
  person: "Escolhida na conferência",
  registered: "Cadastrada nesta conferência",
};
/** O que está aberto na identificação. A lista pode abrir o item já na busca ou no cadastro. */
export type IdentifyMode = "search" | "register" | "reader";

/** Qual é a vacina: o que já se sabe, de onde veio e os caminhos para resolver quando não se sabe. */
export function Identify({
  desk,
  mode,
  setMode,
  read,
  message,
  boxGtin,
}: {
  desk: ItemDesk;
  mode: IdentifyMode | null;
  setMode: (mode: IdentifyMode | null) => void;
  read: (value: CodeRead) => void;
  message: string;
  /** O código da última caixa lida, para a busca e o cadastro já começarem por ele. */
  boxGtin: string | null;
}) {
  const { item, product, products, source, name, change } = desk;
  const { registry, matching } = useDesk();
  const { session } = useStock();
  const manage = session.networkPermissions.includes("stock.catalog.manage");
  const inactive = useInactive(mode === "search" || mode === "register");
  const area = useRef<HTMLDivElement>(null);
  const match = item._match;
  const by = identifiedByOf(item, source, products);
  const waiting = !product && !item.identifiedBy && match?.productId && !!match.review?.length;
  const proposed = waiting ? products.find((p) => p.id === match.productId) : undefined;
  function use(chosen: C.VaccineProduct, how: C.ReceiptIdentifiedBy = "person", known = products) {
    change({ productId: chosen.id, identifiedBy: how }, known);
    setMode(null);
    window.requestAnimationFrame(() => area.current?.focus({ preventScroll: true }));
  }
  const pending = item.boxReading?.decision === "pending" ? item.boxReading : null;
  const loading = registry.products.status === "loading";
  const reader = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-expanded={mode === "reader"}
      onClick={() => setMode(mode === "reader" ? null : "reader")}
    >
      <ScanBarcode />
      Ler a caixa
    </Button>
  );
  return (
    <Part
      title="Identificar vacina recebida"
      help={product ? undefined : "Confira a marca, o fabricante e quantas doses vêm em cada embalagem."}
      aside={reader}
    >
      {pending && <BoxConflict desk={desk} box={pending} again={() => setMode("reader")} />}
      {mode === "reader" && <CodeReader onRead={read} />}
      <p role="status" className="text-sm empty:hidden">
        {message}
      </p>
      <div
        ref={area}
        tabIndex={-1}
        // Com a busca ou o cadastro aberto, a pendência leva ao campo deles.
        {...(mode === null && fieldId(`${name}.productId`))}
        className="space-y-3 rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        {product ? (
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-muted/40 p-3">
            <div className="min-w-0 space-y-2">
              <ProductSummary product={product} />
              {by && (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                  <SupplyBadge>{FOUND_BY[by]}</SupplyBadge>
                  {by === "supplier_code" && match?.linkConfirmedAt && (
                    <span className="text-xs text-muted-foreground">
                      vínculo confirmado em {dateLabel(match.linkConfirmedAt.slice(0, 10))}
                    </span>
                  )}
                </p>
              )}
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => setMode("search")}>
              Alterar vínculo
            </Button>
          </div>
        ) : loading || matching ? (
          <p role="status" className="text-sm text-muted-foreground">
            {loading ? "Carregando o catálogo…" : "Procurando a vacina pelos códigos da nota…"}
          </p>
        ) : registry.products.status === "error" ? (
          <p className="text-sm text-danger">
            {registry.products.denied
              ? deniedMessage("as apresentações")
              : "O catálogo não carregou. A pendência fica guardada, e dá para tentar de novo no aviso do alto da página."}
          </p>
        ) : (
          <>
            <WhyNot desk={desk} />
            {proposed && (
              <Option
                product={proposed}
                reasons={[`Indicada: ${FOUND_BY[match!.matchedBy ?? "gtin"].replace("Identificada ", "")}`]}
                cautions={match!.review!.map((r) => r.message)}
                action="É esta mesma"
                onUse={() => use(proposed)}
              />
            )}
            {!proposed && !!match?.suggestions.length && (
              <div className="space-y-2">
                <h4 className="text-sm font-semibold">
                  {match.conflict ? "Qual destas chegou?" : "Pode ser uma destas. Confira na caixa:"}
                </h4>
                <ul className="space-y-2">
                  {match.suggestions.map((s) => {
                    const known = products.find((p) => p.id === s.id);
                    return (
                      known && (
                        <li key={s.id}>
                          <Option
                            product={known}
                            reasons={s.reasons ?? []}
                            cautions={s.cautions ?? []}
                            action="Usar esta"
                            onUse={() => use(known)}
                          />
                        </li>
                      )
                    );
                  })}
                </ul>
              </div>
            )}
          </>
        )}
        {!product && mode !== "search" && mode !== "register" && registry.products.status === "ready" && (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" onClick={() => setMode("search")}>
              <Search />
              Buscar no catálogo
            </Button>
            {manage ? (
              <Button type="button" variant="outline" onClick={() => setMode("register")}>
                <Plus />
                Cadastrar apresentação
              </Button>
            ) : (
              <p className="basis-full text-sm text-muted-foreground">
                Não achou? Deixe este item para depois: a conferência fica guardada, e quem cuida do catálogo pode
                cadastrar a apresentação.
              </p>
            )}
          </div>
        )}
      </div>
      {mode === "search" && (
        <CatalogSearch
          field={`${name}.productId`}
          products={products}
          inactive={inactive}
          current={item.productId}
          first={product ? "" : (boxGtin ?? "")}
          onUse={(p) => use(p)}
          onRead={read}
          close={() => setMode(null)}
          register={manage ? () => setMode("register") : undefined}
          clear={
            product
              ? () => {
                  change({ productId: "", identifiedBy: "person" });
                  setMode(null);
                }
              : undefined
          }
        />
      )}
      {mode === "register" && manage && (
        <QuickRegister
          source={source}
          gtin={boxGtin}
          products={[...products, ...inactive]}
          onUse={(p) => use(p)}
          onSaved={(saved) => {
            registry.addProduct(saved);
            use(saved, "registered", [...products, saved]);
          }}
          onClose={() => setMode(null)}
        />
      )}
      {product && <Remember desk={desk} by={by} />}
    </Part>
  );
}

/** As desativadas, só quando a pessoa procura ou cadastra: são citadas, nunca escolhidas. */
function useInactive(wanted: boolean): C.VaccineProduct[] {
  const { catalog } = useSupplies();
  const load = useLoad(
    useCallback(
      () =>
        wanted ? allPages((cursor) => catalog.listProducts({ cursor, status: "inactive" })) : Promise.resolve(null),
      [catalog, wanted],
    ),
  );
  return load.data ?? [];
}

/** Por que o sistema não escolheu sozinho. A falta na lista não prova que a vacina não está no catálogo. */
function WhyNot({ desk: { item, source } }: { desk: ItemDesk }) {
  const match = item._match;
  if (!source) return <p className="text-sm">Escolha no catálogo a vacina que chegou.</p>;
  const status = match?.gtinStatus ?? C.readReceiptGtin(source.gtin ?? source.invalidGtin).status;
  const code =
    status === "valid"
      ? match?.conflict || match?.review?.length
        ? null
        : `O código de barras da nota (${source.gtin ?? ""}) não está em nenhuma apresentação ativa do catálogo.`
      : status === "invalid"
        ? `O código de barras da nota (${source.invalidGtin ?? ""}) é inválido e não foi usado.`
        : "A nota não traz o código de barras.";
  return (
    <ul className="space-y-1 text-sm">
      {match?.conflict && (
        <li className="text-warning">Os códigos da nota apontam vacinas diferentes. Nada foi escolhido.</li>
      )}
      {code && <li>{code}</li>}
      {match?.inactive?.map((p) => (
        <li key={p.id} className="text-warning">
          {p.tradeName} · {p.manufacturer} tem o mesmo código, mas está desativada no catálogo. Para usar, reative o
          cadastro.
        </li>
      ))}
    </ul>
  );
}

function Option({
  product,
  reasons,
  cautions,
  action,
  onUse,
}: {
  product: C.VaccineProduct;
  reasons: string[];
  cautions: string[];
  action: string;
  onUse: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3">
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <ProductSummary product={product} />
        {reasons.length > 0 && <p className="text-xs text-muted-foreground">Por que aparece: {reasons.join("; ")}</p>}
        {cautions.map((c) => (
          <p key={c} className="flex items-start gap-1.5 text-sm font-medium text-warning">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {c}
          </p>
        ))}
      </div>
      <Button type="button" variant="outline" size="sm" onClick={onUse}>
        {action}
        <span className="sr-only">: {product.tradeName}</span>
      </Button>
    </div>
  );
}

const PAGE = 8;
/** O catálogo inteiro da rede, por nome, vacina, fabricante ou código. Aceita também o leitor de código de barras. */
function CatalogSearch({
  field,
  products,
  inactive,
  current,
  first,
  onUse,
  onRead,
  close,
  register,
  clear,
}: {
  field: string;
  products: C.VaccineProduct[];
  inactive: C.VaccineProduct[];
  current: string;
  first: string;
  onUse: (product: C.VaccineProduct) => void;
  onRead: (value: CodeRead) => void;
  close: () => void;
  register?: () => void;
  clear?: () => void;
}) {
  const id = useId();
  const [text, setText] = useState(first);
  const [limit, setLimit] = useState(PAGE);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const found = searchCatalog(text, products);
  const off = text.trim() ? searchCatalog(text, inactive) : [];
  return (
    <section aria-label="Busca no catálogo" className="space-y-3 rounded-xl border border-primary/30 p-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1 basis-60 space-y-1">
          <label htmlFor={id} className="text-sm font-medium">
            Nome, vacina, fabricante ou código de barras
          </label>
          <Input
            ref={input}
            id={id}
            {...fieldId(field)}
            value={text}
            autoComplete="off"
            maxLength={200}
            onChange={(e) => {
              setText(e.target.value);
              setLimit(PAGE);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") return close();
              if (e.key !== "Enter") return;
              e.preventDefault();
              // O leitor de código de barras "digita" o código e aperta Enter: vale como a caixa lida.
              const reading = C.parseGs1(text);
              if (reading.gtin) onRead({ raw: text, reading });
            }}
          />
        </div>
        <Button type="button" variant="ghost" onClick={close}>
          Fechar a busca
        </Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {found.length
          ? count(found.length, "apresentação ativa", "apresentações ativas")
          : text.trim()
            ? "Nenhuma apresentação ativa com esses dados."
            : "Ainda não há apresentação de vacina cadastrada."}
      </p>
      <ul className="divide-y">
        {found.slice(0, limit).map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
            <div className="min-w-0 flex-1 basis-60">
              <ProductSummary product={p} />
            </div>
            {p.id === current ? (
              <span className="text-sm font-medium text-success">Em uso neste item</span>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={() => onUse(p)}>
                Usar esta<span className="sr-only">: {p.tradeName}</span>
              </Button>
            )}
          </li>
        ))}
        {off.slice(0, 5).map((p) => (
          <li key={p.id} className="py-2">
            <ProductSummary product={p} />
            <p className="text-sm font-medium text-warning">Desativada no catálogo. Para usar, reative o cadastro.</p>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {found.length > limit && (
          <Button type="button" variant="outline" size="sm" onClick={() => setLimit((n) => n + PAGE)}>
            Mostrar mais ({found.length - limit})
          </Button>
        )}
        {register && (
          <Button type="button" variant="outline" size="sm" onClick={register}>
            <Plus />
            Cadastrar apresentação
          </Button>
        )}
        {clear && (
          <Button type="button" variant="ghost" size="sm" onClick={clear}>
            Deixar sem vínculo
          </Button>
        )}
      </div>
    </section>
  );
}

/** "A caixa lida difere da nota": os dois lados à vista. Nada muda até a pessoa dizer qual vale. */
function BoxConflict({ desk, box, again }: { desk: ItemDesk; box: BoxReading; again: () => void }) {
  const { item, source, products, product, name, change } = desk;
  const differs = boxDifferences(box, item, source, products);
  const inBox = box.gtin ? products.filter((p) => C.gtin14(p.gtin) === box.gtin) : [];
  const only = inBox.length === 1 ? inBox[0] : undefined;
  const lots = item.lots.filter((l) => l.lotNumber.trim());
  const nameOf = (p: C.VaccineProduct | undefined, none: string) => (p ? `${p.tradeName} · ${p.manufacturer}` : none);
  const rows: [string, ReactNode, ReactNode, boolean][] = [
    [
      "Vacina",
      nameOf(product, "Sem identificação"),
      nameOf(only, box.gtin ? "Fora do catálogo ativo" : "Não lida"),
      differs.gtin,
    ],
    ["Código de barras", source?.gtin ?? item.gtin ?? "Não informado", box.gtin ?? "Não lido", differs.gtin],
    ["Lote", lots.map((l) => l.lotNumber).join(", ") || "Não informado", box.lotNumber ?? "Não lido", differs.lot],
    [
      "Validade",
      lots.map((l) => (/^\d{4}-\d{2}-\d{2}$/.test(l.expiresOn) ? day(l.expiresOn) : l.expiresOn)).join(", ") ||
        "Não informada",
      box.expiresOn ? day(box.expiresOn) : "Não lida",
      differs.expiry,
    ],
  ];
  return (
    <div
      {...fieldId(`${name}.boxReading`)}
      tabIndex={-1}
      role="group"
      aria-label="A caixa lida difere da nota"
      className="space-y-3 rounded-xl border border-warning/50 bg-warning-soft/60 p-3 outline-none focus-visible:outline-2 focus-visible:outline-ring"
    >
      <p className="flex items-center gap-2 font-semibold text-warning">
        <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />A caixa lida difere da nota
      </p>
      <table className="w-full table-fixed text-left text-sm">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th scope="col" className="w-1/4 pb-1 font-medium">
              <span className="sr-only">Dado</span>
            </th>
            <th scope="col" className="pb-1 font-medium">
              Na conferência
            </th>
            <th scope="col" className="pb-1 font-medium">
              Na caixa
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, noted, read, off]) => (
            <tr key={label} className="border-t border-warning/20 align-top">
              <th scope="row" className="py-1.5 pr-2 font-medium">
                {label}
              </th>
              <td className="py-1.5 pr-2 tabular-nums [overflow-wrap:anywhere]">{noted}</td>
              <td className={`py-1.5 tabular-nums [overflow-wrap:anywhere] ${off ? "font-semibold text-warning" : ""}`}>
                {read}
                {off && <span className="sr-only"> (diferente)</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          onClick={() => {
            change({ boxReading: null });
            again();
          }}
        >
          <ScanBarcode />
          Ler de novo
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            change({
              boxReading: { ...box, decision: "box" },
              lots: lotsFromBox(item.lots, box),
              ...(differs.gtin ? { productId: only?.id ?? "", identifiedBy: "box" } : {}),
            })
          }
        >
          Vale o que está na caixa
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => change({ boxReading: { ...box, decision: "ignored" } })}
        >
          Ignorar esta leitura
        </Button>
      </div>
    </div>
  );
}

/** Guardar o vínculo é uma escolha: a correção de uma nota só não muda o que as outras já usaram. */
function Remember({ desk: { item, product, change }, by }: { desk: ItemDesk; by: C.ReceiptIdentifiedBy | null }) {
  const { supplier } = useDesk();
  if (!item.supplierCode || !product || by === "supplier_code") return null;
  const replaces = item._match?.matchedBy === "supplier_code" || item._match?.conflict;
  return (
    <label className="flex min-h-8 cursor-pointer items-start gap-3 text-sm">
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-primary"
        checked={item.rememberSupplierCode ?? true}
        onChange={(e) => change({ rememberSupplierCode: e.target.checked })}
      />
      <span>
        Guardar para as próximas notas: o código {item.supplierCode}
        {supplier.status === "ready" ? ` de ${supplier.name}` : " deste fornecedor"} é {product.tradeName}.
        {replaces && " O vínculo de antes muda; as entradas já feitas ficam como estão."}
      </span>
    </label>
  );
}

export function ConferredBadge() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-success-soft px-2 py-1 text-xs font-semibold text-success">
      <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
      Conferido
    </span>
  );
}
