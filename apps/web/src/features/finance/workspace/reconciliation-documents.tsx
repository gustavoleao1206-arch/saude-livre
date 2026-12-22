"use client";
import Link from "next/link";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useCommerce } from "@/features/sales/shared";
import { unitToday } from "../shared";
import { Cell, Chip, DataTable, ListFooter, Money, MonthBox, Panel, plural, Row, shortDate, Toolbar } from "./ui";
import { useFinanceUrl } from "./url";
import { useList } from "./use-list";

/** Despesas do mês sem documento fiscal: a mesma lista que o fechamento do mês cobra (ADR-0056). */
export function MonthDocuments() {
  const { finance, can, timezone } = useCommerce();
  const { params, update } = useFinanceUrl();
  const current = unitToday(timezone).slice(0, 7);
  const asked = params.get("mes");
  const month = C.CompetenceMonthSchema.safeParse(asked).success ? asked! : current;
  const [summary, setSummary] = useState<Pick<C.MissingDocumentPage, "count" | "total">>();
  const list = useList(
    useCallback(
      async (cursor?: string) => {
        const { count, total, ...page } = await finance.missingDocuments({ month, cursor, limit: 50 });
        setSummary({ count, total });
        return { ...page, items: page.items.map((d) => ({ ...d, id: d.titleId })) };
      },
      [finance, month],
    ),
  );
  return (
    <>
      <Toolbar>
        <MonthBox label="Mês da despesa" value={month} onChange={(v) => update({ mes: v === current ? null : v })} />
      </Toolbar>
      <Panel
        title="Despesas sem nota ou recibo"
        aside={
          !!summary?.count && (
            <p className="text-sm text-muted-foreground">
              {plural(summary.count, "despesa", "despesas")}, <Money value={summary.total} />
            </p>
          )
        }
      >
        <p className="border-b px-4 py-3 text-sm text-muted-foreground">
          Abra a despesa, anexe o documento e informe o número. O mês só fecha depois disso
          {can("accounting.read") && (
            <>
              , ou com a dispensa no{" "}
              <Link className="text-link underline" href="/contabil/fechamento">
                fechamento do mês
              </Link>
            </>
          )}
          .
        </p>
        {list.items.length > 0 && (
          <DataTable
            caption="Despesas sem documento fiscal"
            columns={[
              { label: "Data", kind: "date" },
              { label: "Fornecedor e despesa", kind: "main" },
              { label: "Valor", kind: "money" },
              { label: "Situação", kind: "aux" },
              { label: "Ação", kind: "action" },
            ]}
          >
            {list.items.map((d) => (
              <Row key={d.id}>
                <Cell kind="date">{shortDate(d.on)}</Cell>
                <Cell kind="main">
                  <span className="font-semibold break-words">{d.counterparty}</span>
                  <span className="block text-xs break-words text-muted-foreground">
                    {[d.description, d.category, d.unitName].filter(Boolean).join(" · ")}
                  </span>
                </Cell>
                <Cell kind="money" lead className="font-semibold">
                  <Money value={d.amount} />
                </Cell>
                <Cell kind="aux">
                  <Chip tone={d.paid ? "success" : "neutral"}>{d.paid ? "Paga" : "Em aberto"}</Chip>
                </Cell>
                <Cell kind="action">
                  <Button asChild size="sm" variant="outline" className="h-9 px-3">
                    <Link
                      href={`/financeiro/titulos/${d.titleId}`}
                      aria-label={`Informar o documento de ${d.counterparty}, ${d.description}`}
                    >
                      Informar
                    </Link>
                  </Button>
                </Cell>
              </Row>
            ))}
          </DataTable>
        )}
        <ListFooter
          list={list}
          noun={["despesa", "despesas"]}
          filtered={false}
          empty={{ title: "Nenhum documento pendente", description: "Todas as despesas do mês têm documento." }}
        />
      </Panel>
    </>
  );
}
