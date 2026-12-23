import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TLSSocket } from 'node:tls';
import forge from 'node-forge';
import { SignedXml } from 'xml-crypto';
import { DISTRIBUTION_EMPTY, DISTRIBUTION_FIELDS } from '../../src/modules/fiscal/national/adn-distribution.js';
import { gunzipBase64, gzipBase64, SEFIN_FIELDS } from '../../src/modules/fiscal/national/sefin-api.js';

/*
 * Sefin Nacional FALSA, local (ADR-0020, C-21c): HTTPS com o certificado do cliente obrigatório, confere cada DPS e
 * cada pedido de evento contra o XSD oficial (xmllint) e a assinatura contra o certificado da conexão. Usa as mesmas
 * constantes de `sefin-api.ts` que o adaptador: o primeiro envio real é que confirma os nomes. Nunca sai da máquina.
 */

const XSD_DIR = resolve(import.meta.dirname, '../fixtures/nfse-xsd-1.02');

/** O que o próximo POST /nfse faz. `drop`: a Sefin gera a nota, mas a conexão cai antes da resposta. */
export type FakeEmitBehavior = 'ok' | 'drop' | 'reject' | 'unavailable' | 'duplicate';

export interface FakeSefin {
  readonly url: string;
  /** URL base do ADN falso (mesmo servidor, prefixo /adn). */
  readonly adnUrl: string;
  /** A emissão responde sem o XML, e a consulta da NFS-e falha (o XML fica para o download). */
  omitXml: boolean;
  /** `dhProc` das próximas notas (a data de emissão gravada); padrão fixo, `2026-11-29T10:00:00-03:00`. */
  dhProc: string;
  /** O que o ADN faz com o pedido do DANFSe. */
  danfseBehavior: 'ok' | 'missing' | 'error';
  readonly danfseRequests: { accessKey: string; clientFingerprint: string }[];
  /** Arquivo PEM da AC do servidor (para `NFSE_SEFIN_CA_FILE`). */
  readonly caFile: string;
  /** Comportamentos dos próximos POST /nfse (vazio: `ok`). */
  readonly emitPlan: FakeEmitBehavior[];
  rejection: { codigo: string; descricao: string };
  eventBehavior: 'ok' | 'reject';
  /** DPS recebidas (já descompactadas), com o SHA-256 do certificado do cliente. */
  readonly dpsReceived: { xml: string; clientFingerprint: string }[];
  readonly eventsReceived: { xml: string; accessKey: string }[];
  /** Notas geradas, por Id da DPS. */
  readonly issued: Map<string, { accessKey: string; number: number; xml: string }>;
  readonly dpsLookups: string[];
  /** A distribuição do ADN (ADR-0050): a fila, os pedidos recebidos e as respostas fora do comum dos próximos pedidos. */
  readonly distribution: FakeDistribution;
  close(): Promise<void>;
}

export interface FakeDistributed {
  readonly nsu: number;
  readonly accessKey: string | null;
  readonly type: 'NFSE' | 'EVENTO' | 'CNC';
  /** O XML (o servidor compacta) ou, em `raw`, o conteúdo como vai no campo. */
  readonly xml?: string;
  readonly raw?: string;
}
export interface FakeDistribution {
  readonly queue: FakeDistributed[];
  readonly requests: { after: number; cnpj: string | null; batch: string | null; clientFingerprint: string }[];
  /** Uma por pedido, na ordem; `null` responde normalmente. Vazio: responde normalmente. */
  readonly plan: ({ status: number; body?: unknown; headers?: Record<string, string> } | 'drop' | null)[];
  environment: 'HOMOLOGACAO' | 'PRODUCAO';
  batchSize: number;
  /** Chamada antes de responder (para mudar algo no meio da busca). */
  before: (() => Promise<void>) | null;
}

let serverKeys: forge.pki.rsa.KeyPair | null = null;

