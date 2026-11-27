import type { TestBrowser } from './auth-app.js';
import { chave } from './patients.js';

/** (M09, C-18) Pacote e termo do pacote de uma rede, criados pela API pelo administrador. */
export interface PacotesSemeados {
  /** Vacina própria do pacote, com linha do cartão (a vacina dos suprimentos não tem). */
  readonly vacinaId: string;
  readonly pacoteId: string;
  readonly pacoteNome: string;
  readonly versaoId: string;
  /** Termo do pacote publicado (versão 1). */
  readonly termoId: string;
}

async function ok<T>(promise: Promise<{ status: number; body: unknown }>, status: number, what: string): Promise<T> {
  const res = await promise;
  if (res.status !== status) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as T;
}

export async function semearPacotes(nav: TestBrowser, rotulo: string): Promise<PacotesSemeados> {
  const vacina = await ok<{ id: string }>(
    nav.post(
      '/vaccines',
      { name: `Gripe do pacote ${rotulo}`, route: 'intramuscular', cardGroup: 'influenza' },
      chave(),
    ),
    201,
    'vacina do pacote',
  );
  const pacoteNome = `Pacote gripe ${rotulo}`;
  const pacote = await ok<{ id: string; current: { id: string } }>(
    nav.post(
      '/vaccine-packages',
      { name: pacoteNome, items: [{ vaccineId: vacina.id, doses: 2, intervalDays: 30 }] },
      chave(),
    ),
    201,
    'pacote',
  );
  const termo = await ok<{ id: string }>(
    nav.post('/package-terms', { body: `Termo de adesão ao pacote de vacinação da rede ${rotulo} (teste).` }),
    201,
    'termo do pacote',
  );
  await ok(nav.post(`/package-terms/${termo.id}/publish`), 200, 'publicação do termo do pacote');
  return { vacinaId: vacina.id, pacoteId: pacote.id, pacoteNome, versaoId: pacote.current.id, termoId: termo.id };
}
