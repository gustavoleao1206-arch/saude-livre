"use client";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { PenLine } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { PersonPicker } from "@/features/sales/quick-sale-people";
import { LoadState, useCommerce, useLoad } from "@/features/sales/shared";
import {
  choiceMissing,
  emptyChoice,
  oneClickChoice,
  suggested,
  suggestionLabel,
  withContractor,
  type ContractChoice,
  type Person,
} from "./choice";

/** Abre a ficha de alguém para corrigir ou vincular, com a volta para esta tela. Nulo = um cadastro novo. */
export type OpenRecord = (personId: string | null, focus?: "cpf" | "nascimento" | "contato" | "responsavel") => void;

/**
 * (ADR-0065) Quem contrata, quem representa e quem assume a dívida de UM pacote: a mesma peça no orçamento, na venda e
 * no termo. O cadastro só sugere, e nada vale antes do clique. Pagar não torna ninguém representante nem devedor.
 */
export function ContractParties({
  beneficiary,
  payer,
  onPayer,
  value,
  onChange,
  openRecord,
  disabled = false,
  heading = "Contratação e termo",
  savable = true,
}: {
  beneficiary: Person;
  payer: Person | null;
  /** Presente enquanto o pagador ainda pode mudar (rascunho). Vale para a venda inteira. */
  onPayer?: (person: Person) => void;
  value: ContractChoice | null;
  onChange: (choice: ContractChoice) => void;
  openRecord?: OpenRecord;
  disabled?: boolean;
  heading?: string;
  /** No carrinho, a falta de uma escolha não impede salvar: a tela avisa. */
  savable?: boolean;
}) {
  const { can } = useCommerce();
  const allowed = can("patients.read");
  const id = useId();
  const state = useSuggestions(beneficiary.personId);
  const { reload } = state;
  // A ficha pode ter mudado em outra aba, aberta daqui: o vínculo novo aparece na volta, sem recarregar a venda.
  const left = useRef(false);
  useEffect(() => {
    const back = () => {
      if (!left.current) return;
      left.current = false;
      reload();
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [reload]);
  const [editing, setEditing] = useState<boolean>();
  // Os dois botões da sugestão somem ao serem usados: o foco fica no título do quadro, e não no começo da página.
  const title = useRef<HTMLHeadingElement>(null);
  const keepFocus = () => title.current?.focus({ preventScroll: true });
  const suggestions = state.data;
  // A escolha é da pessoa que recebe as doses: trocar o beneficiário recomeça.
  const choice = value?.beneficiaryId === beneficiary.personId ? value : null;
  const oneClick = suggestions ? oneClickChoice(beneficiary.personId, suggestions) : null;
  const missing = suggestions ? choiceMissing(choice, suggestions) : null;
  const open = editing ?? (!!suggestions && !choice && !oneClick);
  const change = (next: ContractChoice) => {
    setEditing(true);
    onChange(next);
  };
  return (
    <section aria-labelledby={id} className="min-w-0 space-y-3 rounded-lg border p-3 text-sm">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h4 ref={title} id={id} tabIndex={-1} className="flex items-center gap-2 font-semibold">
          <PenLine aria-hidden className="size-4 shrink-0 text-primary" />
          {heading}
        </h4>
        {suggestions && choice && !disabled && (
          <Button type="button" size="sm" variant="ghost" aria-expanded={open} onClick={() => setEditing(!open)}>
            {open ? "Concluir escolha" : "Alterar quem contrata"}
          </Button>
        )}
      </div>
      {!allowed && <p>Solicite permissão para consultar pacientes e escolher quem contrata.</p>}
      {allowed && (state.error || !suggestions) && <LoadState state={state} />}
      {suggestions && !choice && !open && oneClick && (
        <div className="space-y-2">
          <p className="break-words">
            {suggestions.self
              ? `Pelo cadastro, ${oneClick.contractor!.name} pode contratar para si.`
              : `Pelo cadastro, ${suggestionLabel(suggestions.legalRepresentatives[0]!)} representa ${beneficiary.name}.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-auto min-h-9 whitespace-normal text-left"
              disabled={disabled}
              onClick={() => {
                keepFocus();
                setEditing(false);
                onChange(oneClick);
              }}
            >
              {suggestions.self ? "O próprio paciente contrata" : `${oneClick.contractor!.name} contrata e representa`}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                keepFocus();
                setEditing(true);
              }}
            >
              Escolher outra pessoa
            </Button>
          </div>
        </div>
      )}
      {choice && !open && <ChoiceSummary choice={choice} payer={payer} />}
      {suggestions && open && (
        <ChoiceEditor
          name={id}
          beneficiary={beneficiary}
          suggestions={suggestions}
          choice={choice ?? emptyChoice(beneficiary.personId)}
          payer={payer}
          onPayer={onPayer}
          onChange={change}
          disabled={disabled}
          openRecord={
            openRecord &&
            ((personId, focus) => {
              left.current = true;
              openRecord(personId, focus);
            })
          }
        />
      )}
      {missing && (choice || open) && (
        <p className="text-warning">
          {missing}.{savable && " O orçamento pode ser salvo assim mesmo."}
        </p>
      )}
    </section>
  );
}

/** As escolhas em linhas curtas. A mesma pessoa em dois papéis aparece uma vez. */
export function ChoiceSummary({ choice, payer }: { choice: ContractChoice; payer: Person | null }) {
  const { contractor, legalRepresentative, debtAssumedBy } = choice;
  const both = contractor && contractor.personId === legalRepresentative?.personId;
  const rows: [string, string][] = [
    [both ? "Contrata e representa" : "Contrata", contractor?.name ?? "Ainda não escolhido"],
    ...(!both && legalRepresentative ? ([["Representa", legalRepresentative.name]] as [string, string][]) : []),
    ["Paga", payer?.name ?? "Ainda não escolhido"],
    ["Assume a dívida", debtAssumedBy?.name ?? contractor?.name ?? "Ainda não escolhido"],
  ];
  return (
    <dl className="grid min-w-0 gap-x-4 gap-y-1 sm:grid-cols-2">
      {rows.map(([label, name]) => (
        <div key={label} className="min-w-0">
          <dt className="inline text-muted-foreground">{label}: </dt>
          <dd className="inline break-words font-medium">{name}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Na conferência final: as escolhas gravadas e o que ainda falta, sem impedir a venda. */
export function SavedParties({
  beneficiary,
  choice,
  payer,
}: {
  beneficiary: Person;
  choice: ContractChoice | null;
  payer: Person | null;
}) {
  const { data } = useSuggestions(beneficiary.personId);
  const missing = data ? choiceMissing(choice, data) : choice?.contractor ? null : "Falta escolher quem contrata";
  return (
    <>
      {choice && <ChoiceSummary choice={choice} payer={payer} />}
      {missing && <p className="text-warning">{missing}. A venda pode ser confirmada, e o termo fica pendente.</p>}
    </>
  );
}
/** O que o cadastro do beneficiário sugere. Nulo sem permissão de consultar pacientes. */
function useSuggestions(personId: string) {
  const { can, patients } = useCommerce();
  const allowed = can("patients.read");
  return useLoad(
    useCallback(
      async () => (allowed ? C.packagePartySuggestions(await patients.get(personId)) : null),
      [allowed, patients, personId],
    ),
  );
}

const OTHER = "outra";
function ChoiceEditor({
  name,
  beneficiary,
  suggestions,
  choice,
  payer,
  onPayer,
  onChange,
  disabled,
  openRecord,
}: {
  name: string;
  beneficiary: Person;
  suggestions: C.PartySuggestions;
  choice: ContractChoice;
  payer: Person | null;
  onPayer?: (person: Person) => void;
  onChange: (choice: ContractChoice) => void;
  disabled: boolean;
  openRecord?: OpenRecord;
}) {
  const { can } = useCommerce();
  const { contractor, legalRepresentative, debtAssumedBy } = choice;
  const { self, legalRepresentatives: legal, financialGuardians: financial, representationRequired } = suggestions;
  const known = [...(self ? [self] : []), ...legal];
  const editor = openRecord && can("patients.write") ? openRecord : undefined;
  const [otherContractor, setOtherContractor] = useState(false);
  const [otherDebtor, setOtherDebtor] = useState(false);
  const listed = contractor && known.some((k) => k.personId === contractor.personId);
  // Quem pode assumir a dívida no lugar do contratante: quem paga e os vínculos financeiros. Só um nome oferecido.
  const debtors = new Map<string, string>();
  if (payer && payer.personId !== contractor?.personId) debtors.set(payer.personId, payer.name);
  for (const f of financial)
    if (f.personId !== contractor?.personId) debtors.set(f.personId, debtors.get(f.personId) ?? suggestionLabel(f));
  if (debtAssumedBy && !debtors.has(debtAssumedBy.personId)) debtors.set(debtAssumedBy.personId, debtAssumedBy.name);
  const nameOf = (personId: string) =>
    payer?.personId === personId
      ? payer.name
      : (financial.find((f) => f.personId === personId)?.name ?? debtAssumedBy!.name);
  const payers = new Map<string, string>();
  if (contractor) payers.set(contractor.personId, contractor.name);
  for (const f of financial) payers.set(f.personId, f.name);
  if (payer) payers.delete(payer.personId);
  return (
    <div className="min-w-0 space-y-4">
      {suggestions.birthDateMissing && (
        <div className="space-y-2 rounded-lg bg-warning-soft p-3 text-warning">
          <p>Complete a data de nascimento de {beneficiary.name} para saber quem pode contratar.</p>
          {editor && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => editor(beneficiary.personId, "nascimento")}
            >
              Completar o nascimento
            </Button>
          )}
        </div>
      )}
      <Choices legend="Quem contrata?" disabled={disabled}>
        {known.map((k) => (
          <Option
            key={k.personId}
            name={name + "-contrata"}
            checked={!otherContractor && contractor?.personId === k.personId}
            onSelect={() => {
              setOtherContractor(false);
              onChange(withContractor(choice, suggested(k), suggestions));
            }}
            label={k === self ? "O próprio paciente" : "Usar responsável legal"}
            hint={suggestionLabel(k)}
          />
        ))}
        {contractor && !listed && (
          <Option
            name={name + "-contrata"}
            checked={!otherContractor}
            onSelect={() => setOtherContractor(false)}
            label="Outra pessoa"
            hint={contractor.name}
          />
        )}
        <Option
          name={name + "-contrata"}
          value={OTHER}
          checked={otherContractor}
          onSelect={() => setOtherContractor(true)}
          label={contractor && !listed ? "Trocar por outra pessoa" : "Escolher outra pessoa"}
        />
        {otherContractor && (
          <div className="pl-7">
            <PersonPicker
              label="Contratante"
              person={null}
              change={(p) => {
                if (!p) return;
                setOtherContractor(false);
                onChange(withContractor(choice, p, suggestions));
              }}
            />
            <NewPerson open={editor} />
          </div>
        )}
      </Choices>
      {representationRequired && legal.length > 0 && (
        <Choices legend={`Quem representa ${beneficiary.name}?`} disabled={disabled}>
          {legal.map((l) => (
            <Option
              key={l.personId}
              name={name + "-representa"}
              checked={legalRepresentative?.personId === l.personId}
              onSelect={() => onChange({ ...choice, legalRepresentative: suggested(l) })}
              label={suggestionLabel(l)}
            />
          ))}
        </Choices>
      )}
      {representationRequired && legal.length === 0 && (
        <div className="space-y-2 rounded-lg bg-warning-soft p-3 text-warning">
          <p>{beneficiary.name} ainda não tem responsável legal com vínculo ativo.</p>
          {editor && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => editor(beneficiary.personId, "responsavel")}
            >
              Vincular responsável legal
            </Button>
          )}
        </div>
      )}
      <Choices legend="Quem fará o pagamento?" disabled={disabled}>
        <p className="break-words">
          <strong className="font-medium">{payer?.name ?? "Ainda não escolhido"}</strong>
          <span className="text-muted-foreground"> · vale para a venda inteira</span>
        </p>
        {onPayer && payers.size > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {[...payers].map(([personId, label]) => (
              <Button
                key={personId}
                type="button"
                size="sm"
                variant="outline"
                className="h-auto min-h-9 whitespace-normal text-left"
                onClick={() => onPayer({ personId, name: label })}
              >
                {label} paga
              </Button>
            ))}
          </div>
        )}
      </Choices>
      {contractor && (
        <Choices legend="Quem assumirá a dívida?" disabled={disabled}>
          <Option
            name={name + "-divida"}
            checked={!otherDebtor && !debtAssumedBy}
            onSelect={() => {
              setOtherDebtor(false);
              onChange({ ...choice, debtAssumedBy: null });
            }}
            label={`Quem contrata: ${contractor.name}`}
            hint={
              payer && payer.personId !== contractor.personId
                ? `${payer.name} apenas fará o pagamento.`
                : "Responde pelo pagamento nas datas do resumo."
            }
          />
          {[...debtors].map(([personId, label]) => (
            <Option
              key={personId}
              name={name + "-divida"}
              checked={!otherDebtor && debtAssumedBy?.personId === personId}
              onSelect={() => {
                setOtherDebtor(false);
                onChange({ ...choice, debtAssumedBy: { personId, name: nameOf(personId) } });
              }}
              label={label}
              hint="Assumirá a dívida e assinará o termo."
            />
          ))}
          <Option
            name={name + "-divida"}
            value={OTHER}
            checked={otherDebtor}
            onSelect={() => setOtherDebtor(true)}
            label="Outra pessoa"
          />
          {otherDebtor && (
            <div className="pl-7">
              <PersonPicker
                label="Quem assume a dívida"
                person={null}
                change={(p) => {
                  if (!p) return;
                  setOtherDebtor(false);
                  onChange({ ...choice, debtAssumedBy: p.personId === contractor.personId ? null : p });
                }}
              />
              <NewPerson open={editor} />
            </div>
          )}
        </Choices>
      )}
    </div>
  );
}
/** Quem ainda não tem cadastro. A busca vem antes, para não repetir ninguém. */
const NewPerson = ({ open }: { open?: OpenRecord }) =>
  open && (
    <Button type="button" size="sm" variant="link" className="h-auto min-h-9 px-0" onClick={() => open(null)}>
      Não achou? Cadastrar a pessoa
    </Button>
  );
function Choices({ legend, disabled, children }: { legend: string; disabled: boolean; children: ReactNode }) {
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-1">
      <legend className="mb-1 font-medium">{legend}</legend>
      {children}
    </fieldset>
  );
}
function Option({
  name,
  value = "on",
  checked,
  onSelect,
  label,
  hint,
}: {
  name: string;
  value?: string;
  checked: boolean;
  onSelect: () => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="flex min-h-9 min-w-0 cursor-pointer items-start gap-2 rounded-lg py-1.5 has-disabled:cursor-default">
      <input
        type="radio"
        name={name}
        value={value}
        className="mt-0.5 size-5 shrink-0 accent-primary"
        checked={checked}
        onChange={onSelect}
      />
      <span className="min-w-0 break-words">
        {label}
        {hint && <span className="block text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}
