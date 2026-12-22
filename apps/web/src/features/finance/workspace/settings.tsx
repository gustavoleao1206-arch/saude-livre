"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ChevronRight } from "lucide-react";
import { useFormContext, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import * as C from "@sl/contracts";
import { EmptyState } from "@/components/ds/empty-state";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  brazilianMoneySchema,
  Field,
  formatMoney,
  Modal,
  moneyInput,
  optionsFor,
  Stamp,
  useCommerce,
  useLoad,
} from "@/features/sales/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import { contractInput } from "@/features/sales/validation";
import { ProblemError } from "@/lib/api/problem";
import { useIntercompany } from "../intercompany/shared";
import { FinanceFrame, FinanceGate } from "./frame";
import { Chip, Drawer, Loading, Panel, plural, Problem, SearchBox, Toolbar } from "./ui";
import { useFinanceUrl, useRemembered } from "./url";

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");

/** Uma regra do Financeiro. As de `href` têm a própria tela, que é o único lugar onde se editam. */
interface Rule {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly reach: string;
  readonly value: ReactNode;
  /** O que a busca encontra além do nome e da descrição. */
  readonly words?: string;
  readonly href?: string;
  readonly editor?: ReactNode;
  /** Por que a pessoa só consulta. */
  readonly locked?: string | null;
  readonly attention?: boolean;
}
interface Group {
  readonly title: string;
  readonly rules: readonly Rule[];
}

