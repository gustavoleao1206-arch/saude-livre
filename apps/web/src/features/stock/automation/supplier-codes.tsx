"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  StockPage,
  Section,
  Filter,
  Table,
  Modal,
  Notice,
  Result,
  useStock,
  useSupplies,
  useLoad,
  allPages,
  dateTime,
} from "../shared";
import { AutomationState } from "./common";
export function SupplierCodesPage() {
  return (
    <StockPage title="Códigos do fornecedor" permission="stock.catalog.manage" network>
      <SupplierCodes />
    </StockPage>
  );
}
function SupplierCodes() {
  const { stock, timezone } = useStock(),
    { suppliers } = useSupplies();
  const [supplierId, setSupplierId] = useState("");
  const list = useLoad(
    useCallback(() => stock.supplierCodes({ supplierId: supplierId || undefined }), [stock, supplierId]),
  );
  const options = useLoad(useCallback(() => allPages((cursor) => suppliers.list({ cursor })), [suppliers]));
  const [selected, setSelected] = useState<C.StockSupplierCode>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(),
    [result, setResult] = useState("");
  async function remove() {
    if (!selected || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await stock.removeSupplierCode(selected.id);
      setSelected(undefined);
      setResult("Vínculo desfeito.");
      list.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Section title="Filtro por fornecedor">
        <AutomationState state={options} />
        <Filter
          label="Fornecedor"
          value={supplierId}
          onChange={setSupplierId}
          options={{
            "": "Todos os fornecedores",
            ...Object.fromEntries((options.data ?? []).map((s) => [s.id, s.tradeName || s.corporateName])),
          }}
        />
      </Section>
      <Result>{result}</Result>
      <AutomationState state={list} />
      {list.data && (
        <Section title="Vínculos memorizados">
          {!list.data.items.length && <p>Nenhum código do fornecedor nesta seleção.</p>}
          {list.data.items.length >= C.STOCK_SUPPLIER_CODE_LIST_LIMIT && (
            <Notice>Mostrando até {C.STOCK_SUPPLIER_CODE_LIST_LIMIT} vínculos; filtre por fornecedor.</Notice>
          )}
          {list.data.items.length > 0 && (
            <Table
              caption="Códigos do fornecedor"
              labels={[
                "Fornecedor",
                "Código",
                "Apresentação",
                "Unidade comercial",
                "Quem vinculou e quando",
                "Última nota",
                "Último uso",
                "Ações",
              ]}
            >
              {list.data.items.map((r) => (
                <tr key={r.id}>
                  <td>{r.supplier.name}</td>
                  <td className="break-all">{r.code}</td>
                  <td>
                    {r.product.tradeName}
                    <br />
                    {r.product.manufacturer}
                  </td>
                  <td>{C.COMMERCIAL_UNIT_LABELS[r.commercialUnit]}</td>
                  <td>
                    {r.confirmed.name} · {dateTime(r.confirmed.at, timezone)}
                  </td>
                  <td>
                    {r.lastReceiptId ? (
                      <Link className="underline" href={`/estoque/recebimentos/${r.lastReceiptId}`}>
                        Ver última nota
                      </Link>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>{dateTime(r.lastUsedAt, timezone)}</td>
                  <td>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setSelected(r);
                        setError(undefined);
                      }}
                    >
                      Desfazer vínculo
                    </Button>
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Section>
      )}
      {selected && (
        <Modal
          title="Desfazer vínculo"
          onClose={() => {
            if (!busy) setSelected(undefined);
          }}
        >
          <p>O próximo recebimento com o código {selected.code} vai pedir a apresentação de novo.</p>
          {!!error && <AutomationState state={{ loading: false, error, reload: () => void remove() }} />}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setSelected(undefined)}>
              Cancelar
            </Button>
            <Button type="button" loading={busy} onClick={() => void remove()}>
              Confirmar desfazer vínculo
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
