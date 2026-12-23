import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { serverCertificate } from './fake-sefin.js';

/*
 * RNDS FALSA, local (ADR-0066): HTTPS com o certificado do cliente obrigatório, token, envio, substituição, exclusão e a
 * consulta pelo identificador local, como descreve o guia de integração do RIA. Serve para provar as regras da fila:
 * NÃO é homologação. Nada sai da máquina e todos os dados são fictícios.
 */

export interface FakeRndsDocument {
  readonly id: string;
  readonly localId: string;
  readonly cns: string | null;
  status: 'final' | 'entered-in-error';
  readonly replaces: string | null;
  readonly bundle: RiaDocument;
}
export interface RiaDocument {
  readonly identifier: { readonly system: string; readonly value: string };
  readonly entry: { readonly resource: Record<string, unknown> }[];
}
export interface FakeRndsHit {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly clientFingerprint: string;
}
/**
 * `drop`: a RNDS grava e a conexão cai antes da resposta. `lost`: a conexão cai antes de a RNDS receber. A função roda com
 * o pedido em curso (o que alguém faz no CRM enquanto a RNDS não responde) e devolve o que acontece depois.
 */
export type FakeRndsBehavior = FakeRndsAnswer | (() => Promise<FakeRndsAnswer | undefined>);
type FakeRndsAnswer =
  'drop' | 'lost' | { readonly status: number; readonly body?: unknown; readonly headers?: Record<string, string> };

export interface FakeRnds {
  readonly tokenUrl: string;
  readonly servicesUrl: string;
  readonly caFile: string;
  readonly hits: FakeRndsHit[];
  readonly documents: FakeRndsDocument[];
  /** O que os próximos envios e exclusões fazem (vazio: aceita). */
  readonly plan: FakeRndsBehavior[];
  /** Pedidos de token com resposta própria (vazio: entrega um token novo). */
  readonly tokenPlan: { readonly status: number; readonly body?: unknown }[];
  /** Consultas com resposta própria (vazio: responde com o que está gravado). */
  readonly lookupPlan: FakeRndsBehavior[];
  /** Os tokens que ainda valem. Esvaziar simula o vencimento no servidor. */
  readonly tokens: Set<string>;
  /** Quantos registros valem para o identificador local. */
  valid(localId: string): FakeRndsDocument[];
  posts(): number;
  reset(): void;
  close(): Promise<void>;
}

/** Uma recusa no formato do `OperationOutcome` oficial, com o código da tabela `RNDSErros`. */
export const outcome = (code: string, diagnostics: string) => ({
  resourceType: 'OperationOutcome',
  issue: [{ severity: 'error', code: 'processing', details: { coding: [{ code }] }, diagnostics }],
});

