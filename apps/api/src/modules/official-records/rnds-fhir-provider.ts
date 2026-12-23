import { isValidCns } from '@sl/contracts';
import type { ClockService } from '../../core/clock/clock.service.js';
import { buildRiaBundle, localIdSystem, riaContent } from './ria-bundle.js';
import { validateRiaBundle } from './ria-profile.js';
import type { RndsChannelService, RndsOpenChannel } from './rnds-channel.service.js';
import { type RndsEndpoints, rndsEndpoints } from './rnds-endpoints.js';
import {
  classifyRndsError,
  officialCodes,
  RNDS_ACCESS_CODES,
  RNDS_DUPLICATE_CODE,
  RNDS_NOT_FOUND,
} from './rnds-errors.js';
import { retryAfterMs, rndsRequest, type RndsResponse } from './rnds-http.js';
import type { RndsProvider, RndsResult, RndsSession, RndsSubmission } from './rnds-provider.js';

type Failure = Extract<RndsResult, { ok: false }>;
/** A unidade ficou sem acesso no meio: o pedido não chegou a sair. */
interface Denied {
  readonly denied: string;
}

const idPattern = /^[a-zA-Z0-9.-]{1,64}$/;
/** Margem antes do vencimento informado pela RNDS. */
const TOKEN_MARGIN_MS = 60_000;
const TOKEN_MAX_MS = 30 * 60_000;

const uncertain = (extra: Partial<Failure> = {}): Failure => ({
  ok: false,
  outcome: 'uncertain',
  code: 'RNDS-CONFERIR',
  ...extra,
});
const absent = (gone = false): Failure => ({
  ok: false,
  outcome: 'absent',
  code: 'RNDS-NAO-LOCALIZADO',
  ...(gone ? { gone } : {}),
});

/** O identificador da RNDS no `Location`: nunca o número da versão, o nome do recurso ou outro cabeçalho. */
export function rndsLocationId(location: string | string[] | undefined): string | null {
  if (!location || typeof location !== 'string') return null;
  try {
    const url = new URL(location, 'https://local.invalid/');
    if (url.search || url.hash || url.username || url.password || !['http:', 'https:'].includes(url.protocol))
      return null;
    return (
      /\/(?:Bundle|Composition)\/([a-zA-Z0-9.-]{1,64})(?:\/_history\/[a-zA-Z0-9.-]{1,64})?\/?$/.exec(
        url.pathname,
      )?.[1] ?? null
    );
  } catch {
    return null;
  }
}

/**
 * Validade do token. O guia oficial devolve `expires_in: 1800000` (30 minutos em milissegundos), e o padrão OAuth usa
 * segundos: acima de um dia só pode ser milissegundo. Nunca passa de 30 minutos.
 */
export function tokenLifetimeMs(expiresIn: unknown): number {
  const value = Number(expiresIn);
  if (!Number.isFinite(value) || value <= 0) return TOKEN_MAX_MS - TOKEN_MARGIN_MS;
  const ms = value > 86_400 ? value : value * 1000;
  return Math.max(0, Math.min(ms, TOKEN_MAX_MS) - TOKEN_MARGIN_MS);
}

interface IdentifierRow {
  readonly id: string;
  readonly cns: string | null;
  readonly status: string;
  readonly replaces: readonly string[];
}

function identifierRows(body: string): IdentifierRow[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const rows: IdentifierRow[] = [];
  for (const item of raw as Record<string, unknown>[]) {
    if (typeof item?.id !== 'string' || !idPattern.test(item.id) || typeof item.status !== 'string') return null;
    const relates = Array.isArray(item.relatesTo) ? (item.relatesTo as Record<string, unknown>[]) : [];
    rows.push({
      id: item.id,
      cns: typeof item.cns === 'string' ? item.cns : null,
      status: item.status,
      replaces: relates.map((r) => {
        const target = r.targetReference as { id?: unknown; reference?: unknown } | undefined;
        const id = target?.id ?? (typeof target?.reference === 'string' ? target.reference.split('/').at(-1) : null);
        return typeof id === 'string' ? id : '';
      }),
    });
  }
  return rows;
}

export interface RndsFhirOptions {
  readonly tokenUrl?: string | undefined;
  readonly servicesUrl?: string | undefined;
  /** AC extra para conferir o servidor (PEM). */
  readonly extraCaPem?: string | null;
}

/**
 * O transmissor oficial do RIA-R (ADR-0066), pelo guia da RNDS (https://fhir.saude.gov.br/ria/pt-BR/integracao.html):
 * token no serviço de autenticação com o certificado do estabelecimento (TLS mútuo), envio, substituição e exclusão em
 * `/fhir/r4/Bundle` e consulta pelo identificador local em `/identifier`. Cada unidade entra com a própria credencial.
 *
 * O que decide o resultado: 201 com o identificador da RNDS confirma; resposta que não prova nada (rede, tempo, 5xx) vira
 * consulta pelo identificador local, nunca outro envio.
 */
