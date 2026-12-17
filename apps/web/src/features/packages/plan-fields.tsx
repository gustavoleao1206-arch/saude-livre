"use client";
import { useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, GripVertical, Plus, Search, Trash2, Undo2, CheckCircle2, AlertCircle } from "lucide-react";
import * as C from "@sl/contracts";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { dateTime, useCommerce } from "@/features/sales/shared";
import { ageLabel, currency, percentLabel, rearrange, type Plan, type PlanLine, type Simulation } from "./plan-model";
import { quantity, searchKey, validity } from "./catalog-model";

export type PlanEdit = { plan: Plan; patch: (data: Partial<Plan>) => void };
type Resource = { models: C.VaccinePackage[]; book: C.PackageOfferBook; calc: Simulation };
const hint = "text-sm leading-5 text-muted-foreground";
const input = "grid min-w-0 gap-1.5 text-sm font-medium";
export function Identity({ plan, patch, models }: PlanEdit & Pick<Resource, "models">) {
  const key = searchKey(plan.name);
  const similar =
    key.length < 2
      ? []
      : models.filter((m) => searchKey(m.name).includes(key) || key.includes(searchKey(m.name))).slice(0, 4);
  return (
    <div className="space-y-4">
      <label className={input}>
        Nome do pacote
        <Input
          autoComplete="off"
          value={plan.name}
          maxLength={120}
          onChange={(e) => patch({ name: e.target.value })}
          placeholder="Ex. Proteção no primeiro ano"
          required
        />
      </label>
      {similar.length > 0 && (
        <div className="rounded-lg border bg-muted/40 p-3 text-sm">
          <p>Confira os modelos com nome semelhante antes de continuar.</p>
          {similar.map((m) => (
            <div key={m.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {m.name} · {m.status === "active" ? "Ativo" : "Inativo"}
              </span>
              <Link
                className="inline-flex min-h-10 items-center font-medium text-link underline"
                onNavigate={(e) => {
                  if (!window.dispatchEvent(new Event("package-view-will-change", { cancelable: true })))
                    e.preventDefault();
                }}
                href={"/pacotes/novo?duplicar=" + m.id}
              >
                Duplicar como rascunho
              </Link>
            </div>
          ))}
        </div>
      )}
      <label className={input}>
        Descrição curta{" "}
        <Textarea
          rows={2}
          maxLength={500}
          value={plan.description}
          onChange={(e) => patch({ description: e.target.value })}
          placeholder="Descrição interna opcional, sem dados pessoais."
        />
      </label>
      <fieldset className="space-y-2">
        <legend className="font-medium">Faixa etária comercial</legend>
        <div className="grid grid-cols-2 gap-3">
          {(["min", "max"] as const).map((k) => (
            <label key={k} className={input}>
              {k === "min" ? "Idade inicial (meses)" : "Idade final (meses)"}
              <Input
                inputMode="numeric"
                maxLength={5}
                value={plan[k]}
                onChange={(e) => patch({ [k]: e.target.value })}
                placeholder="Sem limite"
                aria-label={k === "min" ? "Idade inicial (meses)" : "Idade final (meses)"}
              />
              <span className={hint}>{ageLabel(plan[k])}</span>
            </label>
          ))}
        </div>
        <p className={hint}>
          Deixe em branco para não limitar. Zero representa o nascimento. A indicação clínica depende da equipe
          habilitada.
        </p>
      </fieldset>
    </div>
  );
}

export function Composition({ plan, patch, calc, book }: PlanEdit & Omit<Resource, "models">) {
  const [q, search] = useState("");
  const [last, remember] = useState<{ line: PlanLine; index: number }>();
  const [alert, message] = useState("");
  const add = (id: string) => {
    const position = plan.items.findIndex((i) => i.id === id);
    if (position >= 0) {
      message("Essa vacina já faz parte do pacote. Ajuste o número de doses na linha " + (position + 1) + ".");
      document.getElementById("doses-" + id)?.focus();
      return;
    }
    if (plan.items.length >= C.PACKAGE_ITEMS_MAX) {
      message("O limite é de 20 vacinas por pacote.");
      return;
    }
    patch({ items: [...plan.items, { id, count: "1", interval: "" }] });
    search("");
    message("Vacina incluída. Confira a quantidade de doses.");
    document.getElementById("buscar-vacina")?.focus();
  };
  const adjust = (i: number, v: Partial<PlanLine>) =>
    patch({ items: plan.items.map((row, n) => (i === n ? { ...row, ...v } : row)) });
  const move = (i: number, to: number) => {
    if (to < 0 || to >= plan.items.length) return;
    patch({ items: rearrange(plan.items, i, to) });
    message("Vacina movida para a posição " + (to + 1) + ".");
  };
  const filtered = book.vaccines.filter((v) => searchKey(v.name).includes(searchKey(q)));
  return (
    <div className="space-y-4">
      <p className={hint}>
        Escolha uma vacina para adicionar {plan.items.length ? "à composição" : "a primeira dose"}. Somente vacinas
        ativas vinculadas ao cartão.
      </p>
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-3 size-4" aria-hidden />
        <Input
          id="buscar-vacina"
          aria-label="Buscar vacina"
          placeholder="Buscar vacina"
          value={q}
          className="h-10 ps-9"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (filtered.length === 1) add(filtered[0]!.id);
            }
          }}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <div
        className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto p-1"
        role="group"
        aria-label="Vacinas disponíveis"
      >
        {filtered.length === 0 && (
          <p className={hint}>Nenhuma vacina elegível. Confira a busca e o cadastro do cartão.</p>
        )}
        {filtered.map((v) => {
          const exists = plan.items.some((l) => l.id === v.id);
          return (
            <Button
              key={v.id}
              type="button"
              variant={exists ? "secondary" : "outline"}
              size="sm"
              className="h-auto whitespace-normal text-left"
              onClick={() => add(v.id)}
            >
              {exists ? <CheckCircle2 aria-hidden /> : <Plus aria-hidden />}
              {v.name}
            </Button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">{quantity(plan.items.length, calc.doses)}</p>
        {last && !plan.items.some((l) => l.id === last.line.id) && plan.items.length < C.PACKAGE_ITEMS_MAX && (
          <Button
            variant="ghost"
            type="button"
            onClick={() => {
              const next = [...plan.items];
              next.splice(last.index, 0, last.line);
              patch({ items: next });
              remember(undefined);
              message("Remoção desfeita.");
            }}
          >
            <Undo2 aria-hidden /> Desfazer remoção
          </Button>
        )}
      </div>
      {alert && (
        <p role="status" className={hint}>
          {alert}
        </p>
      )}
      <ol className="space-y-2">
        {calc.lines.map(({ line, v }, i) => (
          <li
            key={line.id}
            className="flex flex-wrap items-center gap-2 rounded-xl border p-3"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const key = e.dataTransfer.getData("application/x-sl-vaccine");
              const from = plan.items.findIndex((l) => l.id === key);
              if (from >= 0) move(from, i);
            }}
          >
            <span
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("application/x-sl-vaccine", line.id);
                e.dataTransfer.effectAllowed = "move";
              }}
              className="flex cursor-grab items-center gap-1 text-muted-foreground"
            >
              <GripVertical className="size-4" aria-hidden />
              {i + 1}.
            </span>
            <strong className="min-w-20 flex-1 text-sm">{v?.name ?? "Vacina indisponível"}</strong>
            <label className="grid w-16 gap-1 text-xs">
              Doses
              <Input
                id={"doses-" + line.id}
                inputMode="numeric"
                value={line.count}
                maxLength={2}
                aria-label={"Número de doses da vacina " + (i + 1)}
                onChange={(e) => adjust(i, { count: e.target.value })}
              />
            </label>
            {Number(line.count) > 1 && (
              <label className="grid w-24 gap-1 text-xs">
                Intervalo (dias)
                <Input
                  aria-label={"Intervalo sugerido em dias da vacina " + (i + 1)}
                  placeholder="Opcional"
                  inputMode="numeric"
                  maxLength={5}
                  value={line.interval}
                  onChange={(e) => adjust(i, { interval: e.target.value })}
                />
              </label>
            )}
            <div className="flex items-center">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={i === 0}
                aria-label={"Subir vacina " + (i + 1)}
                onClick={() => move(i, i - 1)}
              >
                <ArrowUp />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={i === plan.items.length - 1}
                aria-label={"Descer vacina " + (i + 1)}
                onClick={() => move(i, i + 1)}
              >
                <ArrowDown />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={"Remover vacina " + (i + 1)}
                onClick={() => {
                  remember({ line, index: i });
                  patch({ items: plan.items.filter((l) => l.id !== line.id) });
                  message("Vacina removida.");
                }}
              >
                <Trash2 />
              </Button>
            </div>
          </li>
        ))}
      </ol>
      <p className={hint}>
        Até 20 vacinas e 10 doses de cada. A ordem comercial não determina datas de aplicação. Intervalos e indicação
        ficam a definir pela equipe clínica.
      </p>
    </div>
  );
}
export function Conditions({ plan, patch, calc, book }: PlanEdit & Omit<Resource, "models">) {
  const { session, unitId, timezone, network } = useCommerce();
  const origin = session.units.find((u) => u.id === unitId);
  const manager = network("sales.prices.manage");
  const costs = network("packages.manage") && session.permissions.includes("stock.costs.read");
  return (
    <div className="space-y-5 text-sm">
      <div className="rounded-lg border p-3">
        <h3 className="font-semibold">Tabela vigente · {origin?.name}</h3>
        <p className={hint}>
          Valores particulares de Vendas e Caixa. Os contratos empresariais seguem as próprias condições.
        </p>
        <ul className="my-2 divide-y">
          {calc.lines.map(({ v, qty, subtotal, line }) => (
            <li key={line.id} className="flex flex-wrap justify-between gap-2 py-2">
              <span>
                {qty} × {v?.name ?? "Indisponível"}
              </span>
              <strong>{subtotal === null ? "Sem preço avulso" : currency(subtotal)}</strong>
            </li>
          ))}
        </ul>
        <p className="flex flex-wrap justify-between gap-2 border-t pt-2 font-semibold">
          Total avulso <span>{currency(calc.loose)}</span>
        </p>
        {manager && (
          <Link
            target="_blank"
            rel="noopener"
            className="mt-2 inline-flex min-h-10 items-center text-link underline"
            href="/vendas/precos"
          >
            Consultar tabela e cadastrar preços
          </Link>
        )}
      </div>
      <fieldset className="grid gap-3">
        <legend className="mb-2 font-semibold">Simular uma oferta</legend>
        <div className="flex flex-wrap gap-3">
          {(["price", "discount"] as const).map((m) => (
            <label key={m} className="flex min-h-10 items-center gap-2">
              <input
                type="radio"
                name="simulation"
                checked={plan.mode === m}
                onChange={() => patch({ mode: m, amount: "" })}
              />
              {m === "price" ? "Valor final" : "Desconto sobre o avulso"}
            </label>
          ))}
        </div>
        <label className={input}>
          {plan.mode === "price" ? "Valor final (R$)" : "Desconto (%)"}
          <Input
            value={plan.amount}
            placeholder="Opcional"
            onChange={(e) => patch({ amount: e.target.value })}
            maxLength={20}
            inputMode="decimal"
          />
        </label>
        {calc.issue && (
          <p role="alert" className="text-destructive">
            {calc.issue}
          </p>
        )}
        <p className={hint}>
          Simulação sem alteração da tabela. A alçada para descontos em vendas é de{" "}
          {book.discountLimitPercent.replace(".", ",")}%. A venda verifica o desconto efetivo e o acúmulo.
        </p>
        {calc.percent !== null && calc.percent > C.moneyToCents(book.discountLimitPercent) && (
          <p className="rounded-lg bg-warning-soft p-2 text-warning">
            Como desconto em venda, esse percentual exige aprovação independente.
          </p>
        )}
        {calc.shares.length > 0 && (
          <details>
            <summary className="cursor-pointer py-2 font-medium">Ver rateio da simulação por dose</summary>
            <ol className="grid grid-cols-2 gap-1 text-xs">
              {calc.shares.map((s, i) => (
                <li key={i}>
                  Dose {i + 1} · {currency(s)}
                </li>
              ))}
            </ol>
          </details>
        )}
        {costs && (
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer py-1 font-semibold">Gestão · Custo e margem estimados</summary>
            <p className={hint}>
              Última entrada de compra sem bonificação, não estornada, na unidade. Arredondamento após somar os custos.
            </p>
            {calc.lines.map(({ v, line }) => (
              <p key={line.id} className="mt-2">
                {v?.name ?? "Indisponível"} ·{" "}
                {v?.cost && v.costAt
                  ? "R$ " + v.cost.replace(".", ",") + " por dose · " + dateTime(v.costAt, timezone)
                  : "Custo pendente"}
              </p>
            ))}
            <p className="mt-2 font-semibold">Custo total · {currency(calc.cost)}</p>
            <p>
              Margem bruta estimada · {currency(calc.margin)}{" "}
              {calc.marginPercent !== null && "(" + percentLabel(calc.marginPercent) + ")"}
            </p>
          </details>
        )}
      </fieldset>
      <fieldset className="grid gap-2 border-t pt-2">
        <legend className="font-semibold">Prazo de uso</legend>
        <label className="flex min-h-10 items-center gap-2">
          <input type="checkbox" checked={!plan.limited} onChange={(e) => patch({ limited: !e.target.checked })} />
          Sem prazo
        </label>
        {plan.limited && (
          <label className={input}>
            Prazo de uso (meses)
            <Input
              inputMode="numeric"
              maxLength={4}
              value={plan.months}
              onChange={(e) => patch({ months: e.target.value })}
            />
          </label>
        )}
        <p className={hint}>
          O prazo para usar as doses começa na confirmação da venda. A validade da proposta limita a data para comprar.
        </p>
      </fieldset>
      <fieldset className="space-y-1">
        <legend className="mb-2 font-semibold">Unidades para atendimento</legend>
        <p>A unidade da venda sempre atende o pacote. Unidade em consulta · {origin?.name}</p>
        <p className={hint}>
          Modelos da rede podem autorizar unidades adicionais. O sistema valida o CNPJ da unidade que vendeu e as regras
          de acerto entre unidades.
        </p>
        {session.units.map((u) => {
          const checked = plan.units.includes(u.id);
          const other = u.legalEntityId !== origin?.legalEntityId && !book.intercompany;
          return (
            <label key={u.id} className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                disabled={!checked && (other || plan.units.length >= C.PACKAGE_UNITS_MAX)}
                checked={checked}
                onChange={() =>
                  patch({ units: checked ? plan.units.filter((id) => id !== u.id) : [...plan.units, u.id] })
                }
              />
              <span>
                {u.name}
                {other
                  ? " · CNPJ diferente, sem intercâmbio"
                  : u.id === unitId
                    ? " · também para vendas de outra unidade autorizada"
                    : ""}
              </span>
            </label>
          );
        })}
      </fieldset>
    </div>
  );
}