export async function startFakeRnds(): Promise<FakeRnds> {
  const work = mkdtempSync(join(tmpdir(), 'sl-rnds-'));
  const tls = serverCertificate();
  const caFile = join(work, 'ca.pem');
  writeFileSync(caFile, tls.cert, 'utf8');

  const state = {
    hits: [] as FakeRndsHit[],
    documents: [] as FakeRndsDocument[],
    plan: [] as FakeRndsBehavior[],
    tokenPlan: [] as { status: number; body?: unknown }[],
    lookupPlan: [] as FakeRndsBehavior[],
    tokens: new Set<string>(),
  };
  let issued = 0;

  const server: Server = createServer(
    { key: tls.key, cert: tls.cert, requestCert: true, rejectUnauthorized: false },
    (req, res) => {
      const socket = req.socket as TLSSocket;
      const peer = socket.getPeerCertificate();
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      const respond = async (): Promise<void> => {
        const url = new URL(req.url!, 'https://local.invalid');
        const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
          res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
          res.end(body === undefined ? '' : JSON.stringify(body));
        };
        state.hits.push({
          method: req.method!,
          path: `${url.pathname}${url.search}`,
          headers: req.headers,
          clientFingerprint: peer.raw ? createHash('sha256').update(peer.raw).digest('hex') : '',
        });
        if (!peer.raw) return send(401, outcome('ERR882', 'Certificado ausente'));

        if (url.pathname === '/token') {
          const planned = state.tokenPlan.shift();
          if (planned) return send(planned.status, planned.body);
          issued += 1;
          const token = `token-ficticio-${String(issued)}`;
          state.tokens.add(token);
          // Como no guia oficial: o prazo vem em milissegundos.
          return send(200, { access_token: token, token_type: 'jwt', expires_in: 1_800_000, scope: 'read write' });
        }
        const token = String(req.headers['x-authorization-server'] ?? '').replace(/^Bearer /, '');
        if (!state.tokens.has(token)) return send(401, outcome('ERR883', 'Token expirado'));
        if (url.pathname === '/api/fhir/r4/metadata') return send(200, { resourceType: 'CapabilityStatement' });

        if (req.method === 'GET' && url.pathname === '/api/identifier') {
          const step = state.lookupPlan.shift();
          const planned = typeof step === 'function' ? await step() : step;
          if (planned === 'drop' || planned === 'lost') return void req.socket.destroy();
          if (planned) return send(planned.status, planned.body, planned.headers);
          const rows = state.documents.filter((d) => d.localId === url.searchParams.get('value'));
          return send(
            200,
            rows.map((d) => ({
              id: d.id,
              cns: d.cns,
              date: '2026-12-22T12:00:00-03:00',
              status: d.status,
              relatesTo: d.replaces
                ? [{ code: 'replaces', targetReference: { type: 'Composition', id: d.replaces } }]
                : [],
            })),
          );
        }

        const step = state.plan.shift();
        const planned = typeof step === 'function' ? await step() : step;
        if (planned === 'lost') return void req.socket.destroy();
        if (planned && planned !== 'drop') return send(planned.status, planned.body, planned.headers);

        if (req.method === 'DELETE') {
          const id = url.pathname.split('/').at(-1);
          const found = state.documents.find((d) => d.id === id);
          if (!found) return send(404, outcome('ERR827', 'Registro inexistente'));
          // Como na nota técnica da exclusão: o que já foi excluído responde 410.
          if (found.status !== 'final') return send(410);
          found.status = 'entered-in-error';
          if (planned === 'drop') return void req.socket.destroy();
          return send(204);
        }

        const bundle = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RiaDocument;
        const composition = bundle.entry[0]!.resource as {
          relatesTo?: { targetReference: { reference: string } }[];
          subject: { identifier: { value: string } };
        };
        const target = composition.relatesTo?.[0]?.targetReference.reference.split('/').at(-1) ?? null;
        const localId = bundle.identifier.value;
        const current = state.documents.filter((d) => d.localId === localId && d.status === 'final');
        if (!target && current.length > 0) return send(422, outcome('ERR866', 'Registro já existe'));
        if (target) {
          const old = current.find((d) => d.id === target);
          if (!old || old.replaces) return send(422, outcome('ERR870', 'Substituição não permitida'));
          old.status = 'entered-in-error';
        }
        const person = composition.subject.identifier.value;
        const document: FakeRndsDocument = {
          id: `RNDS-FICTICIO-${String(state.documents.length + 1)}`,
          localId,
          cns: person.length === 15 ? person : null,
          status: 'final',
          replaces: target,
          bundle,
        };
        state.documents.push(document);
        if (planned === 'drop') return void req.socket.destroy();
        const location = `/api/fhir/r4/Bundle/${document.id}`;
        return send(201, undefined, { Location: location, 'Content-Location': location });
      };
      req.on('end', () => void respond());
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `https://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  return {
    ...state,
    tokenUrl: `${base}/token`,
    servicesUrl: `${base}/api`,
    caFile,
    valid: (localId) => state.documents.filter((d) => d.localId === localId && d.status === 'final'),
    posts: () => state.hits.filter((h) => h.method === 'POST').length,
    reset: () => {
      for (const list of [state.hits, state.documents, state.plan, state.tokenPlan, state.lookupPlan]) list.length = 0;
      state.tokens.clear();
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          rmSync(work, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}
