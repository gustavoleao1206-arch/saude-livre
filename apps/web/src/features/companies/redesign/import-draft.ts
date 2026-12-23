// Referência: ADR-0067.
//
// A revisão em andamento, fora do React: o que o servidor sabe, o que a pessoa acabou de mudar e a fila de gravação. Uma
// gravação por vez, sempre com a última versão. O que falha continua na tela, e um campo recusado não segura os outros.
import type * as C from "@sl/contracts";
import { ProblemError, problemFieldErrors } from "@/lib/api/problem";
import type { CompaniesData } from "../data";

type Api = Pick<CompaniesData, "contractImport" | "updateImport" | "rereadImport" | "removeImportDocument">;
type Fields = Partial<Record<C.ImportFieldKey, string | null>>;
type Rows = Record<string, C.ImportPriceRowInput>;
/** O que muda o documento inteiro: o tipo, o contrato do aditivo, a parte escolhida, voltar ao que foi lido. */
export type ImportPatch = Omit<C.ContractImportUpdateRequest, "version" | "fields" | "prices">;

export interface DraftView {
  data: C.ContractImport;
  /** Correções que ainda não voltaram do servidor. */
  fields: Fields;
  prices: Rows;
  /** Campo recusado, com o motivo; o texto digitado continua no campo. */
  refused: Partial<Record<C.ImportFieldKey, string>>;
  /** Linha de preço recusada, com o motivo. */
  refusedPrices: Readonly<Record<string, string>>;
  state: "saved" | "pending" | "saving" | "failed";
  error?: unknown;
  /** Outra pessoa mudou a mesma importação no meio do caminho. */
  changedElsewhere: boolean;
}

/** Um não definitivo do servidor, e não uma queda, uma sessão vencida ou um limite de tentativas. */
const refusedForGood = (error: unknown) => error instanceof ProblemError && [400, 404, 409, 422].includes(error.status);

const LATER = 1200;
export const READING_POLL = 1500;

export class ImportDraft {
  private view: DraftView;
  private readonly listeners = new Set<() => void>();
  private patches: ImportPatch[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<boolean>;
  private readonly api: Api;

  constructor(api: Api, data: C.ContractImport) {
    this.api = api;
    this.view = {
      data,
      fields: {},
      prices: {},
      refused: {},
      refusedPrices: {},
      state: "saved",
      changedElsewhere: false,
    };
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly snapshot = () => this.view;
  private set(change: Partial<DraftView>) {
    this.view = { ...this.view, ...change };
    this.listeners.forEach((l) => l());
  }

  private get waiting() {
    const { fields, prices, refused, refusedPrices } = this.view;
    return (
      this.patches.length > 0 ||
      Object.keys(prices).some((id) => refusedPrices[id] === undefined) ||
      Object.keys(fields).some((k) => refused[k as C.ImportFieldKey] === undefined)
    );
  }
  /** Há algo digitado que o servidor ainda não guardou. */
  get dirty() {
    return this.waiting || this.anyRefused;
  }
  private get anyRefused() {
    return Object.keys(this.view.refused).length > 0 || Object.keys(this.view.refusedPrices).length > 0;
  }

  private schedule(wait: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), wait);
  }
  private pending(change: Partial<DraftView>, wait: number) {
    this.set({ ...change, state: this.running ? "saving" : "pending", error: undefined });
    this.schedule(wait);
  }

  /** `now` para escolhas e botões; texto espera a pessoa parar de digitar. */
  readonly change = (key: C.ImportFieldKey, value: string | null, now = false) => {
    const refused = { ...this.view.refused };
    delete refused[key];
    this.pending({ fields: { ...this.view.fields, [key]: value }, refused }, now ? 0 : LATER);
  };
  readonly changePrice = (row: C.ImportPriceRowInput, now = false) => {
    const refusedPrices = { ...this.view.refusedPrices };
    delete refusedPrices[row.id];
    this.pending({ prices: { ...this.view.prices, [row.id]: row }, refusedPrices }, now ? 0 : LATER);
  };
  readonly apply = (patch: ImportPatch) => {
    this.patches.push(patch);
    // Voltar ao que foi lido desfaz também o que está digitado e ainda não foi gravado.
    const gone = new Set<string>(patch.reset ?? []);
    const goneRows = new Set(patch.resetPrices ?? []);
    const keep = <T extends object>(o: T, out: Set<string>) =>
      Object.fromEntries(Object.entries(o).filter(([k]) => !out.has(k))) as T;
    this.pending(
      {
        fields: keep(this.view.fields, gone),
        refused: keep(this.view.refused, gone),
        prices: keep(this.view.prices, goneRows),
        refusedPrices: keep(this.view.refusedPrices, goneRows),
      },
      0,
    );
  };

  /** Grava tudo o que falta. Verdadeiro quando não sobrou nada por gravar. */
  readonly flush = async (): Promise<boolean> => {
    clearTimeout(this.timer);
    if (this.running) {
      await this.running;
      return this.flush();
    }
    if (!this.waiting) {
      if (this.view.state !== "saved") this.set({ state: this.dirty ? "failed" : "saved" });
      return !this.dirty;
    }
    this.running = this.save();
    this.set({ state: "saving", error: undefined });
    const ok = await this.running;
    this.running = undefined;
    if (!ok) {
      this.set({ state: "failed" });
      return false;
    }
    if (this.waiting) return this.flush();
    this.set({ state: this.dirty ? "failed" : "saved" });
    return !this.dirty;
  };