export function Preview({
  plan,
  calc,
  book,
  go,
}: {
  plan: Plan;
  calc: Simulation;
  book: C.PackageOfferBook;
  go: (i: number) => void;
}) {
  const { session, unitId } = useCommerce();
  const origin = session.units.find((u) => u.id === unitId);
  const missing = calc.lines.filter((i) => i.subtotal === null);
  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border p-4">
        <p className={hint}>Prévia para o cliente · {origin?.name}</p>
        <h3 className="text-lg font-semibold">{plan.name}</h3>
        <p>
          {quantity(plan.items.length, calc.doses)} · {validity(plan.limited ? Number(plan.months) : null)}
        </p>
        <ul className="grid gap-1">
          {calc.lines.map(({ v, qty, line }) => (
            <li key={line.id}>
              {v?.name} · {qty} {qty === 1 ? "dose" : "doses"}
            </li>
          ))}
        </ul>
        <p>
          Atendimento em{" "}
          {session.units
            .filter(
              (u) =>
                u.id === unitId ||
                (plan.units.includes(u.id) && (book.intercompany || u.legalEntityId === origin?.legalEntityId)),
            )
            .map((u) => u.name)
            .join(", ")}
          .
        </p>
        <p className="font-medium">
          {calc.amount !== null ? "Valor simulado · " + currency(calc.amount) : "Preço a confirmar na tabela vigente"}
        </p>
        <p className={hint}>A definir pela equipe clínica · indicação, intervalos e datas.</p>
      </section>
      <h3 className="font-semibold">Conferência interna</h3>
      <ul className="divide-y text-sm">
        {[
          { ok: true, text: "Identificação e faixa etária", step: 0 },
          { ok: true, text: "Composição e quantidade de doses", step: 1 },
          {
            ok: !missing.length,
            text: missing.length
              ? "Sem preço avulso · " + missing.map((i) => i.v?.name).join(", ")
              : "Preços avulsos localizados",
            step: 2,
          },
          { ok: false, text: "Cadastrar o preço do novo modelo após salvar", step: 2 },
          {
            ok: !!book.termId,
            text: book.termId ? "Termo publicado" : "A venda depende da publicação do termo pelo administrador",
            step: 3,
          },
        ].map(({ ok, text, step }, i) => (
          <li key={i} className="flex items-center gap-2 py-2">
            {ok ? (
              <CheckCircle2 aria-hidden className="size-4 shrink-0 text-success" />
            ) : (
              <AlertCircle aria-hidden className="size-4 shrink-0 text-warning" />
            )}
            <span className="flex-1">{text}</span>
            {step < 3 ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => go(step)}>
                Revisar
              </Button>
            ) : (
              <Link className="text-link underline" target="_blank" rel="noopener" href="/pacotes/termo">
                Abrir termo
              </Link>
            )}
          </li>
        ))}
      </ul>
      <p className={hint}>
        Salvar cria o modelo ativo no catálogo. A venda só fica liberada com a composição válida, os preços e o termo
        publicados.
      </p>
    </div>
  );
}