export function serverCertificate(): { key: string; cert: string } {
  const keys = (serverKeys ??= forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 }));
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '05efa15e';
  cert.validity.notBefore = new Date(Date.now() - 24 * 60 * 60 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const name = [{ name: 'commonName', value: 'sefin-falsa.localhost' }];
  cert.setSubject(name);
  cert.setIssuer(name);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true },
    { name: 'keyUsage', keyCertSign: true, digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    {
      name: 'subjectAltName',
      altNames: [
        { type: 7, ip: '127.0.0.1' },
        { type: 2, value: 'localhost' },
      ],
    },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { key: forge.pki.privateKeyToPem(keys.privateKey), cert: forge.pki.certificateToPem(cert) };
}

const der = (pem: string) => Buffer.from(pem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, ''), 'base64');

/** Erros do esquema ou da assinatura (vazio: válido). */
function check(xml: string, xsd: string, work: string, clientCertPem: string): string[] {
  const file = join(work, `doc-${Math.random().toString(36).slice(2)}.xml`);
  writeFileSync(file, xml, 'utf8');
  const errors: string[] = [];
  try {
    execFileSync('xmllint', ['--noout', '--nonet', '--schema', join(XSD_DIR, xsd), file], { stdio: 'pipe' });
  } catch (error) {
    errors.push(`XSD: ${String((error as { stderr?: Buffer }).stderr ?? error)}`);
  }
  const signature = /<Signature xmlns="http:\/\/www\.w3\.org\/2000\/09\/xmldsig#">.*<\/Signature>/s.exec(xml)?.[0];
  if (!signature) errors.push('sem assinatura');
  else {
    const verifier = new SignedXml({ publicCert: clientCertPem });
    verifier.loadSignature(signature);
    let ok = false;
    try {
      ok = verifier.checkSignature(xml);
    } catch {
      ok = false;
    }
    // A assinatura tem de ser do mesmo certificado da conexão (o do CNPJ).
    const embedded = /<X509Certificate>([^<]+)<\/X509Certificate>/.exec(signature)?.[1] ?? '';
    if (!ok || !der(clientCertPem).equals(Buffer.from(embedded, 'base64'))) errors.push('assinatura inválida');
  }
  return errors;
}