export function SettingsWorkspace() {
  return (
    <FinanceGate title="Configurações do Financeiro">
      <Settings />
    </FinanceGate>
  );
}
function Settings() {
  const { finance, network, unitId, session } = useCommerce();
  const { data: intercompany } = useIntercompany();
  const { params, update } = useFinanceUrl();
  const [text, setText] = useRemembered("settings-search");
  const readsNetwork = network("finance.read") || network("admin.settings.manage");
  const state = useLoad(
    useCallback(async () => {
      const [unit, banks, acquirers, categories, openings, between] = await Promise.all([
        finance.unitSettings(unitId),
        finance.accounts({ kind: "bank", status: "active" }),
        finance.acquirers(),
        finance.categories({ status: "active" }),
        finance.openings({ status: "pending", limit: 100 }),
        readsNetwork ? intercompany.settings() : null,
      ]);
      return {
        unit,
        banks: banks.items,
        acquirers: acquirers.items,
        categories: categories.items,
        openings: openings.items.length,
        between,
      };
    }, [finance, intercompany, unitId, readsNetwork]),
  );
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const d = state.data;
  if (!d)
    return (
      <FinanceFrame title="Configurações do Financeiro" description="As regras que valem para as telas do Financeiro">
        {state.error ? <Problem state={state} /> : <Loading />}
      </FinanceFrame>
    );
  const manage = network("finance.settings.manage");
  const locked = manage ? null : "Só quem administra o Financeiro da rede altera.";
  const close = () => {
    setDirty(false);
    setLeaving(false);
    update({ item: null });
  };
  const saved = () => {
    close();
    state.reload();
    toast.success("Configuração salva.");
  };
  const editor = { onDirty: setDirty, onSaved: saved, onStale: state.reload };
  const only = `Só ${d.unit.unitName}`;
  const active = d.acquirers.filter((a) => a.status === "active");
  const noFee = active.filter((a) => !a.feeRules.length).length;
  const entity = session.units.find((u) => u.id === unitId)?.legalEntityId;
  const money = (
    key: string,
    field: "cashTolerance" | "cashExpenseLimit" | "cashIncomeLimit",
    name: string,
    description: string,
    help: string,
  ): Rule => ({
    key,
    name,
    description,
    reach: only,
    value: formatMoney(d.unit[field]),
    words: "caixa dinheiro limite",
    locked,
    editor: <UnitMoney key={d.unit.version} settings={d.unit} field={field} label={name} help={help} {...editor} />,
  });
  const groups: Group[] = [
    {
      title: "Caixa e recebimentos do balcão",
      rules: [
        {
          key: "conta-recebimento",
          name: "Conta do PIX e das transferências",
          description: "O banco em que entra o PIX e a transferência recebidos na venda.",
          reach: only,
          value: d.unit.receivingAccount?.name ?? "Falta escolher",
          attention: !d.unit.receivingAccount,
          words: "banco recebimento",
          locked,
          editor: (
            <ReceivingAccount
              key={d.unit.version}
              settings={d.unit}
              banks={d.banks.filter((a) => a.legalEntityId === entity)}
              {...editor}
            />
          ),
        },
        money(
          "diferenca-caixa",
          "cashTolerance",
          "Diferença aceita no fechamento do caixa",
          "Até este valor, o caixa fecha sem conferência de outra pessoa.",
          "Um caixa com despesa sempre passa por conferência, mesmo dentro deste valor.",
        ),
        money(
          "limite-despesa",
          "cashExpenseLimit",
          "Limite por despesa paga pelo caixa",
          "O máximo de cada despesa paga com o dinheiro do caixa.",
          "Acima dele, a despesa entra em Contas a pagar.",
        ),
        money(
          "limite-receita",
          "cashIncomeLimit",
          "Limite por receita extra do caixa",
          "O máximo de cada entrada avulsa, que não vem de venda.",
          "Acima de R$ 1.000,00, só o administrador altera.",
        ),
      ],
    },
    {
      title: "Cartões",
      rules: [
        {
          key: "adquirentes",
          name: "Maquininhas e taxas",
          description: "A taxa de cada maquininha, os prazos e o banco em que ela deposita.",
          reach: "Toda a rede",
          value: noFee
            ? `${plural(noFee, "maquininha sem taxa", "maquininhas sem taxa")}`
            : active.length
              ? plural(active.length, "maquininha ativa", "maquininhas ativas")
              : "Nenhuma cadastrada",
          attention: noFee > 0,
          words: `adquirente credito debito repasse ${d.acquirers.map((a) => a.name).join(" ")}`,
          href: "/financeiro/adquirentes",
        },
      ],
    },
    {
      title: "Contas e classificação",
      rules: [
        {
          key: "contas",
          name: "Bancos, caixas e cofres",
          description: "O cadastro de cada conta, com agência e número para importar o extrato.",
          reach: "Por conta",
          value: "Em Contas e extratos",
          words: "agencia numero extrato",
          href: "/financeiro/contas",
        },
        {
          key: "saldo-inicial",
          name: "Saldo inicial das contas",
          description: "O dinheiro que já estava na conta no primeiro dia. Uma pessoa pede e outra aprova.",
          reach: "Por conta",
          value: d.openings ? plural(d.openings, "pedido a aprovar", "pedidos a aprovar") : "Nada a aprovar",
          attention: d.openings > 0,
          words: "implantacao abertura",
          href: "/financeiro/saldo-inicial",
        },
        {
          key: "categorias",
          name: "Categorias de receita e despesa",
          description: "Como cada conta é classificada nos relatórios e na DRE.",
          reach: "Toda a rede",
          value: plural(d.categories.length, "categoria ativa", "categorias ativas"),
          words: "plano classificacao",
          href: "/financeiro/categorias",
        },
      ],
    },
    ...(d.between
      ? [
          {
            title: "Entre CNPJs",
            rules: [
              {
                key: "entre-cnpjs",
                name: "Doses e transferências entre CNPJs",
                description: "Permite aplicar ou transferir a dose de um CNPJ em outro da rede.",
                reach: "Toda a rede",
                value: d.between.crossEntityEnabled ? "Ligado" : "Desligado",
                words: "acerto matriz filial",
                locked: network("admin.settings.manage") ? null : "Só o administrador da rede altera.",
                editor: <Between key={d.between.version} settings={d.between} {...editor} />,
              },
              {
                key: "taxa-dose",
                name: "Taxa por dose no acerto",
                description: "Somada ao custo da dose quando um CNPJ aplica a dose do outro.",
                reach: "Toda a rede",
                value: formatMoney(d.between.feePerDose),
                words: "acerto entre cnpjs",
                locked,
                editor: <DoseFee key={d.between.version} settings={d.between} {...editor} />,
              },
            ],
          },
        ]
      : []),
  ];
  const wanted = plain(text.trim()).split(/\s+/);
  const shown = groups
    .map((g) => ({
      ...g,
      rules: g.rules.filter((r) => {
        const all = plain([g.title, r.name, r.description, r.reach, r.words].join(" "));
        return wanted.every((w) => all.includes(w));
      }),
    }))
    .filter((g) => g.rules.length > 0);
  const open = groups.flatMap((g) => g.rules).find((r) => r.key === params.get("item") && r.editor);
  return (
    <FinanceFrame title="Configurações do Financeiro" description="Cada regra tem um lugar só para alterar">
      <Problem state={state} />
      <Toolbar>
        <SearchBox
          label="Procurar uma configuração"
          placeholder="Procurar: PIX, taxa, categoria…"
          value={text}
          onChange={setText}
        />
      </Toolbar>
      {shown.map((g) => (
        <Panel key={g.title} title={g.title}>
          <ul className="divide-y">
            {g.rules.map((r) => (
              <li key={r.key}>
                <RuleRow rule={r} onOpen={() => update({ item: r.key })} />
              </li>
            ))}
          </ul>
        </Panel>
      ))}
      {!shown.length && (
        <Panel>
          <div className="p-4 sm:p-6">
            <EmptyState
              title="Nenhuma configuração com esse nome"
              description="Tente outra palavra, como taxa, caixa ou categoria."
              action={
                <Button variant="outline" onClick={() => setText("")}>
                  Limpar a busca
                </Button>
              }
            />
          </div>
        </Panel>
      )}
      {open && (
        <Drawer title={open.name} description={open.description} onClose={() => (dirty ? setLeaving(true) : close())}>
          <dl className="flex flex-wrap gap-x-8 gap-y-3 rounded-xl border bg-card p-4 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Vale para</dt>
              <dd className="font-semibold">{open.reach}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Agora</dt>
              <dd className="font-semibold">{open.value}</dd>
            </div>
          </dl>
          {open.locked ? <p className="rounded-lg bg-info-soft px-3 py-2 text-sm">{open.locked}</p> : open.editor}
          {leaving && (
            <Modal
              title="Descartar a alteração?"
              description="Você mudou esta configuração e ainda não salvou."
              onClose={() => setLeaving(false)}
            >
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setLeaving(false)}>Continuar editando</Button>
                <Button variant="outline" onClick={close}>
                  Descartar
                </Button>
              </div>
            </Modal>
          )}
        </Drawer>
      )}
    </FinanceFrame>
  );
}