  private async save(retried = false): Promise<boolean> {
    const { data, refused, refusedPrices } = this.view;
    const fields = Object.fromEntries(
      Object.entries(this.view.fields).filter(([k]) => refused[k as C.ImportFieldKey] === undefined),
    ) as Fields;
    const prices = Object.fromEntries(
      Object.entries(this.view.prices).filter(([id]) => refusedPrices[id] === undefined),
    ) as Rows;
    const rows = Object.values(prices);
    const patch = this.patches[0];
    try {
      const saved = await this.api.updateImport(data.id, {
        version: data.version,
        ...patch,
        ...(Object.keys(fields).length && { fields }),
        ...(rows.length && { prices: rows }),
      });
      if (patch) this.patches.shift();
      // O que mudou durante o envio continua na fila.
      const rest = <T extends object>(now: T, sent: T) =>
        Object.fromEntries(Object.entries(now).filter(([k, v]) => sent[k as keyof T] !== v)) as T;
      this.set({ data: saved, fields: rest(this.view.fields, fields), prices: rest(this.view.prices, prices) });
      return true;
    } catch (error) {
      if (error instanceof ProblemError && error.code === "resource.version_conflict" && !retried) {
        try {
          const fresh = await this.api.contractImport(data.id);
          // A leitura também muda a versão: aviso, só quando foi uma pessoa.
          this.set({ data: fresh, changedElsewhere: data.status !== "reading" });
        } catch (failure) {
          this.set({ error: failure });
          return false;
        }
        return this.save(true);
      }
      const bad = problemFieldErrors(error).flatMap(({ path, message }) => {
        const key = path.replace(/^fields\./, "") as C.ImportFieldKey;
        return path.startsWith("fields.") && key in fields ? [[key, message] as const] : [];
      });
      const badRows = problemFieldErrors(error).flatMap(({ path, message }) => {
        const row = rows[Number(/^prices\.(\d+)(?:\.|$)/.exec(path)?.[1] ?? NaN)];
        return row ? [[row.id, message] as const] : [];
      });
      if (bad.length || badRows.length) {
        this.set({
          refused: { ...this.view.refused, ...Object.fromEntries(bad) },
          refusedPrices: { ...this.view.refusedPrices, ...Object.fromEntries(badRows) },
        });
        return this.waiting ? this.save(retried) : true;
      }
      if (error instanceof ProblemError && error.code === "contract_import.closed") return this.finished(error);
      // A escolha que o servidor recusou sai da fila: tentar de novo daria no mesmo e seguraria as próximas.
      if (patch && refusedForGood(error)) this.patches.shift();
      this.set({ error });
      return false;
    }
  }

  /** Outra pessoa confirmou ou descartou: não há mais o que gravar, e a tela mostra o que aconteceu. */
  private async finished(error: unknown): Promise<boolean> {
    try {
      const fresh = await this.api.contractImport(this.view.data.id);
      this.patches = [];
      this.set({ data: fresh, fields: {}, prices: {}, refused: {}, refusedPrices: {} });
      return true;
    } catch {
      this.set({ error });
      return false;
    }
  }

  /** O andamento da leitura, sem atropelar uma gravação. */
  readonly refresh = async () => {
    if (this.running) return;
    const fresh = await this.api.contractImport(this.view.data.id);
    if (!this.running && fresh.version >= this.view.data.version) this.set({ data: fresh });
  };
  /**
   * Anexar, tirar ou ler de novo um documento: grava antes o que está digitado e segura a gravação até acabar. Sem isso,
   * a versão mudaria no meio e a tela culparia outra pessoa.
   */
  private async alone<T>(operation: () => Promise<T>): Promise<T> {
    await this.flush();
    const work = operation();
    this.running = work.then(
      () => true,
      () => false,
    );
    try {
      return await work;
    } finally {
      this.running = undefined;
      if (this.waiting) this.schedule(0);
    }
  }
  readonly run = (operation: (api: Api, current: C.ContractImport) => Promise<C.ContractImport>) =>
    this.alone(async () => this.set({ data: await operation(this.api, this.view.data) }));
  readonly attach = <T>(send: () => Promise<T>) =>
    this.alone(async () => {
      const result = await send();
      this.set({ data: await this.api.contractImport(this.view.data.id) });
      return result;
    });
  readonly replace = (data: C.ContractImport) => this.set({ data });
  readonly acknowledge = () => this.set({ changedElsewhere: false });
  /** A tela saiu: o que faltava gravar vai agora. Falso quando não deu. */
  readonly close = async () => !this.waiting || (await this.flush());
}

/** A linha como a tela a manda de volta. */
export const rowInput = (row: C.ImportPriceRow): C.ImportPriceRowInput => ({
  id: row.id,
  itemKind: row.itemKind,
  itemId: row.itemId,
  description: row.description,
  unitId: row.unitId,
  quantity: row.quantity,
  price: row.price,
  listPrice: row.listPrice,
  discountPercent: row.discountPercent,
  paymentMethod: row.paymentMethod,
  removed: row.removed,
});
