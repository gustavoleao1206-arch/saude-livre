import * as C from "@sl/contracts";

/** "0007": o número do bem, como vai na etiqueta. */
export const assetNumber = (n: number) => String(n).padStart(4, "0");
export const assetLabel = (a: { number: number; name: string }) => `${assetNumber(a.number)} · ${a.name}`;
export const KIND_OPTIONS = Object.fromEntries(C.FIXED_ASSET_KINDS.map((k) => [k.key, k.label]));
/** "10 anos (120 meses)" */
export const lifeText = (months: number) => `${C.lifeLabel(months)} (${months} ${months === 1 ? "mês" : "meses"})`;