function RuleRow({ rule: r, onOpen }: { rule: Rule; onOpen: () => void }) {
  const content = (
    <>
      <span className="min-w-0">
        <span className="block text-sm font-semibold">{r.name}</span>
        <span className="block text-sm text-muted-foreground">{r.description}</span>
      </span>
      <span className="text-xs text-muted-foreground @2xl:text-right">{r.reach}</span>
      <span className="flex items-center justify-between gap-2 text-sm font-semibold @2xl:justify-end @2xl:text-right">
        {r.attention ? <Chip tone="warning">{r.value}</Chip> : <span className="min-w-0 break-words">{r.value}</span>}
        {r.href ? (
          <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
      </span>
    </>
  );
  const box =
    "grid w-full gap-x-6 gap-y-1 px-4 py-3 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @2xl:grid-cols-[minmax(0,1fr)_10rem_13rem] @2xl:items-center";
  return r.href ? (
    <Link href={r.href} className={box}>
      {content}
    </Link>
  ) : (
    <button type="button" onClick={onOpen} className={box}>
      {content}
    </button>
  );
}

// ---------------------------------------------------------------- as áreas de edição

interface EditorProps {
  onDirty: (dirty: boolean) => void;
  onSaved: () => void;
  /** Outra pessoa salvou antes: os valores da tela ficaram velhos. */
  onStale: () => void;
}
const SAVE = "Confirmar e salvar";

/** A alteração pendente, antes de salvar: o que vale agora e o que vai valer. */
function Pending({
  name,
  now,
  show,
  onDirty,
}: {
  name: string;
  now: string;
  /** O valor digitado como a pessoa lê; nulo quando ainda não vale. */
  show: (value: unknown) => string | null;
  onDirty: (dirty: boolean) => void;
}) {
  const { control } = useFormContext();
  const next = show(useWatch({ control, name }));
  const changed = next !== now;
  const report = useRef(onDirty);
  useEffect(() => report.current(changed), [changed]);
  return (
    <div
      role="status"
      className={changed && next ? "rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm" : "text-sm"}
    >
      {changed && next ? (
        <>
          <strong className="font-semibold">Alteração pendente:</strong> de {now} para {next}.
        </>
      ) : (
        <span className="text-muted-foreground">Nenhuma alteração pendente.</span>
      )}
    </div>
  );
}
const asMoney = (value: unknown) => {
  const parsed = brazilianMoneySchema().safeParse(value);
  return parsed.success ? formatMoney(parsed.data) : null;
};
const guarded =
  <T,>(save: (value: T) => Promise<unknown>, { onSaved, onStale }: EditorProps) =>
  async (value: T) => {
    try {
      await save(value);
    } catch (error) {
      if (error instanceof ProblemError && error.code === "resource.version_conflict") onStale();
      throw error;
    }
    onSaved();
  };

function useUnitSave(settings: C.FinanceUnitSettings) {
  const { finance } = useCommerce();
  return (change: Partial<C.FinanceUnitSettingsUpdateRequest>) =>
    finance.updateUnitSettings(settings.unitId, {
      receivingAccountId: settings.receivingAccount?.id ?? null,
      cashTolerance: settings.cashTolerance,
      cashExpenseLimit: settings.cashExpenseLimit,
      version: settings.version,
      ...change,
    });
}
function UnitMoney({
  settings,
  field,
  label,
  help,
  ...editor
}: EditorProps & {
  settings: C.FinanceUnitSettings;
  field: "cashTolerance" | "cashExpenseLimit" | "cashIncomeLimit";
  label: string;
  help: string;
}) {
  const save = useUnitSave(settings);
  return (
    <SupplyForm
      schema={z.object({ [field]: brazilianMoneySchema().pipe(C.MoneySchema) })}
      defaults={{ [field]: moneyInput(settings[field]) }}
      label={SAVE}
      savedMessage=""
      preventUnchanged
      onSave={guarded(save, editor)}
    >
      <Field name={field} label={label} type="money" help={help} />
      <Pending name={field} now={formatMoney(settings[field])} show={asMoney} onDirty={editor.onDirty} />
    </SupplyForm>
  );
}
function ReceivingAccount({
  settings,
  banks,
  ...editor
}: EditorProps & { settings: C.FinanceUnitSettings; banks: readonly C.FinanceAccount[] }) {
  const save = useUnitSave(settings);
  const options = optionsFor([...banks]);
  return (
    <SupplyForm
      schema={z.object({ receivingAccountId: z.string().transform((v) => v || null) })}
      defaults={{ receivingAccountId: settings.receivingAccount?.id ?? "" }}
      label={SAVE}
      savedMessage=""
      preventUnchanged
      onSave={guarded(save, editor)}
    >
      <Field
        name="receivingAccountId"
        label="Conta do PIX e das transferências"
        options={options}
        help="Só os bancos ativos do mesmo CNPJ da unidade."
      />
      <Pending
        name="receivingAccountId"
        now={settings.receivingAccount?.name ?? "nenhuma conta"}
        show={(v) => banks.find((b) => b.id === v)?.name ?? "nenhuma conta"}
        onDirty={editor.onDirty}
      />
    </SupplyForm>
  );
}
function Between({ settings, ...editor }: EditorProps & { settings: C.IntercompanySettings }) {
  const { data } = useIntercompany();
  const label = (on: unknown) => (on ? "ligado" : "desligado");
  return (
    <SupplyForm
      schema={C.IntercompanySettingsUpdateSchema}
      defaults={{ version: settings.version, crossEntityEnabled: settings.crossEntityEnabled }}
      label={SAVE}
      savedMessage=""
      preventUnchanged
      onSave={guarded((v) => data.updateSettings(v), editor)}
    >
      <SwitchField />
      <Pending
        name="crossEntityEnabled"
        now={label(settings.crossEntityEnabled)}
        show={label}
        onDirty={editor.onDirty}
      />
      <LastChange settings={settings} />
    </SupplyForm>
  );
}
function SwitchField() {
  const { control } = useFormContext();
  return (
    <FormField
      control={control}
      name="crossEntityEnabled"
      label="Doses e transferências entre CNPJs"
      help="Ligue só depois da palavra do contador e do acordo entre os CNPJs."
    >
      {(field, a11y) => (
        <Switch
          {...a11y}
          ref={field.ref}
          checked={field.value}
          onCheckedChange={field.onChange}
          onBlur={field.onBlur}
          className="border-foreground/60 data-unchecked:bg-muted-foreground motion-reduce:transition-none [&_span]:motion-reduce:transition-none"
        />
      )}
    </FormField>
  );
}
function DoseFee({ settings, ...editor }: EditorProps & { settings: C.IntercompanySettings }) {
  const { data } = useIntercompany();
  return (
    <SupplyForm
      schema={z
        .object({ version: z.number(), feePerDose: brazilianMoneySchema() })
        .transform(contractInput(C.IntercompanySettingsUpdateSchema))}
      defaults={{ version: settings.version, feePerDose: moneyInput(settings.feePerDose) }}
      label={SAVE}
      savedMessage=""
      preventUnchanged
      onSave={guarded((v) => data.updateSettings(v), editor)}
    >
      <Field
        name="feePerDose"
        label="Taxa por dose"
        type="money"
        help="Vale para as doses aplicadas depois da mudança. O que já foi lançado não muda."
      />
      <Pending name="feePerDose" now={formatMoney(settings.feePerDose)} show={asMoney} onDirty={editor.onDirty} />
      <LastChange settings={settings} />
    </SupplyForm>
  );
}
function LastChange({ settings }: { settings: C.IntercompanySettings }) {
  return settings.updated ? (
    <p className="text-xs text-muted-foreground">
      Última mudança nas regras entre CNPJs: <Stamp value={settings.updated} />
    </p>
  ) : null;
}