export class FhirRndsProvider implements RndsProvider {
  readonly name = 'fhir' as const;
  private readonly tokens = new Map<string, { value: string; until: number }>();

  constructor(
    private readonly channels: RndsChannelService,
    private readonly clock: ClockService,
    private readonly options: RndsFhirOptions = {},
  ) {
    // Endereço inválido falha na subida, não na primeira dose.
    rndsEndpoints('homologation', 'AL', options);
  }

  get environment() {
    return this.channels.environment;
  }

  async open(tenantId: string, unitId: string): Promise<RndsSession | null> {
    const channel = await this.channels.open(tenantId, unitId);
    if (!channel) return null;
    const failure = await this.connect(channel, false);
    if (failure) return null;
    return { submit: (input) => this.submit(channel, input) };
  }

  async test(tenantId: string, unitId: string): Promise<{ ok: boolean; code: string } | null> {
    const channel = await this.channels.open(tenantId, unitId, true);
    if (!channel) return null;
    this.tokens.delete(this.tokenKey(channel));
    const failure = await this.connect(channel, true);
    return failure ? { ok: false, code: failure } : { ok: true, code: 'OK' };
  }

  // ---------------------------------------------------------------- acesso

  private endpoints(channel: RndsOpenChannel): RndsEndpoints {
    return rndsEndpoints(channel.environment, channel.uf, this.options);
  }

  private tokenKey(c: RndsOpenChannel): string {
    return [c.tenantId, c.unitId, c.environment, c.requesterId, c.certificateId].join(':');
  }

  /** Garante um token válido. Devolve o código da falha, já guardado para a tela, ou `null`. */
  private async connect(channel: RndsOpenChannel, describe: boolean): Promise<string | null> {
    const key = this.tokenKey(channel);
    if ((this.tokens.get(key)?.until ?? 0) > this.clock.now().getTime()) return null;
    let code: string | null = null;
    try {
      const { tokenUrl, servicesUrl } = this.endpoints(channel);
      const common = { tls: channel.tls, extraCaPem: this.options.extraCaPem ?? null };
      const res = await rndsRequest(tokenUrl, common);
      const data = res.status === 200 ? (JSON.parse(res.body) as Record<string, unknown>) : null;
      if (typeof data?.access_token === 'string' && data.access_token) {
        const until = this.clock.now().getTime() + tokenLifetimeMs(data.expires_in);
        this.tokens.set(key, { value: data.access_token, until });
        if (describe) {
          const metadata = await rndsRequest(`${servicesUrl}/fhir/r4/metadata`, {
            ...common,
            headers: { 'X-Authorization-Server': `Bearer ${data.access_token}` },
          });
          if (metadata.status !== 200) code = classifyRndsError(metadata.status, metadata.body).code;
        }
      } else code = classifyRndsError(res.status, res.body).code;
    } catch {
      code = 'RNDS-INDISPONIVEL';
    }
    // Só há dois motivos para a tela: o acesso recusado, que alguém resolve, e a RNDS fora do ar, que se resolve sozinha.
    if (code !== null) {
      code = code === 'RNDS-INDISPONIVEL' ? code : 'RNDS-ACESSO';
      this.tokens.delete(key);
    }
    await this.channels.recordConnection(channel.tenantId, channel.unitId, code === null, code ?? 'OK');
    return code;
  }

  // ---------------------------------------------------------------- envio

  private async submit(channel: RndsOpenChannel, input: RndsSubmission): Promise<RndsResult> {
    const now = this.clock.now();
    const { record } = input;
    // A unidade pode ter mudado entre abrir o canal e montar o registro: a credencial só serve ao CNES dela.
    if (input.tenantId !== channel.tenantId || input.unitId !== channel.unitId || record.cnes !== channel.cnes)
      return { ok: false, outcome: 'channel', code: 'RNDS-ACESSO' };

    const professional = record.professionalCns;
    if (!professional || !isValidCns(professional)) {
      if (input.reconcileOnly) return uncertain();
      return this.refuse('RNDS-FALTA', { missing: ['professional_cns'], local: true });
    }
    if (input.reconcileOnly)
      return this.lookup(channel, input, professional, input.sentRequesterId ?? channel.requesterId);

    const { servicesUrl } = this.endpoints(channel);
    const bundleUrl = `${servicesUrl}/fhir/r4/Bundle`;
    if (input.kind === 'cancel') {
      if (!input.registeredId || !idPattern.test(input.registeredId))
        return this.refuse('RNDS-SEM-REGISTRO', { local: true });
      return this.operate(channel, input, professional, {
        url: `${bundleUrl}/${input.registeredId}`,
        method: 'DELETE',
      });
    }
    if (input.kind === 'replace' && (!input.registeredId || !idPattern.test(input.registeredId)))
      return this.refuse('RNDS-SEM-REGISTRO', { local: true });

    const built = buildRiaBundle(
      { ...record, requesterId: channel.requesterId, generatedAt: now },
      input.kind === 'replace' ? input.registeredId : null,
    );
    if (!built.ok) {
      const onlyContext = built.missing.every((m) => m === 'leprosy_contact');
      return this.refuse(onlyContext ? 'RNDS-CONTEXTO' : 'RNDS-FALTA', { missing: built.missing, local: true });
    }
    if (validateRiaBundle(built.bundle).length > 0) return this.refuse('RNDS-PERFIL', { local: true });
    return this.operate(channel, input, professional, { url: bundleUrl, method: 'POST', bundle: built.bundle });
  }

