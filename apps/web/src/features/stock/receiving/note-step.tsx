"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { Building2, CircleCheck, LoaderCircle, RotateCw, TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { dateLabel, useStock } from "../shared";
import { useDesk } from "./desk";
import { Fact, fieldId, MoneyField, TextField } from "./fields";
import type { ReceiptValues } from "./form";
import { MAX_REASON } from "./model";
import { RegisterSupplier } from "./register";

/** Quem emitiu e os dados da nota. O que veio do XML é o documento fiscal: a tela mostra e não deixa trocar. */
export function NoteStep({
  fromXml,
  branchPurchase,
  reloadSupplier,
}: {
  fromXml: boolean;
  branchPurchase: string | null;
  reloadSupplier: () => void;
}) {
  const { control } = useFormContext<ReceiptValues>();
  const installments = useWatch({ control, name: "installments" });
  const invoice = useWatch({ control, name: "invoice" });
  const { session, unitId } = useStock();
  const unit = session.units.find((u) => u.id === unitId);
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <section aria-label="Fornecedor" className="surface min-w-0 space-y-4 p-4">
        <h2 className="font-semibold">Fornecedor</h2>
        <Supplier reload={reloadSupplier} />
        {fromXml ? (
          <dl>
            <Fact name="invoice.issuerCnpj" label="CNPJ do emitente">
              {C.formatCnpj(invoice.issuerCnpj)}
            </Fact>
          </dl>
        ) : (
          <TextField name="invoice.issuerCnpj" label="CNPJ do emitente" format={C.formatCnpj} required />
        )}
        {branchPurchase && (
          <div className="space-y-2">
            <p className="text-sm text-warning">
              As compras entram pela Matriz ({branchPurchase}). Para lançar nesta Filial, explique o motivo.
            </p>
            <TextField
              name="branchReason"
              label="Motivo da compra na Filial"
              type="textarea"
              maxLength={MAX_REASON}
              required
            />
          </div>
        )}
      </section>
      <section aria-label="Dados da nota" className="surface min-w-0 space-y-4 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-semibold">Dados da nota</h2>
          {fromXml && <p className="text-xs text-muted-foreground">Lidos do XML</p>}
        </div>
        {fromXml ? (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            <Fact name="invoice.number" label="Número">
              {invoice.number}
            </Fact>
            <Fact name="invoice.series" label="Série">
              {invoice.series}
            </Fact>
            <Fact name="invoice.issuedOn" label="Emissão">
              {dateLabel(invoice.issuedOn || null)}
            </Fact>
            <Fact name="invoice.total" label="Total">
              R$ {invoice.total}
            </Fact>
            <div className="col-span-full">
              <Fact name="invoice.recipientCnpj" label="Destinatário">
                {C.formatCnpj(invoice.recipientCnpj)}
                {unit && C.normalizeCnpj(invoice.recipientCnpj) === unit.legalEntityCnpj && ` · ${unit.name}`}
              </Fact>
            </div>
            <div className="col-span-full">
              <Fact name="invoice.accessKey" label="Chave de acesso">
                {invoice.accessKey.replace(/(.{4})(?=.)/g, "$1 ")}
              </Fact>
            </div>
          </dl>
        ) : (
          <>
            <TextField name="invoice.accessKey" label="Chave de acesso" format={C.normalizeNfeAccessKey} required />
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-[1fr_1fr_1.5fr_1.5fr]">
              <TextField name="invoice.number" label="Número" type="number" required />
              <TextField name="invoice.series" label="Série" type="number" required />
              <TextField name="invoice.issuedOn" label="Emissão" type="date" required />
              <MoneyField name="invoice.total" label="Total" />
            </div>
            <TextField
              name="invoice.recipientCnpj"
              label="CNPJ do destinatário"
              format={C.formatCnpj}
              help={unit && `${unit.name}: ${C.formatCnpj(unit.legalEntityCnpj)}`}
              required
            />
          </>
        )}
        {installments.length > 0 && (
          <div className="text-sm">
            <p className="font-medium">
              {installments.length === 1 ? "1 duplicata" : `${String(installments.length)} duplicatas`} para o
              Financeiro conferir
            </p>
            <p className="text-muted-foreground">
              {installments.map((i) => `${i.number} · ${dateLabel(i.dueOn || null)}`).join(" — ")}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function Supplier({ reload }: { reload: () => void }) {
  const { supplier } = useDesk();
  const { session } = useStock();
  const { getValues } = useFormContext<ReceiptValues>();
  const [creating, setCreating] = useState(false);
  const manage = session.networkPermissions.includes("suppliers.manage");
  // O foco da pendência "fornecedor" cai aqui, onde está o que resolve.
  const box = (tone: string, Icon: typeof Building2, children: ReactNode, spin = false) => (
    <div
      {...fieldId("supplierId")}
      tabIndex={-1}
      role="status"
      data-supplier={supplier.status}
      className={`flex items-start gap-3 rounded-lg p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring ${tone}`}
    >
      <Icon
        className={`mt-0.5 size-4 shrink-0 ${spin ? "animate-spin motion-reduce:animate-none" : ""}`}
        aria-hidden="true"
      />
      <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
  const warn = "bg-warning-soft text-warning";
  return (
    <>
      {supplier.status === "ready" &&
        box("bg-success-soft text-success", CircleCheck, <p className="font-semibold">{supplier.name}</p>)}
      {supplier.status === "waiting" &&
        box("bg-muted text-muted-foreground", Building2, <p>O fornecedor aparece pelo CNPJ do emitente.</p>)}
      {supplier.status === "loading" &&
        box("bg-muted text-muted-foreground", LoaderCircle, <p>Procurando o fornecedor…</p>, true)}
      {supplier.status === "error" &&
        box(
          "bg-danger-soft text-danger",
          TriangleAlert,
          <>
            <p>Não foi possível consultar o fornecedor. {problemMessage(supplier.error)}</p>
            <Button type="button" variant="outline" size="sm" onClick={reload}>
              <RotateCw />
              Tentar de novo
            </Button>
          </>,
        )}
      {supplier.status === "missing" &&
        box(
          warn,
          TriangleAlert,
          <>
            <p className="font-semibold">Fornecedor sem cadastro</p>
            {manage ? (
              <Button type="button" variant="outline" size="sm" onClick={() => setCreating(true)}>
                Cadastrar fornecedor
              </Button>
            ) : (
              <p>Peça o cadastro a quem gere fornecedores. A conferência fica guardada enquanto isso.</p>
            )}
          </>,
        )}
      {supplier.status === "inactive" &&
        box(
          warn,
          TriangleAlert,
          <p>
            Fornecedor desativado: a nota não pode ser recebida.{" "}
            {session.permissions.includes("suppliers.read") && (
              <Link className="font-medium underline" href="/fornecedores">
                Ver fornecedores
              </Link>
            )}
          </p>,
        )}
      {supplier.status === "own" &&
        box(
          warn,
          TriangleAlert,
          <p>
            Esta nota é de um CNPJ da rede: é transferência, não compra.{" "}
            <Link className="font-medium underline" href="/estoque/transferencias">
              Receba as doses em Transferências
            </Link>
            .
          </p>,
        )}
      {creating && (
        <RegisterSupplier
          cnpj={getValues("invoice.issuerCnpj")}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            reload();
          }}
        />
      )}
    </>
  );
}
