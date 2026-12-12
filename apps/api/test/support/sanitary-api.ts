import { localDateTimeOf } from '@sl/contracts';
import type { TestBrowser } from './auth-app.js';
import { chave } from './patients.js';
import type { Suprimentos } from './supplies.js';

/**
 * (ADR-0045 etapa 4) Registros sanitários de uma rede, criados pela API (alvos do isolamento): uma quarentena com a
 * avaliação técnica, uma perda física com o descarte e o arquivo do manifesto, e uma ocorrência do equipamento.
 */
export interface Sanitario {
  readonly quarentenaId: string;
  readonly avaliacaoId: string;
  readonly perdaMovimentoId: string;
  readonly descarteId: string;
  readonly anexoId: string;
  readonly ocorrenciaId: string;
}

/** Os ids de `Sanitario` (para conferir que nenhum aparece na resposta da outra rede). */
export const idsSanitarios = (s: Sanitario): string[] => [
  s.quarentenaId,
  s.avaliacaoId,
  s.perdaMovimentoId,
  s.descarteId,
  s.anexoId,
  s.ocorrenciaId,
];

/** PDF mínimo (a API confere só a assinatura `%PDF-`). */
export const PDF_SINTETICO = Buffer.from('%PDF-1.4\n% arquivo sintético de teste\n%%EOF\n', 'latin1');

async function created<T>(promise: Promise<{ status: number; body: unknown }>, what: string): Promise<T> {
  const res = await promise;
  if (res.status !== 201) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as T;
}

export async function semearSanitario(
  nav: TestBrowser,
  unitId: string,
  suprimentos: Suprimentos,
  agora: Date,
): Promise<Sanitario> {
  const unidade = await nav.get(`/units/${unitId}`);
  const fuso = (unidade.body as { timezone?: string }).timezone ?? 'America/Maceio';
  const hoje = localDateTimeOf(agora, fuso).date;
  const quarentena = await created<{ id: string }>(
    nav.post(
      '/stock/blocks',
      {
        unitId,
        lotId: suprimentos.loteId,
        doses: 2,
        origin: 'quarantine',
        quarantineReason: 'damage',
        reason: 'Quarentena do isolamento',
      },
      chave(),
    ),
    'quarentena',
  );
  const avaliacao = await created<{ evaluation: { id: string } }>(
    nav.post(
      `/stock/blocks/${quarentena.id}/evaluations`,
      {
        decision: 'release',
        doses: 1,
        justification: 'Embalagem íntegra conferida pelo responsável técnico',
        evidence: 'Laudo sintético ISO-1',
      },
      chave(),
    ),
    'avaliação técnica',
  );
  const perda = await created<{ movementId: string }>(
    nav.post('/stock/losses', { unitId, lotId: suprimentos.loteId, doses: 1, reason: 'broken' }, chave()),
    'perda física',
  );
  const descarte = await created<{ id: string }>(
    nav.post(
      '/stock/disposals',
      { unitId, destination: 'health_authority', disposedOn: hoje, movementIds: [perda.movementId] },
      chave(),
    ),
    'descarte',
  );
  const anexo = await created<{ id: string }>(
    nav.send(
      'post',
      `/stock/attachments?ownerType=disposal&ownerId=${descarte.id}&fileName=manifesto.pdf`,
      PDF_SINTETICO,
      { headers: { 'Content-Type': 'application/pdf', ...chave().headers } },
    ),
    'arquivo do descarte',
  );
  const ocorrencia = await created<{ id: string }>(
    nav.post(
      `/cold-equipments/${suprimentos.equipamentoId}/events`,
      {
        kind: 'maintenance',
        startedAt: new Date(agora.getTime() - 3_600_000).toISOString(),
        description: 'Manutenção preventiva sintética',
        nextDueOn: localDateTimeOf(new Date(agora.getTime() + 180 * 86_400_000), fuso).date,
      },
      chave(),
    ),
    'ocorrência do equipamento',
  );
  return {
    quarentenaId: quarentena.id,
    avaliacaoId: avaliacao.evaluation.id,
    perdaMovimentoId: perda.movementId,
    descarteId: descarte.id,
    anexoId: anexo.id,
    ocorrenciaId: ocorrencia.id,
  };
}