  private refuse(code: string, extra: Partial<Failure> = {}): Failure {
    return { ok: false, outcome: 'rejected', code, ...extra };
  }

  private async operate(
    channel: RndsOpenChannel,
    input: RndsSubmission,
    professional: string,
    request: { url: string; method: 'POST' | 'DELETE'; bundle?: Record<string, unknown> },
  ): Promise<RndsResult> {
    // A última conferência, com o que vai sair já guardado: a dúvida, se houver, é sobre este documento.
    if (!(await input.sending({ requesterId: channel.requesterId, bundle: request.bundle ?? null })))
      return { ok: false, outcome: 'transient', code: 'RNDS-FALHA', local: true };
    const requesterId =
      request.method === 'POST' ? channel.requesterId : (input.sentRequesterId ?? channel.requesterId);
    let res: RndsResponse | Denied;
    try {
      res = await this.authorized(channel, professional, request.url, {
        method: request.method,
        ...(request.bundle ? { body: JSON.stringify(request.bundle) } : {}),
      });
    } catch {
      return this.verify(channel, input, professional, requesterId);
    }
    if ('denied' in res) return { ok: false, outcome: 'channel', code: res.denied };

    const environment = channel.environment;
    // 410: a RNDS responde assim ao que já foi excluído (Nota Técnica 9/2021-CGISD/DATASUS, item 4).
    if (request.method === 'DELETE' && res.status === 204)
      return { ok: true, environment, externalId: input.registeredId! };
    // O 410 fala só deste identificador: substituído por uma retificação em dúvida, outro registro ainda pode valer.
    if (request.method === 'DELETE' && res.status === 410)
      return this.verify(channel, input, professional, requesterId);
    if (request.method === 'POST' && res.status === 201) {
      const id = rndsLocationId(res.headers.location);
      const other = rndsLocationId(res.headers['content-location']);
      const externalId = id ?? other;
      if (externalId && (!id || !other || id === other)) return { ok: true, environment, externalId };
      return this.verify(channel, input, professional, requesterId);
    }

    const { code, official } = classifyRndsError(res.status, res.body);
    const detail = {
      official,
      httpStatus: res.status,
      retryAfterMs: retryAfterMs(res.headers['retry-after'], this.clock.now()),
    };
    if (RNDS_ACCESS_CODES.includes(code) && official) return this.denied(channel, code, detail);
    // Só o limite de pedidos garante que nada foi gravado: o serviço recusa antes de ler. Tempo esgotado, serviço fechado
    // e dependência fora do ar podem ter vindo depois da gravação.
    if (res.status === 429) return { ok: false, outcome: 'transient', code: 'RNDS-INDISPONIVEL', ...detail };
    const unproven =
      res.status < 400 ||
      code === 'RNDS-INDISPONIVEL' ||
      res.status === 409 ||
      (request.method === 'DELETE' && res.status === 404);
    // Se a RNDS pediu um prazo, a consulta também espera por ele.
    if (unproven)
      return detail.retryAfterMs ? uncertain(detail) : this.verify(channel, input, professional, requesterId);
    // "Já existe", "já foi substituído" e "não pode ser excluído": pode ser o nosso próprio pedido, já atendido.
    if ([RNDS_DUPLICATE_CODE, 'RNDS-SUBSTITUICAO', 'RNDS-EXCLUSAO'].includes(code)) {
      const found = await this.verify(channel, input, professional, requesterId);
      if (found.ok || found.outcome === 'uncertain') return found;
    }
    return this.refuse(code, detail);
  }

  /** A consulta depois de um envio sem prova: perder o acesso no meio não apaga a dúvida. */
  private async verify(
    channel: RndsOpenChannel,
    input: RndsSubmission,
    professional: string,
    requesterId: string,
  ): Promise<RndsResult> {
    const found = await this.lookup(channel, input, professional, requesterId);
    return !found.ok && found.outcome === 'channel' ? uncertain() : found;
  }

