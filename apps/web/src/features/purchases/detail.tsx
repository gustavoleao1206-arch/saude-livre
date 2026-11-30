"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Table, TableHeader, TableHead, TableRow, TableBody, TableCell } from "@/components/ui/table";
import {
  approvalMessages,
  dateLabel,
  dateTime,
  Field,
  Modal,
  Notice,
  splitMessage,
  SupplyBadge,
  SupplyError,
  SupplyForm,
  SupplyPage,
  useLoad,
  useSupplies,
} from "./shared";
import { formatMoney } from "./money";
export function PurchaseDetailPage({ id }: { id: string }) {
  return (
    <SupplyPage title="Detalhes do pedido" permission="purchases.read">
      <PurchaseDetail id={id} />
    </SupplyPage>
  );
}
function PurchaseDetail({ id }: { id: string }) {
  const { purchases } = useSupplies();
  const router = useRouter();
  const session = useSession();
  const load = useLoad(useCallback(() => purchases.get(id), [purchases, id]));
  const [action, setAction] = useState<C.PurchaseOrderAction | null>(null);
  const [message, setMessage] = useState("");
  const o = load.data;
  const reload = () => {
    setAction(null);
    load.reload();
  };
  if (!o)
    return (
      <>
        <SupplyError error={load.error} reload={load.reload} />
        {load.loading && <p role="status">Carregando pedido…</p>}
      </>
    );
  const events: [string, C.PersonStamp | C.ReasonStamp | null][] = [
    ["Criado", o.created],
    ["Submetido", o.submitted],
    ["Aprovado", o.approved],
    ["Última rejeição", o.lastRejection],
    ["Enviado", o.sent],
    ["Cancelado", o.cancelled],
    ["Encerrado", o.closed],
  ];
  const reasonRequired = action && ["reject", "cancel", "close"].includes(action);
  return (
    <>
      <Link href="/compras" className="text-link underline">
        Voltar aos pedidos
      </Link>
      <SupplyError error={load.error} reload={load.reload} />
      {load.loading && <p role="status">Atualizando pedido…</p>}
      <section className="surface space-y-5 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <h2 className="text-2xl font-semibold">Pedido {o.number}</h2>
          <SupplyBadge warning={o.status === "submitted"}>{C.PURCHASE_ORDER_STATUS_LABELS[o.status]}</SupplyBadge>
        </div>
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries({
            Unidade: o.unitName,
            "CNPJ comprador": C.formatCnpj(o.buyerCnpj),
            Fornecedor: o.supplier.name,
            Total: formatMoney(o.total),
            "Previsão de entrega": dateLabel(o.expectedOn),
          }).map(([label, value]) => (
            <div key={label}>
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="break-words font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
        {o.notes && <p className="whitespace-pre-wrap break-words text-sm">{o.notes}</p>}
      </section>
      {o.splitOrderWarning && <Notice>{splitMessage}</Notice>}
      <p role="status" tabIndex={-1} data-supply-result className="text-success">
        {message}
      </p>
      <section aria-label="Ações do pedido" className="space-y-3">
        <div className="flex flex-wrap gap-3">
          <RecordControls
            label={`Pedido ${o.number}`}
            variant="detail"
            edit={{
              onSelect: () => router.push(`/compras/${o.id}/editar`),
              disabledReason: !session.permissions.includes("purchases.write")
                ? "Sem permissão para alterar pedidos."
                : o.status !== "draft"
                  ? "Somente o rascunho pode ser alterado."
                  : null,
            }}
            remove={{
              effect: "cancel",
              recordName: "este pedido",
              reason: { kind: "text" },
              description: "O pedido será cancelado com o motivo. O número e o histórico serão preservados.",
              disabledReason: !session.permissions.includes("purchases.write")
                ? "Sem permissão para cancelar pedidos."
                : !o.allowedActions.includes("cancel")
                  ? "A situação deste pedido não permite cancelamento."
                  : null,
              onConfirm: async (reason) => {
                await purchases.cancel(o.id, { version: o.version, reason });
                setMessage("Ação realizada com sucesso.");
                reload();
              },
            }}
          />
          {o.allowedActions
            .filter((a) => a !== "cancel")
            .filter((a) =>
              session.permissions.includes(["approve", "reject"].includes(a) ? "purchases.approve" : "purchases.write"),
            )
            .map((a) => (
              <Button
                key={a}
                className="h-auto min-h-11 whitespace-normal"
                variant={a === "reject" ? "outline" : "default"}
                onClick={() => setAction(a)}
              >
                {C.PURCHASE_ORDER_ACTION_LABELS[a]}
              </Button>
            ))}
          {o.status === "submitted" &&
            session.permissions.includes("purchases.approve") &&
            o.approvalBlockedBy &&
            o.approvalBlockedBy !== "no_permission" && (
              <Button disabled aria-describedby="approval-blocked">
                Aprovar
              </Button>
            )}
        </div>
        {o.status === "submitted" &&
          o.approvalBlockedBy &&
          o.approvalBlockedBy !== "no_permission" &&
          session.permissions.includes("purchases.approve") && (
            <p id="approval-blocked" className="text-sm text-muted-foreground">
              {approvalMessages[o.approvalBlockedBy]}
            </p>
          )}
      </section>
      <section className="min-w-0 space-y-3">
        <h2 className="text-lg font-semibold">Itens</h2>
        <div className="rounded-xl border bg-card">
          <Table
            tabIndex={0}
            aria-label="Itens pedidos e recebidos"
            className="focus-visible:outline-2 focus-visible:outline-ring"
          >
            <TableHeader>
              <TableRow>
                {[
                  "Apresentação",
                  "Embalagens",
                  "Preço por embalagem",
                  "Doses por embalagem",
                  "Doses pedidas",
                  "Doses recebidas",
                  "Total",
                ].map((h) => (
                  <TableHead key={h}>{h}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {o.items.map((i) => (
                <TableRow key={i.id}>
                  <TableCell>
                    <p className="font-medium">{i.productName}</p>
                    <p className="text-xs text-muted-foreground">
                      {i.vaccineName} · {i.manufacturer}
                    </p>
                  </TableCell>
                  <TableCell>{i.packs}</TableCell>
                  <TableCell>{formatMoney(i.packPrice, 4)}</TableCell>
                  <TableCell>{i.dosesPerPack}</TableCell>
                  <TableCell>{i.doses}</TableCell>
                  <TableCell>{i.receivedDoses}</TableCell>
                  <TableCell>{formatMoney(i.lineTotal)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
      <section className="surface space-y-4 p-5">
        <h2 className="text-lg font-semibold">Linha do tempo</h2>
        <ol className="space-y-5 border-l-2 border-border pl-5">
          {events
            .filter((e): e is [string, C.PersonStamp | C.ReasonStamp] => e[1] !== null)
            .sort((a, b) => a[1].at.localeCompare(b[1].at))
            .map(([label, event]) => (
              <li key={label}>
                <p className="font-semibold">{label}</p>
                <p className="text-sm text-muted-foreground">
                  {event.name} ·{" "}
                  {dateTime(event.at, session.units.find((u) => u.id === session.activeUnitId)!.timezone)}
                </p>
                {"reason" in event && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{event.reason}</p>}
              </li>
            ))}
        </ol>
      </section>
      {action && (
        <Modal
          title={action === "cancel" ? "Cancelar pedido" : C.PURCHASE_ORDER_ACTION_LABELS[action]}
          description={`Confirme a ação no pedido ${o.number}.`}
          onClose={() => setAction(null)}
        >
          {action === "approve" && o.splitOrderWarning && <Notice>{splitMessage}</Notice>}
          {reasonRequired ? (
            <SupplyForm
              schema={C.PurchaseOrderReasonRequestSchema}
              defaults={{ version: o.version, reason: "" }}
              label="Confirmar"
              onReload={reload}
              onSave={async (data) => {
                await purchases[action](o.id, data);
                setMessage("Ação realizada com sucesso.");
                reload();
              }}
            >
              <Field name="reason" label="Motivo" type="textarea" help="De 3 a 500 caracteres." required />
            </SupplyForm>
          ) : (
            <SupplyForm
              schema={C.PurchaseOrderTransitionRequestSchema}
              defaults={{ version: o.version }}
              label="Confirmar"
              onReload={reload}
              onSave={async (data) => {
                const method =
                  action === "submit" ? purchases.submit : action === "approve" ? purchases.approve : purchases.send;
                await method(o.id, data);
                setMessage("Ação realizada com sucesso.");
                reload();
              }}
            >
              <p className="text-sm">
                {C.PURCHASE_ORDER_ACTION_LABELS[action]} · {formatMoney(o.total)}
              </p>
            </SupplyForm>
          )}
        </Modal>
      )}
    </>
  );
}
