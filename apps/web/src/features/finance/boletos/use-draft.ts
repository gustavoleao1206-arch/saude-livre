"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import { boletoFileProblem, scanBoletoPages, type BoletosData } from "../boletos-data";

/** O que a pessoa muda na conferência. O resto da prévia quem calcula é a API. */
export interface DraftValues {
  readonly targetId: string | null;
  readonly rows: readonly C.BoletoDraftRowValues[];
  readonly targets: readonly C.BoletoDraftTargetValues[];
}
type Change = (values: DraftValues) => DraftValues;

const valuesOf = (draft: C.BoletoDraft): DraftValues => ({
  targetId: draft.target?.id ?? null,
  rows: draft.rows.map((r) => C.BoletoDraftRowInputSchema.parse(r)),
  targets: draft.targets.map((t) => C.BoletoDraftTargetSchema.parse(t)),
});
export const newRow = (values: Partial<C.BoletoDraftRowInput>): C.BoletoDraftRowValues =>
  C.BoletoDraftRowInputSchema.parse({ id: crypto.randomUUID(), source: "manual", ...values });

const SAVE_DELAY = 500;
const NOTHING_FOUND = (name: string) =>
  `${name}: não achamos boleto neste arquivo. Se há um, digite a linha digitável ou preencha o boleto à mão, com o documento ao lado.`;
/** Antes de a conferência existir no servidor, a tela já mostra o que a pessoa pôs. */
const EMPTY: DraftValues = { targetId: null, rows: [], targets: [] };

/**
 * A conferência guardada no servidor. Cada mudança vai sozinha, uma de cada vez e na ordem; o que a pessoa digita enquanto
 * a anterior está indo não se perde. Fechar a janela também guarda.
 */
