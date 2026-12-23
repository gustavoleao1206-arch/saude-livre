"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ProductForm, VaccineForm } from "@/features/catalog/catalog";
import { allPages, LoadState, useLoad, useSupplies } from "../../shared";
import type { SourceItem } from "../form";
import { packText, possibleDuplicates } from "./rules";

/**
 * O cadastro da apresentação dentro do recebimento, com o mesmo formulário do catálogo. A nota preenche só o que ela diz com
 * certeza; quantas doses vêm na caixa é sempre a pessoa que informa. Os parecidos aparecem antes de salvar.
 */
export function QuickRegister({
  source,
  gtin,
  products,
  onUse,
  onSaved,
  onClose,
}: {
  source?: SourceItem;
  /** O código lido na caixa, quando a nota não traz. */
  gtin?: string | null;
  /** O catálogo inteiro, com as desativadas, para não repetir cadastro. */
  products: C.VaccineProduct[];
  onUse: (product: C.VaccineProduct) => void;
  onSaved: (saved: C.VaccineProduct) => void;
  onClose: () => void;
}) {
  const { catalog } = useSupplies();
  const vaccines = useLoad(
    useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor, status: "active" })), [catalog]),
  );
  const [vaccine, setVaccine] = useState<"closed" | "open" | C.Vaccine>("closed");
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const volumes = source ? C.volumesInText(source.description) : [];
  const known = [...(vaccines.data ?? [])];
  if (typeof vaccine === "object" && !known.some((v) => v.id === vaccine.id)) known.push(vaccine);
  return (
    <section
      aria-label="Cadastrar apresentação"
      data-register
      className="space-y-4 rounded-xl border border-primary/30 bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 ref={title} tabIndex={-1} className="font-semibold outline-none">
            Cadastrar apresentação
          </h4>
          <p className="text-sm text-muted-foreground">
            O recebimento continua aberto. Confira os dados na caixa, inclusive quantas doses vêm em cada uma.
          </p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancelar o cadastro
        </Button>
      </div>
      {source && (
        <p className="rounded-lg bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]">
          <span className="text-muted-foreground">Na nota: </span>
          {source.description}
        </p>
      )}
      <LoadState state={vaccines} />
      {vaccine === "open" && (
        <div className="space-y-3 rounded-lg border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h5 className="font-semibold">Vacina nova</h5>
            <Button type="button" variant="ghost" size="sm" onClick={() => setVaccine("closed")}>
              Voltar à apresentação
            </Button>
          </div>
          <VaccineForm onSaved={(saved) => setVaccine(saved ?? "closed")} onReload={() => {}} />
        </div>
      )}
      {vaccines.data && (
        // Continua montado enquanto a vacina é cadastrada: o que já foi digitado na apresentação não se perde.
        <div className={vaccine === "open" ? "hidden" : undefined}>
          <ProductForm
            vaccines={known}
            quick
            header={
              <>
                <PickVaccine id={typeof vaccine === "object" ? vaccine.id : null} />
                <Duplicates products={products} onUse={onUse} />
                <Button type="button" variant="link" className="h-auto px-0" onClick={() => setVaccine("open")}>
                  A vacina não está na lista? Cadastrar vacina
                </Button>
              </>
            }
            initial={{
              dosesPerVial: null,
              vialsPerPack: null,
              gtin: source?.gtin ?? gtin ?? "",
              anvisaRegistration: source?.anvisaCode ?? "",
              ncm: source?.ncm ? C.formatNcm(source.ncm) : "",
              // Só o volume, e só quando a nota traz um: pelo volume não se deduz quantas doses vêm.
              volumeMl: volumes.length === 1 ? volumes[0] : null,
            }}
            onSaved={(saved) => saved && onSaved(saved)}
          />
        </div>
      )}
    </section>
  );
}

function PickVaccine({ id }: { id: string | null }) {
  const { setValue } = useFormContext();
  useEffect(() => {
    if (id) setValue("vaccineId", id, { shouldDirty: true });
  }, [id, setValue]);
  return null;
}

function Duplicates({ products, onUse }: { products: C.VaccineProduct[]; onUse: (product: C.VaccineProduct) => void }) {
  const { control } = useFormContext();
  const [vaccineId, tradeName, gtin, anvisaRegistration] = useWatch({
    control,
    name: ["vaccineId", "tradeName", "gtin", "anvisaRegistration"],
  }) as (string | null | undefined)[];
  const found = possibleDuplicates(
    {
      vaccineId: vaccineId ?? "",
      tradeName: tradeName ?? "",
      gtin: gtin ?? null,
      anvisaRegistration: anvisaRegistration ?? "",
    },
    products,
  ).slice(0, 5);
  return (
    <div role="status">
      {found.length > 0 && (
        <div className="space-y-2 rounded-lg bg-warning-soft p-3 text-sm">
          <p className="flex items-center gap-2 font-semibold text-warning">
            <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
            Pode já existir no catálogo
          </p>
          <ul className="space-y-2">
            {found.map(({ product, why }) => (
              <li key={product.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 flex-1 basis-52 [overflow-wrap:anywhere]">
                  <strong>{product.tradeName}</strong> · {product.manufacturer} · {packText(product)} ({why}
                  {product.status === "inactive" && ", desativada"})
                </span>
                {product.status !== "inactive" && (
                  <Button type="button" variant="outline" size="sm" onClick={() => onUse(product)}>
                    Usar esta<span className="sr-only">: {product.tradeName}</span>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
