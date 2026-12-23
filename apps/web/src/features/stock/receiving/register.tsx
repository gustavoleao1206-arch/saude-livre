"use client";
import { useCallback, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { ConsumableForm } from "@/features/catalog/consumables";
import { ProductForm } from "@/features/catalog/catalog";
import { SupplierForm } from "@/features/suppliers/suppliers";
import { allPages, LoadState, Modal, useLoad, useSupplies } from "../shared";
import type { SourceItem } from "./form";

/** Os cadastros que podem faltar no meio da conferência, sem sair dela: o que já foi preenchido continua na tela. */
function RegisterModal({
  title,
  onClose,
  inline = false,
  children,
}: {
  title: string;
  onClose: () => void;
  inline?: boolean;
  children: ReactNode;
}) {
  if (inline)
    return (
      <section aria-label={title} className="space-y-4 rounded-xl border border-primary/30 bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-semibold">{title}</h4>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancelar o cadastro
          </Button>
        </div>
        {children}
      </section>
    );
  return (
    <Modal title={title} description="A conferência da nota continua aberta." onClose={onClose}>
      {/* O React leva o envio da janela até o formulário da nota: sem isto, cadastrar aqui confirmaria a entrada. */}
      <div onSubmit={(event) => event.stopPropagation()}>{children}</div>
    </Modal>
  );
}

export function RegisterSupplier({
  cnpj,
  onSaved,
  onClose,
}: {
  cnpj: string;
  onSaved: () => void;
  onClose: () => void;
}) {
  return (
    <RegisterModal title="Cadastrar fornecedor" onClose={onClose}>
      <SupplierForm initialCnpj={cnpj} onSaved={onSaved} onReload={() => {}} />
    </RegisterModal>
  );
}

export function RegisterProduct({
  source,
  onSaved,
  onClose,
}: {
  source?: SourceItem;
  onSaved: (saved: C.VaccineProduct) => void;
  onClose: () => void;
}) {
  const { catalog } = useSupplies();
  const vaccines = useLoad(
    useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor, status: "active" })), [catalog]),
  );
  return (
    <RegisterModal title="Cadastrar apresentação" onClose={onClose}>
      <LoadState state={vaccines} />
      {vaccines.data && (
        <ProductForm
          vaccines={vaccines.data}
          initial={{
            // Doses por frasco e frascos por embalagem decidem a conversão: ninguém presume, quem cadastra informa.
            dosesPerVial: null,
            vialsPerPack: null,
            ...(source && {
              gtin: source.gtin ?? "",
              anvisaRegistration: source.anvisaCode ?? "",
              ncm: source.ncm ? C.formatNcm(source.ncm) : "",
            }),
          }}
          onSaved={(saved) => saved && onSaved(saved)}
        />
      )}
    </RegisterModal>
  );
}

export function RegisterConsumable({
  source,
  inline,
  onSaved,
  onClose,
}: {
  inline?: boolean;
  source?: SourceItem;
  onSaved: (saved: C.Consumable) => void;
  onClose: () => void;
}) {
  return (
    <RegisterModal title="Cadastrar insumo" onClose={onClose} inline={inline}>
      <ConsumableForm
        defaults={source && { name: source.description.slice(0, 120), gtin: source.gtin ?? "", ncm: source.ncm ?? "" }}
        onSaved={onSaved}
      />
    </RegisterModal>
  );
}
