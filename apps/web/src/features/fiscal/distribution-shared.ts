import * as C from "@sl/contracts";
import { dateTime, formatMoney } from "./shared";

/** As notas são do CNPJ, e não de uma unidade: as datas saem no horário da rede. */
export const DISTRIBUTION_TIME_ZONE = "America/Maceio";
export const distributionStamp = (value: string) => dateTime(value, DISTRIBUTION_TIME_ZONE);

/** Buscando agora, ou prestes a começar: a situação muda sozinha no servidor. */
export const isSearching = (sync: C.FiscalDistributionSync) => sync.status === "waiting" || sync.status === "running";

/** O documento da outra parte: o CNPJ formatado, ou o CPF mascarado como veio da API. */
export const counterpartyDocument = ({ kind, document }: C.FiscalDistributionNote["counterparty"]) =>
  document && kind === "company" ? C.formatCnpj(document) : document;

export const issLabel = (note: C.FiscalDistributionNote) =>
  note.issAmount === null ? "—" : `${formatMoney(note.issAmount)}${note.issWithheld ? " (retido)" : ""}`;

/** O mês da tela (`AAAA-MM`, ou vazio enquanto a pessoa escolhe) e a opção de ver tudo. */
export interface DistributionPeriod {
  month: string;
  all: boolean;
}