export function useBoletoDraft(
  data: BoletosData,
  start: { readonly unitId: string; readonly targetId: string | null; readonly draftId: string | null },
  today: string,
) {
  const [draft, setDraft] = useState<C.BoletoDraft>();
  const [changes, setChanges] = useState<readonly Change[]>([]);
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(!!start.draftId);
  const [progress, setProgress] = useState<string>();
  const [notices, setNotices] = useState<readonly string[]>([]);
  const latest = useRef<C.BoletoDraft>(undefined);
  const pending = useRef<Change[]>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const scanning = useRef<AbortController>(undefined);
  const files = useRef(new Map<string, Blob>());
  const { unitId, targetId, draftId } = start;

  const adopt = useCallback((next: C.BoletoDraft) => {
    latest.current = next;
    setDraft(next);
    return next;
  }, []);
  const enqueue = useCallback(<T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.current.then(work, work);
    queue.current = next.catch(() => {});
    return next;
  }, []);
  /** A conferência de agora: a que já veio, a guardada que a pessoa quis continuar, ou uma nova. */
  const ensure = useCallback(
    async () => latest.current ?? adopt(await (draftId ? data.draft(draftId) : data.create({ unitId, targetId }))),
    [adopt, data, unitId, targetId, draftId],
  );

  /** Envia o que está pendente. Outra tela mudou a conferência: refaz as mudanças sobre a versão mais nova, uma vez. */
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    while (pending.current.length > 0) {
      const sent = pending.current.length;
      const send = async (base: C.BoletoDraft) => {
        const values = pending.current.slice(0, sent).reduce((v, change) => change(v), valuesOf(base));
        return data.update(base.id, {
          version: base.version,
          targetId: values.targetId,
          rows: [...values.rows],
          targets: [...values.targets],
        });
      };
      setSaving(true);
      try {
        const base = await ensure();
        const next = await send(base).catch(async (e: unknown) => {
          if (!(e instanceof ProblemError) || e.code !== "resource.version_conflict") throw e;
          return send(adopt(await data.draft(base.id)));
        });
        pending.current = pending.current.slice(sent);
        setChanges(pending.current);
        adopt(next);
        setError(undefined);
      } finally {
        setSaving(false);
      }
    }
    return latest.current;
  }, [adopt, data, ensure]);
  const save = useCallback(
    () =>
      enqueue(flush).catch((e: unknown) => {
        setError(e);
        throw e;
      }),
    [enqueue, flush],
  );
  const change = useCallback(
    (apply: Change, now = false) => {
      pending.current = [...pending.current, apply];
      setChanges(pending.current);
      clearTimeout(timer.current);
      if (now)
        return save().then(
          () => {},
          () => {},
        );
      timer.current = setTimeout(() => void save().catch(() => {}), SAVE_DELAY);
      return Promise.resolve();
    },
    [save],
  );

  useEffect(() => {
    if (!draftId || latest.current) return;
    let live = true;
    data.draft(draftId).then(
      (found) => {
        if (!live) return;
        adopt(found);
        setLoading(false);
      },
      (e: unknown) => {
        if (!live) return;
        setError(e);
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [adopt, data, draftId]);
  useEffect(
    () => () => {
      scanning.current?.abort();
      // A janela fechou com algo por guardar: vai agora, sem esperar o tempo da digitação.
      if (pending.current.length > 0) void save().catch(() => {});
    },
    [save],
  );

  const values = useMemo(
    () =>
      draft || changes.length > 0 ? changes.reduce((v, apply) => apply(v), draft ? valuesOf(draft) : EMPTY) : null,
    [draft, changes],
  );

  /** Procura o código de barras nas páginas que são imagem e põe na conferência o que achou. Devolve se achou algum. */
  const scan = useCallback(
    async (file: Blob, name: string, stored: C.BoletoDraftFile, signal: AbortSignal) => {
      const codes = await scanBoletoPages(file, stored.pages, today, {
        signal,
        onPage: (page, total) =>
          setProgress(
            `Procurando o código de barras em ${name}${total > 1 ? `, página ${String(page)} de ${String(total)}` : ""}`,
          ),
      });
      if (signal.aborted) return true;
      const known = new Set(latest.current?.rows.flatMap((r) => r.digitableLine ?? []));
      const fresh = codes.filter((c) => !known.has(c.code));
      if (fresh.length > 0)
        await change((v) => {
          const rows = [...v.rows];
          for (const { code, page } of fresh) {
            // A página já tinha uma linha sem código legível: o código de barras completa a mesma linha.
            const at = rows.findIndex(
              (r) =>
                r.fileId === stored.id && page !== null && r.page === page && !C.parsePaymentCode(r.code, today).ok,
            );
            if (at >= 0) rows[at] = { ...rows[at]!, code, source: "barcode" };
            else rows.push(newRow({ fileId: stored.id, page, code, source: "barcode" }));
          }
          return { ...v, rows };
        }, true);
      return codes.length > 0;
    },
    [change, today],
  );

  const addFiles = useCallback(
    async (chosen: readonly File[]) => {
      setError(undefined);
      setNotices([]);
      const told: string[] = [];
      const current = new AbortController();
      scanning.current = current;
      for (const [i, file] of chosen.entries()) {
        const of = chosen.length > 1 ? ` (${String(i + 1)} de ${String(chosen.length)})` : "";
        const problem = boletoFileProblem(file);
        if (problem) {
          told.push(problem);
          continue;
        }
        setProgress(`Lendo ${file.name}${of}`);
        let added: C.BoletoDraftFile | undefined;
        // Um arquivo com problema não leva os outros: cada um conta o que aconteceu com ele.
        try {
          added = await enqueue(async () => {
            await flush();
            const base = await ensure();
            const before = new Set(base.files.map((f) => f.id));
            return adopt(await data.addFile(base.id, file)).files.find((f) => !before.has(f.id));
          });
          if (!added) {
            told.push(`${file.name}: este arquivo já estava na conferência.`);
            continue;
          }
          files.current.set(added.id, file);
          const id = added.id;
          const some = () => !!latest.current?.rows.some((r) => r.fileId === id);
          if (some() && added.pagesRead >= added.pages) continue;
          const found = await scan(file, file.name, added, current.signal);
          if (current.signal.aborted) break;
          if (!found && !some()) told.push(NOTHING_FOUND(file.name));
        } catch (e) {
          if (current.signal.aborted) break;
          told.push(
            added
              ? `${file.name}: o arquivo está guardado, mas a leitura do código de barras parou. Digite a linha digitável ou preencha o boleto à mão.`
              : `${file.name}: este arquivo não entrou na conferência. Escolha o arquivo de novo.`,
          );
          setError(e);
        }
      }
      setProgress(undefined);
      setNotices(told);
    },
    [adopt, data, enqueue, ensure, flush, scan],
  );

  const patchRow = useCallback(
    (id: string, patch: Partial<C.BoletoDraftRowValues>, now = false) =>
      change((v) => ({ ...v, rows: v.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) }), now),
    [change],
  );
  const patchTarget = useCallback(
    (id: string, patch: (t: C.BoletoDraftTargetValues) => Partial<C.BoletoDraftTargetValues>, now = false) =>
      change((v) => {
        const old = v.targets.find((t) => t.targetId === id) ?? C.BoletoDraftTargetSchema.parse({ targetId: id });
        return { ...v, targets: [...v.targets.filter((t) => t.targetId !== id), { ...old, ...patch(old) }] };
      }, now),
    [change],
  );

  const fileOf = useCallback(
    async (fileId: string) => {
      const known = files.current.get(fileId);
      if (known) return known;
      const base = latest.current!;
      const found = await data.file(base.id, fileId);
      const type = base.files.find((f) => f.id === fileId)?.contentType ?? "";
      const blob = new Blob([found], { type });
      files.current.set(fileId, blob);
      return blob;
    },
    [data],
  );

  return {
    draft,
    values,
    /** Há mudança ainda não calculada pela API. */
    stale: changes.length > 0,
    saving,
    loading,
    progress,
    notices,
    error,
    setError,
    save,
    addFiles,
    patchRow,
    patchTarget,
    addRow: useCallback(
      (row: C.BoletoDraftRowValues) => change((v) => ({ ...v, rows: [...v.rows, row] }), true),
      [change],
    ),
    removeRow: useCallback(
      (id: string) => change((v) => ({ ...v, rows: v.rows.filter((r) => r.id !== id) }), true),
      [change],
    ),
    assign: useCallback(
      (rowIds: readonly string[], target: string) =>
        change(
          (v) => ({
            ...v,
            rows: v.rows.map((r) =>
              rowIds.includes(r.id)
                ? { ...r, targetId: target, rejectedIds: r.rejectedIds.filter((id) => id !== target) }
                : r,
            ),
          }),
          true,
        ),
      [change],
    ),
    /** "Não é esta nota": os boletos saem dela, e ela não volta sozinha. */
    reject: useCallback(
      (rowIds: readonly string[], target: string) =>
        change(
          (v) => ({
            ...v,
            rows: v.rows.map((r) =>
              rowIds.includes(r.id)
                ? {
                    ...r,
                    targetId: null,
                    rejectedIds: [...r.rejectedIds.filter((id) => id !== target), target].slice(-20),
                  }
                : r,
            ),
          }),
          true,
        ),
      [change],
    ),
    /** Lê de novo um arquivo guardado que ficou sem boleto (a janela fechou no meio da leitura). */
    rescan: async (stored: C.BoletoDraftFile) => {
      const current = new AbortController();
      scanning.current = current;
      setError(undefined);
      setNotices([]);
      setProgress(`Lendo ${stored.fileName}`);
      try {
        const found = await scan(await fileOf(stored.id), stored.fileName, stored, current.signal);
        if (!found) setNotices([NOTHING_FOUND(stored.fileName)]);
      } catch (e) {
        setError(e);
      } finally {
        setProgress(undefined);
      }
    },
    /** O arquivo da conferência que é este mesmo, escolhido nesta janela. */
    idOf: useCallback((blob: Blob) => [...files.current].find(([, known]) => known === blob)?.[0] ?? null, []),
    removeFile: useCallback(
      (fileId: string) =>
        enqueue(async () => {
          await flush();
          const base = latest.current!;
          adopt(await data.removeFile(base.id, fileId, base.version));
          files.current.delete(fileId);
        }).catch(setError),
      [adopt, data, enqueue, flush],
    ),
    fileOf,
    /** Depois de uma falha: abre a conferência, ou guarda o que ficou por guardar, ou traz a versão mais nova. */
    retry: useCallback(() => {
      setError(undefined);
      if (pending.current.length > 0)
        return save().then(
          () => {},
          () => {},
        );
      const id = latest.current?.id ?? draftId;
      if (!id) return Promise.resolve();
      return enqueue(async () => {
        adopt(await data.draft(id));
      }).catch(setError);
    }, [adopt, data, draftId, enqueue, save]),
    discard: useCallback(
      () =>
        enqueue(async () => {
          clearTimeout(timer.current);
          pending.current = [];
          setChanges([]);
          const base = latest.current;
          if (base) await data.discard(base.id, base.version);
        }),
      [data, enqueue],
    ),
    /**
     * Vincula as contas prontas. Se algo mudou no servidor, traz a prévia nova e pede para conferir de novo; se a resposta
     * se perdeu, o resultado que já existe volta igual.
     */
    confirm: useCallback(
      (targetIds: readonly string[]) =>
        enqueue(async () => {
          await flush();
          const base = latest.current!;
          try {
            return adopt(
              await data.confirm(base.id, { version: base.version, planKey: base.planKey, targetIds: [...targetIds] }),
            );
          } catch (e) {
            const fresh = await data.draft(base.id).then(adopt, () => null);
            const done = fresh?.outcomes.filter((o) => !base.outcomes.some((old) => old.operationId === o.operationId));
            if (fresh && targetIds.every((id) => done!.some((o) => o.target.id === id))) return fresh;
            throw e;
          }
        }),
      [adopt, data, enqueue, flush],
    ),
  };
}
export type BoletoDraftState = ReturnType<typeof useBoletoDraft>;
