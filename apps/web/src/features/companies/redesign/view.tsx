"use client";
import * as C from "@sl/contracts";
import { Chip, shortDate, type Tone } from "@/features/finance/workspace/ui";

type ContractLike = Pick<C.CompanyContractListItem, "status" | "validity" | "startsOn" | "endsOn">;

const tones: Record<C.CompanyContractStatus, Tone> = {
  draft: "warning",
  active: "success",
  ended: "neutral",
  cancelled: "neutral",
};
/** A situação administrativa. "Ativo" que ainda não começou, ou que já terminou, muda de cor. */
export function StatusChip({ contract: c }: { contract: ContractLike }) {
  const tone = c.validity === "expired" ? "danger" : c.validity === "starts_later" ? "info" : tones[c.status];
  return <Chip tone={tone}>{C.COMPANY_CONTRACT_STATUS_LABELS[c.status]}</Chip>;
}
/** A validade de hoje, à parte da situação: "Começa em 01/01/2027". */
export function ValidityText({ contract: c }: { contract: ContractLike }) {
  const text = C.contractValidityLabel(c);
  return text ? <span className="block text-xs text-muted-foreground">{text}</span> : null;
}
export const period = (c: { startsOn: string; endsOn: string | null }) =>
  `${shortDate(c.startsOn)} a ${c.endsOn ? shortDate(c.endsOn) : "sem data de fim"}`;
export const companyName = (c: { corporateName: string; tradeName: string | null }) => c.tradeName ?? c.corporateName;
/** Um clique em qualquer ponto da linha abre a ficha; os botões e links dela seguem com a própria ação. */
export const rowClick = (open: () => void) => (event: React.MouseEvent<HTMLElement>) => {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey) return;
  if ((event.target as HTMLElement).closest("a,button,input,select,label,[role=menu],[role=dialog]")) return;
  if (window.getSelection()?.toString()) return;
  open();
};
