import { z } from "zod";
import { idempotencyKey } from "@/lib/api/idempotency";
import { planPayload, planSchema, type Plan } from "./plan-model";

// Somente o modelo comercial, sem pacientes, sessão, preços consultados ou referências de custo.
// A transação de leitura e gravação do IndexedDB serializa a revisão inclusive entre abas.
const saved = z.object({
  revision: z.uuid(),
  request: z.uuid(),
  plan: planSchema,
  at: z.string(),
  result: z.uuid().nullable(),
});
export type PlanRecord = z.infer<typeof saved>;
export class ConcurrentPlan extends Error {}
export function planStore(
  key: string,
  change?: { plan: Plan; revision: string | null; result?: string },
): Promise<PlanRecord | null> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("sl.package-plans", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("plans");
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error("Armazenamento indisponível"));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("plans", change ? "readwrite" : "readonly");
      const store = tx.objectStore("plans");
      const get = store.get(key);
      let result: PlanRecord | null = null;
      tx.oncomplete = () => {
        db.close();
        resolve(result);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error ?? new Error("Edição interrompida"));
      };
      get.onsuccess = () => {
        try {
          const current = get.result ? saved.parse(get.result) : null;
          if (!change) {
            result = current;
            return;
          }
          if ((current?.revision ?? null) !== change.revision) throw new ConcurrentPlan();
          const same =
            current && JSON.stringify(planPayload(current.plan)) === JSON.stringify(planPayload(change.plan));
          if (current?.result && change.result) throw new ConcurrentPlan();
          result = saved.parse({
            revision: idempotencyKey(),
            request: same && !current.result ? current.request : idempotencyKey(),
            at: new Date().toISOString(),
            plan: change.plan,
            result: change.result ?? null,
          });
          store.put(result, key);
        } catch (e) {
          reject(e);
          tx.abort();
        }
      };
    };
  });
}
