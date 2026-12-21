import {
  FiscalDistributionNoteDetailSchema,
  FiscalDistributionNotePageSchema,
  FiscalDistributionSummarySchema,
  type FiscalDistributionSync,
  FiscalDistributionSyncListSchema,
  FiscalDistributionSyncSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FiscalDistributionSyncService } from '../../src/modules/fiscal/fiscal-distribution-sync.service.js';
import { reactivateTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
import { syntheticA1 } from '../support/a1-fixture.js';
import { expectNoInternalFields, signInAdmin } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { eventXml, noteXml } from '../support/distribution-fixture.js';
import { type FakeSefin, startFakeSefin } from '../support/fake-sefin.js';
import { chave } from '../support/patients.js';

const SENHA = 'senha do A1 de teste';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FORNECEDOR = '99888777000166';
const CPF = '12345678909';

/**
 * M13 (ADR-0050): a busca das notas emitidas e recebidas contra o ADN FALSO local (TLS mútuo com o A1 do CNPJ). Notas,
 * CNPJs, CPFs e A1 sintéticos; nada sai da máquina.
 */
describe('fiscal: notas emitidas e recebidas no Ambiente Nacional', () => {
  let owner: PrismaClient;
  let sefin: FakeSefin;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let empresa: { id: string; cnpj: string };
  let fingerprint: string;

  beforeAll(async () => {
    owner = createOwnerClient();
    sefin = await startFakeSefin();
  });
  afterAll(async () => {
    await sefin.close();
    await owner.$disconnect();
  });

  beforeEach(async () => {
    const fila = sefin.distribution;
    fila.queue.length = 0;
    fila.requests.length = 0;
    fila.plan.length = 0;
    fila.environment = 'HOMOLOGACAO';
    fila.batchSize = 50;
    fila.before = null;
    t = await createTestApp({
      env: {
        FISCAL_PROVIDER: 'disabled',
        NFSE_ADN_URL_HOMOLOGATION: sefin.adnUrl,
        NFSE_SEFIN_CA_FILE: sefin.caFile,
      },
    });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const unit = await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: net.manager.unitIds[0]! }, include: { legalEntity: true } }),
    );
    empresa = { id: unit.legalEntityId, cnpj: unit.legalEntity.cnpj };
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    // O CPF inteiro não sai em nenhuma resposta em JSON (só no XML baixado, que não é JSON).
    for (const { res } of admin.responses) expect(JSON.stringify(res.body ?? '')).not.toContain(CPF);
    await t.close();
  });

  const enviarCertificado = async () => {
    const agora = t.clock.now().getTime();
    const pfxBase64 = syntheticA1({
      cnpj: empresa.cnpj,
      password: SENHA,
      notBefore: new Date(agora - DAY),
      notAfter: new Date(agora + 30 * DAY),
    }).toString('base64');
    const res = await admin.post(`/fiscal/settings/${empresa.id}/certificate`, { pfxBase64, password: SENHA }, chave());
    expectStatus(res, 201);
    fingerprint = (res.body as { certificate: { fingerprint: string } }).certificate.fingerprint;
  };
  const situacao = async (): Promise<FiscalDistributionSync> => {
    const res = await admin.get('/fiscal/distribution');
    expectStatus(res, 200);
    return FiscalDistributionSyncListSchema.parse(res.body).items.find((s) => s.legalEntity.id === empresa.id)!;
  };
  const ligar = async (enabled = true) => {
    const { version } = await situacao();
    const res = await admin.put(`/fiscal/distribution/${empresa.id}`, { enabled, version });
    expectStatus(res, 200);
    return FiscalDistributionSyncSchema.parse(res.body);
  };
  /** Avança o relógio sem deixar a sessão do administrador expirar (aqui se testa a busca, não o login). */
  const avancar = async (ms: number) => {
    t.clock.advance(ms);
    const until = new Date(t.clock.now().getTime() + 60 * MINUTE);
    await inTenant(owner, net.tenantId, (tx) =>
      tx.session.updateMany({ data: { idleExpiresAt: until, expiresAt: until } }),
    );
  };
  const buscar = () => t.app.get(FiscalDistributionSyncService).runOnce();
  const notas = async (filtro = '') => {
    const res = await admin.get(`/fiscal/distribution/notes?legalEntityId=${empresa.id}${filtro}`);
    expectStatus(res, 200);
    return FiscalDistributionNotePageSchema.parse(res.body);
  };
  const auditoria = (action: string) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action }, orderBy: { occurredAt: 'asc' } }),
    );

  /** Emitida para pessoa (1), recebida com retenção (2), emitida para empresa e cancelada (3 e 4) e um cadastro (5). */
  const semearFila = () => {
    const emitida = noteXml({
      number: 10,
      provider: { cnpj: empresa.cnpj, name: 'Clínica de Teste' },
      taker: { cpf: CPF, name: 'Maria de Teste' },
      amount: '580.00',
      iss: '17.40',
      description: 'Vacina contra febre amarela',
      issuedAt: '2026-11-30T23:30:00-03:00',
    });
    const recebida = noteXml({
      number: 900,
      provider: { cnpj: FORNECEDOR, name: 'Limpeza & Cia' },
      taker: { cnpj: empresa.cnpj },
      amount: '1000.00',
      iss: '50.00',
      net: '950.00',
      retention: 2,
      description: 'Limpeza de novembro',
      issuedAt: '2026-12-01T00:10:00-03:00',
    });
    const cancelada = noteXml({
      number: 11,
      provider: { cnpj: empresa.cnpj, name: 'Clínica de Teste' },
      taker: { cnpj: FORNECEDOR, name: 'Empresa Cliente' },
      amount: '200.00',
      issuedAt: '2026-12-05T10:00:00-03:00',
    });
    sefin.distribution.queue.push(
      { nsu: 1, type: 'NFSE', ...emitida },
      { nsu: 2, type: 'NFSE', ...recebida },
      { nsu: 3, type: 'NFSE', ...cancelada },
      {
        nsu: 4,
        type: 'EVENTO',
        accessKey: cancelada.accessKey,
        xml: eventXml('101101', cancelada.accessKey, empresa.cnpj),
      },
      { nsu: 5, type: 'CNC', accessKey: null, xml: '<CNC/>' },
    );
    return { emitida, recebida, cancelada };
  };

  it('nota da v1.02, com letras na chave, entra junto com a da v1.01, e o cancelamento dela também', async () => {
    const nova = noteXml({
      number: 901,
      provider: { cnpj: FORNECEDOR, name: 'Limpeza & Cia' },
      taker: { cnpj: empresa.cnpj },
      layout: '1.02',
    });
    expect(nova.accessKey).toMatch(/K7ZB7$/);
    const antiga = noteXml({ number: 902, provider: { cnpj: FORNECEDOR }, taker: { cnpj: empresa.cnpj } });
    const cancelamento = eventXml('101101', nova.accessKey, FORNECEDOR, undefined, '1.02');
    sefin.distribution.queue.push(
      { nsu: 1, type: 'NFSE', ...nova },
      { nsu: 2, type: 'NFSE', ...antiga },
      { nsu: 3, type: 'EVENTO', accessKey: nova.accessKey, xml: cancelamento },
    );
    await enviarCertificado();
    await ligar();
    expect(await buscar()).toMatchObject({ runs: 1, notes: 2, events: 1, unreadable: 0, failed: 0 });
    const { items } = await notas();
    expect(items.map((n) => [n.number, n.status]).sort()).toEqual([
      ['901', 'cancelled'],
      ['902', 'active'],
    ]);
  });

  it('liga com o certificado, busca a fila inteira e mostra emitidas e recebidas, com a cancelada fora da soma', async () => {
    const { emitida, recebida } = semearFila();
    expect(await situacao()).toMatchObject({ enabled: false, status: 'off', version: 0, environment: 'homologation' });
    expectProblem(
      await admin.put(`/fiscal/distribution/${empresa.id}`, { enabled: true, version: 0 }),
      422,
      'fiscal.distribution_certificate_required',
    );
    await enviarCertificado();
    expect(await ligar()).toMatchObject({ enabled: true, status: 'waiting', version: 1 });
    sefin.distribution.batchSize = 2;
    expect(await buscar()).toMatchObject({ runs: 1, notes: 3, events: 1, unreadable: 1, failed: 0 });

    // Do zero, em lotes, sempre a partir do último NSU recebido, com o CNPJ inteiro e o certificado dele.
    expect(sefin.distribution.requests).toEqual(
      [0, 2, 4, 5].map((after) => ({ after, cnpj: empresa.cnpj, batch: 'true', clientFingerprint: fingerprint })),
    );
    expect(await situacao()).toMatchObject({
      status: 'up_to_date',
      problem: null,
      counts: { issued: 2, received: 1, other: 0, unreadable: 1 },
    });

    const { items } = await notas();
    expect(items.map((n) => [n.number, n.role, n.status, n.counterparty.name])).toEqual([
      ['11', 'issued', 'cancelled', 'Empresa Cliente'],
      ['900', 'received', 'active', 'Limpeza & Cia'],
      ['10', 'issued', 'active', 'Maria de Teste'],
    ]);
    expect(items[2]!.counterparty).toEqual({ kind: 'person', name: 'Maria de Teste', document: '•••.•••.•••-09' });
    expect(items[1]).toMatchObject({ amount: '1000.00', issAmount: '50.00', issWithheld: true, netAmount: '950.00' });

    // O mês é o de Brasília: 30/11 às 23:30 é novembro; 01/12 às 00:10 é dezembro.
    expect((await notas('&from=2026-11-01&to=2026-11-30')).items.map((n) => n.number)).toEqual(['10']);
    expect((await notas('&from=2026-12-01&to=2026-12-31&role=received')).items.map((n) => n.number)).toEqual(['900']);
    expect((await notas('&status=cancelled')).items.map((n) => n.number)).toEqual(['11']);
    expect((await notas('&number=0010')).items.map((n) => n.number)).toEqual(['10']);
    const pagina = await notas('&limit=2');
    expect(pagina.items).toHaveLength(2);
    expect((await notas(`&limit=2&cursor=${pagina.nextCursor}`)).items.map((n) => n.number)).toEqual(['10']);
    expectProblem(
      await admin.get(`/fiscal/distribution/notes?legalEntityId=${empresa.id}&from=2026-12-31&to=2026-12-01`),
      400,
      'validation_failed',
    );

    const resumo = await admin.get(
      `/fiscal/distribution/summary?legalEntityId=${empresa.id}&from=2026-11-01&to=2026-12-31`,
    );
    expectStatus(resumo, 200);
    expect(FiscalDistributionSummarySchema.parse(resumo.body)).toEqual({
      issued: { count: 1, amount: '580.00', issAmount: '17.40', cancelled: 1 },
      received: { count: 1, amount: '1000.00', issAmount: '50.00', cancelled: 0 },
    });

    // A descrição da nota de uma pessoa (que diz a vacina) só existe no XML; a da empresa aparece.
    const detalhe = async (id: string) =>
      FiscalDistributionNoteDetailSchema.parse((await admin.get(`/fiscal/distribution/notes/${id}`)).body);
    expect(await detalhe(items[2]!.id)).toMatchObject({ serviceDescription: null, serviceDescriptionHidden: true });
    expect(await detalhe(items[1]!.id)).toMatchObject({ serviceDescription: 'Limpeza de novembro', events: [] });
    expect((await detalhe(items[0]!.id)).events).toEqual([
      { code: '101101', label: 'Cancelamento', at: '2026-12-11T13:00:00.000Z' },
    ]);

    // Em repouso: XML cifrado e nenhum CPF em claro na tabela.
    const guardadas = await inTenant(
      owner,
      net.tenantId,
      (tx) =>
        tx.$queryRaw<{ row: string; xml: Uint8Array }[]>`
        SELECT (to_jsonb(d) - 'xml_sealed')::text AS row, d.xml_sealed AS xml FROM fiscal_distribution_documents d`,
    );
    expect(guardadas).toHaveLength(5);
    for (const g of guardadas) {
      expect(g.row).not.toContain(CPF);
      expect(g.row).not.toContain('febre amarela');
      expect(Buffer.from(g.xml).toString('latin1')).not.toContain('NFSe');
    }

    const xml = await admin.get(`/fiscal/distribution/notes/${items[1]!.id}/xml`);
    expectStatus(xml, 200);
    expect(xml.headers['cache-control']).toBe('no-store');
    expect(xml.headers['content-disposition']).toBe('attachment; filename="NFSe-900.xml"');
    expect(xml.text).toBe(recebida.xml);
    expectProblem(
      await admin.get(`/fiscal/distribution/notes/${items[2]!.id}/xml`, { csrf: false }),
      403,
      'auth.csrf_failed',
    );
    expect(emitida.xml).toContain(CPF);

    const recebidas = await auditoria('fiscal.distribution_fetched');
    expect(recebidas.map((e) => [e.actorUserId, e.changes])).toEqual([
      [null, { environment: 'homologation', issued: 2, received: 1, other: 0, events: 1, unreadable: 1, lastNsu: 5 }],
    ]);
    expect((await auditoria('fiscal.distribution_updated')).map((e) => e.changes)).toEqual([
      { enabled: true, environment: 'homologation' },
    ]);
    expect((await auditoria('fiscal.distribution_xml_downloaded')).map((e) => e.changes)).toEqual([
      { role: 'received', number: '900' },
    ]);
  });

  it('busca de novo em uma hora, só o que é novo; o evento pode chegar antes da nota; nada entra duas vezes', async () => {
    await enviarCertificado();
    await ligar();
    const nota = noteXml({ number: 20, provider: { cnpj: empresa.cnpj }, taker: { cpf: CPF } });
    const { accessKey } = nota;
    sefin.distribution.queue.push({
      nsu: 1,
      type: 'EVENTO',
      accessKey,
      xml: eventXml('105102', accessKey, empresa.cnpj),
    });
    expect(await buscar()).toMatchObject({ runs: 1, events: 1 });
    sefin.distribution.queue.push({ nsu: 2, type: 'NFSE', ...nota }, { nsu: 3, type: 'NFSE', ...nota });

    await avancar(59 * MINUTE);
    expect(await buscar()).toMatchObject({ runs: 0 });
    await avancar(MINUTE);
    expect(await buscar()).toMatchObject({ runs: 1, notes: 1 });
    expect((await notas()).items.map((n) => [n.number, n.status])).toEqual([['20', 'substituted']]);
    // A fila vazia não gera evento de auditoria.
    await avancar(60 * MINUTE);
    expect(await buscar()).toMatchObject({ runs: 1, notes: 0 });
    expect(await auditoria('fiscal.distribution_fetched')).toHaveLength(2);
    expect(sefin.distribution.requests.at(-1)!.after).toBe(3);
  });

  it('buscar agora: adianta a busca, com um minuto entre pedidos; desligada, recusa', async () => {
    const agora = () => admin.post(`/fiscal/distribution/${empresa.id}/run`, {});
    expectProblem(await agora(), 409, 'fiscal.distribution_disabled');
    await enviarCertificado();
    await ligar();
    await buscar();
    await avancar(10_000);
    const pedido = await agora();
    expectStatus(pedido, 202);
    expect(await buscar()).toMatchObject({ runs: 0 });
    await avancar(50_000);
    // Um segundo clique não muda nada nem audita de novo.
    expectStatus(await agora(), 202);
    expect((await situacao()).status).toBe('running');
    expect(await buscar()).toMatchObject({ runs: 1 });
    expect(await auditoria('fiscal.distribution_requested')).toHaveLength(1);
  });

  it('falha passageira: guarda o que chegou, espera 5, 15 e 60 minutos e respeita o Retry-After', async () => {
    semearFila();
    sefin.distribution.batchSize = 2;
    await enviarCertificado();
    await ligar();
    sefin.distribution.plan.push(null, 'drop');
    expect(await buscar()).toMatchObject({ notes: 2, failed: 1 });
    const parada = await situacao();
    expect(parada).toMatchObject({ status: 'retrying', problem: { code: 'sem_conexao' }, upToDateAt: null });
    expect(Date.parse(parada.nextRunAt!) - t.clock.now().getTime()).toBe(5 * MINUTE);

    await avancar(5 * MINUTE);
    sefin.distribution.plan.push({ status: 503 });
    await buscar();
    await avancar(14 * MINUTE);
    expect(await buscar()).toMatchObject({ runs: 0 });
    await avancar(MINUTE);
    sefin.distribution.plan.push({ status: 429, headers: { 'Retry-After': '7200' } });
    await buscar();
    const limitada = await situacao();
    expect(limitada.problem!.code).toBe('http_429');
    expect(Date.parse(limitada.nextRunAt!) - t.clock.now().getTime()).toBe(120 * MINUTE);

    // Volta do lote que faltou, sem repetir o primeiro.
    await avancar(120 * MINUTE);
    expect(await buscar()).toMatchObject({ notes: 1, events: 1, unreadable: 1, failed: 0 });
    expect(sefin.distribution.requests.map((r) => r.after)).toEqual([0, 2, 2, 2, 2, 4, 5]);
    expect(await situacao()).toMatchObject({ status: 'up_to_date', problem: null });
  });

  it('certificado recusado, vencido ou nota de outro ambiente: para, orienta sem copiar o texto do ADN e volta sozinha', async () => {
    semearFila();
    await enviarCertificado();
    await ligar();
    sefin.distribution.plan.push({
      status: 400,
      body: {
        StatusProcessamento: 'REJEICAO',
        TipoAmbiente: 'HOMOLOGACAO',
        LoteDFe: [],
        Erros: [{ Codigo: 'E2243', Descricao: `O CPF ${CPF} não tem acesso` }],
      },
    });
    await buscar();
    const recusada = await situacao();
    expect(recusada).toMatchObject({ status: 'blocked', problem: { code: 'E2243' } });
    expect(Date.parse(recusada.nextRunAt!) - t.clock.now().getTime()).toBe(DAY);

    await avancar(DAY);
    sefin.distribution.environment = 'PRODUCAO';
    await buscar();
    expect(await situacao()).toMatchObject({ status: 'blocked', problem: { code: 'ambiente_divergente' } });
    expect((await notas()).items).toEqual([]);

    await avancar(DAY);
    sefin.distribution.environment = 'HOMOLOGACAO';
    expect(await buscar()).toMatchObject({ notes: 3, failed: 0 });
    expect((await situacao()).status).toBe('up_to_date');

    await avancar(31 * DAY);
    const antes = sefin.distribution.requests.length;
    await buscar();
    expect(await situacao()).toMatchObject({ status: 'blocked', problem: { code: 'certificate_expired' } });
    expect(sefin.distribution.requests).toHaveLength(antes);
  });

  it('desligar no meio para antes do próximo lote; religar continua do ponto em que parou', async () => {
    semearFila();
    sefin.distribution.batchSize = 2;
    await enviarCertificado();
    await ligar();
    // Desliga enquanto o ADN responde ao primeiro lote: o lote não é gravado, e não há segundo pedido.
    sefin.distribution.before = async () => {
      sefin.distribution.before = null;
      await ligar(false);
    };
    expect(await buscar()).toMatchObject({ runs: 1, notes: 0 });
    expect(sefin.distribution.requests).toHaveLength(1);
    expect(await situacao()).toMatchObject({ enabled: false, status: 'off', counts: { issued: 0 } });
    await avancar(120 * MINUTE);
    expect(await buscar()).toMatchObject({ runs: 0 });

    await ligar();
    expect(await buscar()).toMatchObject({ notes: 3 });

    // Versão velha não liga nem desliga.
    expectProblem(
      await admin.put(`/fiscal/distribution/${empresa.id}`, { enabled: false, version: 1 }),
      409,
      'resource.version_conflict',
    );
  });

  it('rede suspensa no meio da busca: nada mais é gravado nela; reativada, continua do ponto em que parou', async () => {
    semearFila();
    sefin.distribution.batchSize = 2;
    await enviarCertificado();
    await ligar();
    const { slug } = await inTenant(owner, net.tenantId, (tx) =>
      tx.tenant.findUniqueOrThrow({ where: { id: net.tenantId }, select: { slug: true } }),
    );
    const operator = 'Operador Fictício da Plataforma';
    const linha = () =>
      inTenant(owner, net.tenantId, async (tx) => ({
        sync: await tx.fiscalDistributionSync.findFirstOrThrow(),
        documentos: await tx.fiscalDistributionDocument.count(),
      }));
    // O primeiro lote entra; a suspensão chega enquanto o ADN responde ao segundo.
    let pedidos = 0;
    let congelada: Awaited<ReturnType<typeof linha>> | undefined;
    sefin.distribution.before = async () => {
      pedidos += 1;
      if (pedidos !== 2) return;
      await suspendTenant(owner, { slug, reason: 'Suspensão fictícia do teste', operator }, t.clock.now());
      congelada = await linha();
    };
    expect(await buscar()).toMatchObject({ runs: 1, notes: 2 });
    expect(congelada).toMatchObject({ documentos: 2, sync: { lastNsu: 2n } });
    expect(await linha()).toEqual(congelada);
    await avancar(60 * MINUTE);
    expect(await buscar()).toMatchObject({ runs: 0 });

    await reactivateTenant(owner, { slug, operator });
    expect(await buscar()).toMatchObject({ runs: 1, notes: 1, events: 1, unreadable: 1 });
    expect(await linha()).toMatchObject({ documentos: 5, sync: { lastNsu: 5n, runId: null } });
  });

  it('duas buscas ao mesmo tempo: uma só reserva; a que caiu no meio é retomada depois do prazo', async () => {
    semearFila();
    await enviarCertificado();
    await ligar();
    const parada = t.clock.now();
    await inTenant(
      owner,
      net.tenantId,
      (tx) => tx.$executeRaw`UPDATE fiscal_distribution_syncs SET run_id = uuidv7(), running_since = ${parada}`,
    );
    expect(await buscar()).toMatchObject({ runs: 0 });
    expect((await situacao()).status).toBe('running');
    await avancar(6 * MINUTE);
    expect(await buscar()).toMatchObject({ runs: 1, notes: 3 });
  });

  it('o banco não deixa o NSU voltar, a nota mudar nem a cancelada voltar a valer', async () => {
    semearFila();
    await enviarCertificado();
    await ligar();
    await buscar();
    const tenta = (sql: string) => inTenant(owner, net.tenantId, (tx) => tx.$executeRawUnsafe(sql));
    await expect(tenta('UPDATE fiscal_distribution_syncs SET last_nsu = 0')).rejects.toThrow(/nsu_backwards/);
    await expect(tenta(`UPDATE fiscal_distribution_documents SET amount = 1 WHERE kind = 'note'`)).rejects.toThrow();
    await expect(
      tenta(`UPDATE fiscal_distribution_documents SET status = 'active' WHERE status = 'cancelled'`),
    ).rejects.toThrow(/só de inclusão/);
    await expect(tenta('DELETE FROM fiscal_distribution_documents')).rejects.toThrow();
  });
});