export async function startFakeSefin(): Promise<FakeSefin> {
  const work = mkdtempSync(join(tmpdir(), 'sl-sefin-'));
  const { key, cert } = serverCertificate();
  const caFile = join(work, 'ca.pem');
  writeFileSync(caFile, cert, 'utf8');
  let sequence = 0;

  const state = {
    emitPlan: [] as FakeEmitBehavior[],
    rejection: { codigo: 'E0310', descricao: 'Código de tributação nacional inexistente (falso).' },
    eventBehavior: 'ok' as 'ok' | 'reject',
    dpsReceived: [] as { xml: string; clientFingerprint: string }[],
    eventsReceived: [] as { xml: string; accessKey: string }[],
    issued: new Map<string, { accessKey: string; number: number; xml: string }>(),
    dpsLookups: [] as string[],
    omitXml: false,
    dhProc: '2026-11-29T10:00:00-03:00',
    danfseBehavior: 'ok' as 'ok' | 'missing' | 'error',
    danfseRequests: [] as { accessKey: string; clientFingerprint: string }[],
    distribution: {
      queue: [],
      requests: [],
      plan: [],
      environment: 'HOMOLOGACAO',
      batchSize: 50,
      before: null,
    } as FakeDistribution,
  };

  /** Como o ADN responde: o NSU pedido não entra no lote, e o fim da fila é 404 com o corpo completo. */
  const distribute = (after: number): { status: number; body: unknown } => {
    const batch = state.distribution.queue.filter((d) => d.nsu > after).slice(0, state.distribution.batchSize);
    const envelope = {
      [DISTRIBUTION_FIELDS.environment]: state.distribution.environment,
      VersaoAplicativo: '1.0.0.0',
      DataHoraProcessamento: '2026-12-18T10:00:00',
      TipoConsulta: 'CnpjBase',
      Alertas: [],
    };
    if (batch.length === 0) {
      return {
        status: 404,
        body: {
          ...envelope,
          [DISTRIBUTION_FIELDS.status]: DISTRIBUTION_EMPTY,
          [DISTRIBUTION_FIELDS.batch]: [],
          [DISTRIBUTION_FIELDS.errors]: [{ Codigo: 'E2220', Descricao: 'Nenhum documento localizado (falso).' }],
        },
      };
    }
    return {
      status: 200,
      body: {
        ...envelope,
        [DISTRIBUTION_FIELDS.status]: 'DOCUMENTOS_LOCALIZADOS',
        [DISTRIBUTION_FIELDS.errors]: [],
        [DISTRIBUTION_FIELDS.batch]: batch.map((d) => ({
          [DISTRIBUTION_FIELDS.nsu]: d.nsu,
          [DISTRIBUTION_FIELDS.accessKey]: d.accessKey,
          [DISTRIBUTION_FIELDS.documentType]: d.type,
          [DISTRIBUTION_FIELDS.xml]: d.raw ?? gzipBase64(d.xml ?? ''),
          [DISTRIBUTION_FIELDS.generatedAt]: '2026-12-18T10:00:00.000',
        })),
      },
    };
  };

  const issue = (dpsXml: string) => {
    const id = /<infDPS Id="(DPS[0-9A-Z]+)"/.exec(dpsXml)![1]!;
    const existing = state.issued.get(id);
    if (existing) return { id, ...existing };
    sequence += 1;
    const cMun = id.slice(3, 10);
    const cnpj = id.slice(11, 25);
    // A chave da v1.02 (NT 009, item 2.17): a série da DPS (5) e 4 caracteres com letras antes do dígito.
    const accessKey = `${cMun}22${cnpj}${String(sequence).padStart(13, '0')}2611${id.slice(25, 30)}A7KZ7`;
    const xml =
      `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02"><infNFSe Id="NFS${accessKey}">` +
      `<nNFSe>${sequence}</nNFSe><dhProc>${state.dhProc}</dhProc>` +
      `${/<toma>.*?<\/toma>/.exec(dpsXml)?.[0] ?? ''}</infNFSe></NFSe>`;
    state.issued.set(id, { accessKey, number: sequence, xml });
    return { id, accessKey, number: sequence, xml };
  };

  const server: Server = createServer({ key, cert, requestCert: true, rejectUnauthorized: false }, (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body === null ? '' : JSON.stringify(body));
    };
    const peer = (req.socket as TLSSocket).getPeerCertificate();
    if (!peer?.raw) return reply(403, { erros: [{ codigo: 'E1200', descricao: 'Sem certificado do cliente' }] });
    const clientPem = `-----BEGIN CERTIFICATE-----\n${peer.raw.toString('base64')}\n-----END CERTIFICATE-----`;
    const clientFingerprint = createHash('sha256').update(peer.raw).digest('hex');
    const chunks: Buffer[] = [];
    let m: RegExpExecArray | null;
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const fullPath = new URL(req.url ?? '/', 'https://x').pathname;
      if (req.method === 'GET' && (m = /^\/adn\/danfse\/([0-9A-Z]+)$/.exec(fullPath))) {
        state.danfseRequests.push({ accessKey: m[1]!, clientFingerprint });
        if (state.danfseBehavior === 'missing') return reply(404, { erros: [{ codigo: 'E2240', descricao: 'Nada.' }] });
        if (state.danfseBehavior === 'error') return reply(500, null);
        res.writeHead(200, { 'Content-Type': 'application/pdf' });
        return res.end(Buffer.from(`%PDF-1.4\n% DANFSe falso da chave ${m[1]}\n%%EOF\n`, 'latin1'));
      }
      if (req.method === 'GET' && (m = /^\/adn\/contribuintes\/DFe\/(\d+)$/.exec(fullPath))) {
        const query = new URL(req.url ?? '/', 'https://x').searchParams;
        const after = Number(m[1]);
        state.distribution.requests.push({
          after,
          cnpj: query.get('cnpjConsulta'),
          batch: query.get('lote'),
          clientFingerprint,
        });
        const planned = state.distribution.plan.shift() ?? null;
        void (state.distribution.before?.() ?? Promise.resolve()).then(() => {
          if (planned === 'drop') return req.socket.destroy();
          if (planned) {
            for (const [name, value] of Object.entries(planned.headers ?? {})) res.setHeader(name, value);
            return reply(planned.status, planned.body ?? null);
          }
          const answer = distribute(after);
          reply(answer.status, answer.body);
        });
        return;
      }
      const path = fullPath.replace(/^\/SefinNacional/, '');
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, string>) : {};
      if (req.method === 'POST' && path === '/nfse') {
        const xml = gunzipBase64(body[SEFIN_FIELDS.dpsRequest] ?? '');
        const errors = check(xml, 'DPS_v1.02.xsd', work, clientPem);
        if (errors.length) return reply(400, { erros: [{ codigo: 'E1235', descricao: errors.join(' | ') }] });
        state.dpsReceived.push({ xml, clientFingerprint });
        const behavior = state.emitPlan.shift() ?? 'ok';
        if (behavior === 'reject') return reply(400, { erros: [state.rejection] });
        if (behavior === 'unavailable') return reply(503, null);
        if (behavior === 'duplicate') {
          issue(xml);
          return reply(400, { erros: [{ codigo: 'E0014', descricao: 'DPS já convertida em NFS-e' }] });
        }
        const nota = issue(xml);
        if (behavior === 'drop') return req.socket.destroy();
        return reply(201, {
          idDps: nota.id,
          [SEFIN_FIELDS.accessKey]: nota.accessKey,
          ...(state.omitXml ? {} : { [SEFIN_FIELDS.nfseXml]: gzipBase64(nota.xml) }),
        });
      }
      if (req.method === 'GET' && (m = /^\/dps\/([0-9A-Z]+)$/.exec(path))) {
        state.dpsLookups.push(m[1]!);
        const nota = state.issued.get(m[1]!);
        return nota ? reply(200, { idDps: m[1], [SEFIN_FIELDS.accessKey]: nota.accessKey }) : reply(404, null);
      }
      if (req.method === 'GET' && (m = /^\/nfse\/([0-9A-Z]+)$/.exec(path))) {
        if (state.omitXml) return reply(503, null);
        const nota = [...state.issued.values()].find((n) => n.accessKey === m![1]);
        return nota
          ? reply(200, { [SEFIN_FIELDS.accessKey]: nota.accessKey, [SEFIN_FIELDS.nfseXml]: gzipBase64(nota.xml) })
          : reply(404, null);
      }
      if (req.method === 'POST' && (m = /^\/nfse\/([0-9A-Z]+)\/eventos$/.exec(path))) {
        const xml = gunzipBase64(body[SEFIN_FIELDS.eventRequest] ?? '');
        const errors = check(xml, 'pedRegEvento_v1.02.xsd', work, clientPem);
        if (errors.length) return reply(400, { erros: [{ codigo: 'E1235', descricao: errors.join(' | ') }] });
        state.eventsReceived.push({ xml, accessKey: m[1]! });
        if (state.eventBehavior === 'reject') {
          return reply(400, {
            erros: [{ codigo: 'E0822', descricao: 'Cancelamento fora do prazo do município (falso).' }],
          });
        }
        return reply(201, { [SEFIN_FIELDS.eventXml]: gzipBase64('<evento/>') });
      }
      return reply(404, null);
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;

  return Object.assign(state, {
    url: `https://127.0.0.1:${port}/SefinNacional`,
    adnUrl: `https://127.0.0.1:${port}/adn`,
    caFile,
    close: () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
        rmSync(work, { recursive: true, force: true });
      }),
  });
}