  /** O acesso recusado depois de entrar: a tela mostra a unidade parada, e a fila espera antes de tentar outra dose. */
  private async denied(channel: RndsOpenChannel, code: string, detail: Partial<Failure> = {}): Promise<Failure> {
    this.tokens.delete(this.tokenKey(channel));
    await this.channels.recordConnection(channel.tenantId, channel.unitId, false, 'RNDS-ACESSO');
    return { ok: false, outcome: 'channel', code, ...detail };
  }

  /** Um pedido com o token da unidade. O 401 renova o token uma vez; na segunda, o acesso foi recusado. */
  private async authorized(
    channel: RndsOpenChannel,
    professional: string,
    url: string,
    options: { method?: 'GET' | 'POST' | 'DELETE'; body?: string } = {},
  ): Promise<RndsResponse | Denied> {
    const key = this.tokenKey(channel);
    for (let round = 0; round < 2; round += 1) {
      const failure = await this.connect(channel, false);
      if (failure) return { denied: failure };
      const res = await rndsRequest(url, {
        ...options,
        tls: channel.tls,
        extraCaPem: this.options.extraCaPem ?? null,
        headers: {
          ...(options.body === undefined ? {} : { 'Content-Type': 'application/fhir+json' }),
          'X-Authorization-Server': `Bearer ${this.tokens.get(key)!.value}`,
          Authorization: professional,
        },
      });
      // Um 401 com o motivo no profissional ou na unidade não é token vencido.
      if (res.status !== 401 || !RNDS_ACCESS_CODES.includes(classifyRndsError(401, res.body).code)) return res;
      this.tokens.delete(key);
    }
    return { denied: (await this.denied(channel, 'RNDS-ACESSO')).code };
  }

  /** Consulta pelo identificador local. Só um resultado inequívoco confirma; só uma ausência declarada diz que não existe. */
  private async lookup(
    channel: RndsOpenChannel,
    input: RndsSubmission,
    professional: string,
    requesterId: string,
  ): Promise<RndsResult> {
    const gone = input.kind === 'cancel';
    const url = new URL(`${this.endpoints(channel).servicesUrl}/identifier`);
    url.searchParams.set('system', localIdSystem(requesterId));
    url.searchParams.set('value', input.record.localId);
    url.searchParams.set('docType', 'RIA');
    let res: RndsResponse | Denied;
    try {
      res = await this.authorized(channel, professional, url.toString());
    } catch {
      return uncertain();
    }
    if ('denied' in res) return { ok: false, outcome: 'channel', code: res.denied };
    if (res.status === 404 && officialCodes(res.body).some((c) => RNDS_NOT_FOUND.includes(c))) return absent(gone);
    const rows = res.status === 200 ? identifierRows(res.body) : null;
    if (!rows) {
      const { code, official } = classifyRndsError(res.status, res.body);
      const detail = {
        httpStatus: res.status,
        retryAfterMs: retryAfterMs(res.headers['retry-after'], this.clock.now()),
      };
      return RNDS_ACCESS_CODES.includes(code) && official
        ? this.denied(channel, code, { ...detail, official })
        : uncertain(detail);
    }
    if (rows.length === 0) return absent(gone);

    // Mesmo identificador com outra pessoa: nunca vincula sozinho.
    const person = riaContent(input.record).person;
    const known = input.record.patient.cns ?? (person?.length === 15 ? person : null);
    // O registro que esta retificação substitui, ou que esta exclusão apaga, já é nosso: pode ter saído com o CNS errado.
    const strange = input.kind === 'cancel' ? [] : rows.filter((r) => r.id !== input.registeredId);
    if (known && strange.some((r) => r.cns !== null && r.cns !== known)) return this.refuse(RNDS_DUPLICATE_CODE);

    // O que já foi substituído por outra linha não é o registro em vigor, seja qual for a situação que a RNDS mostre nele.
    const replaced = new Set(rows.flatMap((r) => r.replaces));
    const finals = rows.filter((r) => r.status === 'final' && !replaced.has(r.id));
    const confirm = (externalId: string): RndsResult => ({
      ok: true,
      environment: channel.environment,
      externalId,
    });
    if (input.kind === 'cancel') {
      const target = rows.find((r) => r.id === input.registeredId);
      if (target?.status === 'entered-in-error' && finals.length === 0) return confirm(target.id);
      return target?.status === 'final' ? absent() : uncertain();
    }
    if (finals.length !== 1) return uncertain();
    const current = finals[0]!;
    if (input.kind === 'register') return current.replaces.length === 0 ? confirm(current.id) : uncertain();
    if (current.id === input.registeredId) return absent();
    return current.replaces.includes(input.registeredId ?? '') ? confirm(current.id) : uncertain();
  }
}
