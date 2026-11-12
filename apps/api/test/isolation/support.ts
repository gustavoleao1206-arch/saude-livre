import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { type MembershipInput, type PermissionCode, type ProblemCode, problemCodeInfo } from '@sl/contracts';
import type request from 'supertest';
import { type SystemRoleKey, syncSystemRoles } from '../../src/core/access/system-roles.js';
import { hashPassword } from '../../src/core/auth/passwords.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectStatus, nextIp, type SendOptions, signIn, TestBrowser, type TestApp } from '../support/auth-app.js';
import { cnpjFrom } from '../support/admin.js';
import { TENANT_TABLES, type TenantTable } from '../support/db.js';

/**
 * Apoio da suíte de isolamento (M01 3.6). Escrita por um autor independente da API: usa só a API
 * HTTP, o banco (papel de migração, para conferir o que foi gravado) e os helpers genéricos de
 * teste (navegador, login, rede de demonstração). As regras esperadas vêm do M01, não do código.
 */

export type Metodo = 'get' | 'post' | 'put' | 'patch' | 'delete';
export const METODOS: readonly Metodo[] = ['get', 'post', 'put', 'patch', 'delete'];
export const API_PREFIX = '/api/v1';

/**
 * Navegador de teste que sai de um IP novo a cada requisição. A suíte faz centenas de requisições
 * por usuário em poucos segundos; sem isso, o limite global por IP (300/min) e o de autenticação
 * (20/min) responderiam 429 e mascarariam o que está sendo testado. Os limites por e-mail e por
 * sessão continuam valendo.
 */
export class Navegador extends TestBrowser {
  /** Todos os navegadores da suíte (para conferir, no fim, que nenhuma resposta vazou campo interno). */
  static readonly todos: Navegador[] = [];

  constructor(...args: ConstructorParameters<typeof TestBrowser>) {
    super(...args);
    Navegador.todos.push(this);
  }

  override send(method: Metodo, path: string, body?: object, options: SendOptions = {}): Promise<request.Response> {
    return super.send(method, path, body, { ...options, headers: { 'X-Forwarded-For': nextIp(), ...options.headers } });
  }
}

/** Login completo (troca da senha provisória e cadastro do MFA quando pedidos). */
export async function entrar(
  t: TestApp,
  email: string,
  password: string,
  newPassword?: string,
  secret?: string,
): Promise<Navegador> {
  return (await entrarComMfa(t, email, password, { newPassword, secret })).nav;
}

/**
 * Login completo que devolve também o segredo TOTP (o cadastrado agora ou o informado). Com MFA,
 * marca "lembrar este dispositivo": cada login sem o cookie cria um dispositivo confiável novo.
 */
export async function entrarComMfa(
  t: TestApp,
  email: string,
  password: string,
  opcoes: { newPassword?: string; secret?: string } = {},
): Promise<{ nav: Navegador; segredo: string | undefined }> {
  const nav = new Navegador(t);
  const { secret } = await signIn(nav, t.clock, { email, password, ...opcoes, rememberDevice: true });
  return { nav, segredo: secret };
}

let sequencia = 0;
/** Senha definitiva fictícia, única por chamada (passa na política: ≥ 12, fora da lista comum). */
export const novaSenha = (): string => `Cajueiro florido em Pajuçara ${++sequencia} de 2027`;
/** E-mail fictício único (domínio reservado `.test`). */
export const novoEmail = (prefixo: string): string =>
  `${prefixo}.${++sequencia}.${randomBytes(3).toString('hex')}@isolamento.test`;

export interface Cadastrado {
  readonly id: string;
  readonly email: string;
  readonly nome: string;
  readonly temporaria: string;
}

/** `POST /users` pelo operador (espera 201). */
export async function cadastrar(
  operador: Navegador,
  memberships: MembershipInput[],
  nome = `Pessoa Isolamento ${++sequencia}`,
): Promise<Cadastrado> {
  const email = novoEmail('pessoa');
  const res = await operador.post('/users', { name: nome, email, memberships });
  expectStatus(res, 201);
  const body = res.body as { user: { id: string }; credentials: { temporaryPassword: string } };
  return { id: body.user.id, email, nome, temporaria: body.credentials.temporaryPassword };
}

/** Cadastra pela API e entra com a senha provisória (troca a senha e cadastra o MFA se o papel exigir). */
export async function cadastrarEEntrar(
  t: TestApp,
  operador: Navegador,
  memberships: MembershipInput[],
  nome?: string,
): Promise<Cadastrado & { nav: Navegador; senha: string; segredo?: string }> {
  const usuario = await cadastrar(operador, memberships, nome);
  const senha = novaSenha();
  const nav = new Navegador(t);
  const { secret } = await signIn(nav, t.clock, {
    email: usuario.email,
    password: usuario.temporaria,
    newPassword: senha,
  });
  return { ...usuario, nav, senha, segredo: secret };
}

/** `POST /roles` pelo administrador (espera 201). */
export async function criarPapel(
  admin: Navegador,
  name: string,
  scope: 'network' | 'unit',
  permissions: PermissionCode[],
): Promise<string> {
  const res = await admin.post('/roles', { name, scope, permissions });
  expectStatus(res, 201);
  return (res.body as { id: string }).id;
}

/**
 * Papel de UNIDADE com permissões só de rede, gravado contornando a trava do banco
 * (`role_permissions_scope_guard`) dentro de uma única transação do dono das tabelas: simula um
 * dado legado/corrompido para provar que a regra 3.6.1 também vale na API (segunda barreira).
 */
export async function papelDeUnidadeComPermissoesDeRede(
  owner: PrismaClient,
  tenantId: string,
  name: string,
  permissions: readonly string[],
): Promise<string> {
  return runInTenantTransaction(owner, { tenantId }, async (tx) => {
    await tx.$executeRawUnsafe('ALTER TABLE role_permissions DISABLE TRIGGER role_permissions_scope_guard');
    const role = await tx.role.create({ data: { tenantId, name, scope: 'unit' }, select: { id: true } });
    await tx.rolePermission.createMany({
      data: permissions.map((permissionCode) => ({ tenantId, roleId: role.id, permissionCode })),
    });
    await tx.$executeRawUnsafe('ALTER TABLE role_permissions ENABLE TRIGGER role_permissions_scope_guard');
    return role.id;
  });
}

// ------------------------------------------------------------------ rotas (OpenAPI e Express)

const OPENAPI_FILE = new URL('../../../../packages/contracts/openapi/openapi.json', import.meta.url);

export interface DocumentoOpenApi {
  readonly paths: Record<string, object>;
}

export const lerOpenApi = (): DocumentoOpenApi => JSON.parse(readFileSync(OPENAPI_FILE, 'utf8')) as DocumentoOpenApi;

/** Operações do documento como `MÉTODO /caminho` (sem o prefixo `/api/v1`), em ordem. */
export function operacoesDoDocumento(document: DocumentoOpenApi): string[] {
  return Object.entries(document.paths)
    .flatMap(([path, item]) =>
      Object.keys(item)
        .filter((key) => (METODOS as readonly string[]).includes(key))
        .map(
          (method) => `${method.toUpperCase()} ${path.startsWith(API_PREFIX) ? path.slice(API_PREFIX.length) : path}`,
        ),
    )
    .sort();
}

interface Camada {
  readonly route?: { readonly path?: unknown; readonly methods?: Record<string, boolean> };
}

/**
 * Rotas efetivamente registradas no Express (o que a aplicação responde), no formato do OpenAPI.
 * Pega rota que exista sem documentação (ex.: `@ApiExcludeEndpoint`).
 */
export function operacoesDoExpress(app: NestExpressApplication): string[] {
  const instance = app.getHttpAdapter().getInstance() as { router?: { stack?: Camada[] } };
  const stack = instance.router?.stack ?? [];
  return stack
    .flatMap((layer) => {
      const path = layer.route?.path;
      if (typeof path !== 'string') return [];
      const openapiPath = path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
      return Object.keys(layer.route?.methods ?? {})
        .filter((method) => (METODOS as readonly string[]).includes(method))
        .map(
          (method) =>
            `${method.toUpperCase()} ${openapiPath.startsWith(API_PREFIX) ? openapiPath.slice(API_PREFIX.length) : openapiPath}`,
        );
    })
    .sort();
}

// ------------------------------------------------------------------ verificação acumulada

type Resposta = request.Response;
const corpo = (res: Resposta) => res.body as { code?: string; title?: string; errors?: { path: string }[] };

/**
 * Acumula as falhas de uma varredura (todas as rotas × todos os casos) para o relatório mostrar
 * TODAS as rotas que falham, e não só a primeira.
 */
export class Verificador {
  readonly falhas: string[] = [];
  /** Prefixo das mensagens (ex.: a operação ou o sentido do acesso cruzado). */
  prefixo = '';
  /** Quantas conferências rodaram (um teste verde precisa ter conferido alguma coisa). */
  verificacoes = 0;

  falha(contexto: string, detalhe: string): void {
    this.falhas.push(`${this.prefixo}${contexto}: ${detalhe}`);
  }

  /** Erro do catálogo: status do `PROBLEM_CODES`, `code`, `title` e `application/problem+json`. */
  problema(contexto: string, res: Resposta, code: ProblemCode, campo?: string): boolean {
    this.verificacoes += 1;
    const status = problemCodeInfo(code).status;
    const body = corpo(res);
    if (res.status !== status || body?.code !== code) {
      this.falha(
        contexto,
        `esperado ${status} ${code}, recebido ${res.status} ${body?.code ?? JSON.stringify(res.body)}`,
      );
      return false;
    }
    const type = String(res.headers['content-type']);
    if (!type.startsWith('application/problem+json')) this.falha(contexto, `Content-Type ${type}`);
    if (body.title !== problemCodeInfo(code).message) this.falha(contexto, `title fora do catálogo: ${body.title}`);
    if (campo !== undefined && !body.errors?.some((e) => e.path === campo)) {
      this.falha(contexto, `erro sem o campo ${campo}: ${JSON.stringify(body.errors)}`);
    }
    return true;
  }

  status(contexto: string, res: Resposta, esperado: number | readonly number[]): boolean {
    this.verificacoes += 1;
    const lista = typeof esperado === 'number' ? [esperado] : esperado;
    if (lista.includes(res.status)) return true;
    this.falha(contexto, `esperado ${lista.join(' ou ')}, recebido ${res.status} ${JSON.stringify(res.body)}`);
    return false;
  }

  igual(contexto: string, recebido: unknown, esperado: unknown): boolean {
    this.verificacoes += 1;
    if (isDeepStrictEqual(recebido, esperado)) return true;
    this.falha(contexto, `${JSON.stringify(recebido)} ≠ ${JSON.stringify(esperado)}`);
    return false;
  }

  verdade(contexto: string, condicao: boolean, detalhe = 'condição falsa'): boolean {
    this.verificacoes += 1;
    if (!condicao) this.falha(contexto, detalhe);
    return condicao;
  }

  /**
   * Registro de outro tenant (ou fora do alcance) responde EXATAMENTE como um id que não existe:
   * 404 `resource.not_found`, mesmo corpo, mesmo tipo — nada revela que o registro existe.
   */
  indistinguivel(
    contexto: string,
    alvo: Resposta,
    inexistente: Resposta,
    code: ProblemCode = 'resource.not_found',
  ): void {
    this.problema(`${contexto} (registro real)`, alvo, code);
    this.mesmaResposta(contexto, alvo, inexistente);
  }

  /** Duas respostas idênticas (status, tipo e corpo). */
  mesmaResposta(contexto: string, a: Resposta, b: Resposta): void {
    this.igual(`${contexto} (status igual ao de um id inexistente)`, a.status, b.status);
    this.igual(`${contexto} (corpo igual ao de um id inexistente)`, a.body, b.body);
    this.igual(
      `${contexto} (Content-Type igual ao de um id inexistente)`,
      a.headers['content-type'],
      b.headers['content-type'],
    );
  }
}

/**
 * M01 3.4: nenhuma resposta traz hash de senha, segredo TOTP cifrado, hash de token ou de código
 * de recuperação (nem pelo nome do campo, nem pelo valor PHC do argon2). Contadores de falha
 * gravados na auditoria (`changes.failedAttempts`, campo permitido em `AUDIT_CHANGE_FIELDS`) não
 * são segredo e ficam de fora.
 */
export function semSegredos(navegadores: readonly TestBrowser[]): string[] {
  const proibido =
    /\$argon2|passwordHash|password_hash|secretCiphertext|secret_ciphertext|tokenHash|token_hash|codeHash|code_hash/;
  return navegadores
    .flatMap((n) => n.responses)
    .filter(({ res }) => proibido.test(JSON.stringify(res.body ?? null)))
    .map(({ route, res }) => `${route}: ${JSON.stringify(res.body).slice(0, 200)}`);
}

interface OperacaoDocumentada {
  readonly parameters?: readonly { readonly in?: string; readonly name?: string }[];
  readonly responses?: Readonly<Record<string, { readonly description?: string }>>;
}

/** Operação `MÉTODO /caminho` (formato de `operacoesDoDocumento`) dentro do documento. */
export function operacaoNoDocumento(documento: DocumentoOpenApi, op: string): OperacaoDocumentada | undefined {
  const [metodo, caminho] = op.split(' ') as [string, string];
  return (documento.paths[`${API_PREFIX}${caminho}`] as Record<string, OperacaoDocumentada> | undefined)?.[
    metodo.toLowerCase()
  ];
}

/** A operação documenta o cabeçalho (nome sem diferenciar maiúsculas). */
export const documentaCabecalho = (operacao: OperacaoDocumentada | undefined, nome: string): boolean =>
  (operacao?.parameters ?? []).some((p) => p.in === 'header' && p.name?.toLowerCase() === nome.toLowerCase());

/**
 * Contrato × comportamento: todo `Problem` que a suíte recebeu precisa estar documentado na
 * operação, no mesmo status (o web trata erros pelo `code`; código fora do documento é contrato
 * incompleto). Respostas de rota inexistente (404 do roteador) ficam de fora.
 */
export function problemasNaoDocumentados(
  navegadores: readonly TestBrowser[],
  documento: DocumentoOpenApi,
): { verificadas: number; faltando: string[] } {
  const rotas = operacoesDoDocumento(documento).map((op) => {
    const [metodo, caminho] = op.split(' ') as [string, string];
    return {
      op,
      metodo,
      padrao: new RegExp(`^${caminho.replace(/\{[^}]+\}/g, '[^/?]+')}(\\?.*)?$`),
      respostas: operacaoNoDocumento(documento, op)?.responses ?? {},
    };
  });
  const faltando = new Set<string>();
  let verificadas = 0;
  for (const { route, res } of navegadores.flatMap((n) => n.responses)) {
    const code = (res.body as { code?: unknown } | null)?.code;
    if (res.status < 400 || typeof code !== 'string') continue;
    const [metodo, caminho = ''] = route.split(' ');
    const rota = rotas.find((r) => r.metodo === metodo && r.padrao.test(caminho));
    if (!rota) continue;
    verificadas += 1;
    if (!(rota.respostas[String(res.status)]?.description ?? '').includes(`\`${code}\``)) {
      faltando.add(`${rota.op}: ${res.status} ${code}`);
    }
  }
  return { verificadas, faltando: [...faltando].sort() };
}

/** Camadas de MIDDLEWARE globais (nestjs-pino, `forRoutes('*')`): aparecem no Express como rotas curinga. */
export const ehMiddlewareGlobal = (op: string): boolean =>
  /^(GET|POST|PUT|PATCH|DELETE) (\/api)?\{\/\*splat\}$/.test(op);

export const itens = (res: Resposta): { id: string; [key: string]: unknown }[] =>
  (res.body as { items?: { id: string; [key: string]: unknown }[] } | null)?.items ?? [];

export const idsDaLista = (res: Resposta): string[] => itens(res).map((item) => item.id);

export const rnd = (): string => randomUUID();

// ------------------------------------------------------------------ banco (conferência)

/** Colunas que mudam com qualquer requisição autenticada (renovação da sessão e do dispositivo). */
const VOLATEIS: Partial<Record<TenantTable, string[]>> = {
  sessions: ['last_seen_at', 'idle_expires_at', 'active_unit_id'],
  trusted_devices: ['last_used_at'],
};

/**
 * Fotografia de TODAS as linhas de um tenant, tabela a tabela (ordem estável). O filtro por
 * `tenant_id` é explícito: o papel de migração tem políticas de leitura globais em `users`,
 * `sessions` e `tenants` (funções de login, ADR-0008).
 */
export async function fotografia(
  owner: PrismaClient,
  tenantId: string,
  opcoes: { volateis?: boolean; semAuditoria?: boolean } = {},
): Promise<Record<string, unknown>> {
  return runInTenantTransaction(owner, { tenantId }, async (tx) => {
    const resultado: Record<string, unknown> = {};
    for (const tabela of TENANT_TABLES) {
      if (opcoes.semAuditoria && tabela === 'audit_events') continue;
      const remover = opcoes.volateis ? (VOLATEIS[tabela] ?? []) : [];
      const coluna = tabela === 'tenants' ? 'id' : 'tenant_id';
      const [linha] = await tx.$queryRawUnsafe<{ linhas: unknown }[]>(
        `SELECT coalesce(jsonb_agg((to_jsonb(t) - $1::text[]) ORDER BY (to_jsonb(t) - $1::text[])::text), '[]'::jsonb)
           AS linhas FROM ${tabela} AS t WHERE t.${coluna} = $2::uuid`,
        remover,
        tenantId,
      );
      resultado[tabela] = linha?.linhas;
    }
    return resultado;
  });
}

/** Ids de uma tabela do tenant. */
export async function idsDe(owner: PrismaClient, tenantId: string, tabela: TenantTable): Promise<Set<string>> {
  const rows = await runInTenantTransaction(owner, { tenantId }, (tx) =>
    tx.$queryRawUnsafe<{ id: string }[]>(`SELECT id::text AS id FROM ${tabela} WHERE tenant_id = $1::uuid`, tenantId),
  );
  return new Set(rows.map((r) => r.id));
}

/** Usuários com algum vínculo numa das unidades (o que um gerente dessas unidades pode ver, 3.6.6). */
export async function usuariosComVinculoEm(
  owner: PrismaClient,
  tenantId: string,
  unidades: readonly string[],
): Promise<Set<string>> {
  const rows = await runInTenantTransaction(owner, { tenantId }, (tx) =>
    tx.membership.findMany({
      where: { tenantId, unitId: { in: [...unidades] } },
      select: { userId: true },
      distinct: ['userId'],
    }),
  );
  return new Set(rows.map((r) => r.userId));
}

/** Permissões (códigos crus do banco) dos vínculos do usuário: de rede e por unidade. */
export async function vinculosDe(
  owner: PrismaClient,
  tenantId: string,
  userId: string,
): Promise<{ rede: string[]; porUnidade: Map<string, string[]> }> {
  const memberships = await runInTenantTransaction(owner, { tenantId }, (tx) =>
    tx.membership.findMany({
      where: { tenantId, userId },
      select: { unitId: true, role: { select: { permissions: { select: { permissionCode: true } } } } },
    }),
  );
  const rede = new Set<string>();
  const porUnidade = new Map<string, string[]>();
  for (const m of memberships) {
    const codes = m.role.permissions.map((p) => p.permissionCode);
    if (m.unitId === null) codes.forEach((c) => rede.add(c));
    else porUnidade.set(m.unitId, [...(porUnidade.get(m.unitId) ?? []), ...codes]);
  }
  return { rede: [...rede], porUnidade };
}

/** Permissões de um papel (códigos crus). */
export async function permissoesDoPapel(owner: PrismaClient, tenantId: string, roleId: string): Promise<string[]> {
  const rows = await runInTenantTransaction(owner, { tenantId }, (tx) =>
    tx.rolePermission.findMany({ where: { tenantId, roleId }, select: { permissionCode: true } }),
  );
  return rows.map((r) => r.permissionCode).sort();
}

/** Administradores da rede ativos (2.4.3): `admin.users.manage` E `admin.roles.manage` de vínculo de rede. */
export async function administradoresAtivos(owner: PrismaClient, tenantId: string): Promise<string[]> {
  const rows = await runInTenantTransaction(
    owner,
    { tenantId },
    (tx) =>
      tx.$queryRaw<{ id: string }[]>`
      SELECT u.id::text AS id FROM users AS u
      WHERE u.tenant_id = ${tenantId}::uuid AND u.status = 'active'
        AND (SELECT count(DISTINCT rp.permission_code) FROM memberships AS m
             JOIN role_permissions AS rp ON rp.tenant_id = m.tenant_id AND rp.role_id = m.role_id
             WHERE m.tenant_id = u.tenant_id AND m.user_id = u.id AND m.unit_id IS NULL
               AND rp.permission_code IN ('admin.users.manage', 'admin.roles.manage')) = 2`,
  );
  return rows.map((r) => r.id).sort();
}

/** Dispositivo confiável existente e não revogado (vale como alvo de verdade para uma prova). */
export async function dispositivoVivo(owner: PrismaClient, tenantId: string, deviceId: string): Promise<boolean> {
  const device = await runInTenantTransaction(owner, { tenantId }, (tx) =>
    tx.trustedDevice.findFirst({ where: { tenantId, id: deviceId }, select: { revokedAt: true } }),
  );
  return device !== null && device.revokedAt === null;
}

/** Eventos `auth.access_denied` do tenant (para conferir que toda recusa foi auditada). */
export async function recusasAuditadas(owner: PrismaClient, tenantId: string): Promise<number> {
  return runInTenantTransaction(owner, { tenantId }, (tx) =>
    tx.auditEvent.count({ where: { tenantId, action: 'auth.access_denied' } }),
  );
}

// ------------------------------------------------------------------ segunda rede (tenant B)

export const SENHAS_B = { admin: 'Castanheira alta no Ver-o-Peso 9', caixa: 'Açaí com farinha na doca 31' } as const;
export const CNPJ_B = cnpjFrom('445566770001');

export interface RedeB {
  readonly tenantId: string;
  readonly legalEntityId: string;
  readonly cnpj: string;
  readonly razaoSocial: string;
  readonly unidades: { readonly BEL: string; readonly MAO: string };
  readonly papeis: Record<SystemRoleKey, string>;
  readonly admin: { readonly id: string; readonly email: string; readonly nome: string };
  readonly caixa: { readonly id: string; readonly email: string };
  readonly papelEmUso: { readonly id: string; readonly nome: string };
  readonly papelSemUso: string;
}

/**
 * Segunda rede no mesmo banco, montada direto no banco (o bootstrap só roda em banco vazio):
 * CNPJ, 2 unidades, os 7 papéis do sistema, um administrador da rede (senha definitiva; o MFA é
 * cadastrado no primeiro login), um caixa e dois papéis personalizados. Configurações de sessão
 * diferentes das da rede A (para provar que cada rede lê as suas).
 */
export async function criarRedeB(owner: PrismaClient): Promise<RedeB> {
  const [adminHash, caixaHash] = await Promise.all([hashPassword(SENHAS_B.admin), hashPassword(SENHAS_B.caixa)]);
  const [gerado] = await owner.$queryRaw<{ id: string }[]>`SELECT uuidv7()::text AS id`;
  const tenantId = gerado!.id;
  const sufixo = randomBytes(3).toString('hex');
  return runInTenantTransaction(owner, { tenantId }, async (tx) => {
    await tx.tenant.create({
      data: {
        id: tenantId,
        name: 'Rede Beta Fictícia',
        slug: `rede-beta-${sufixo}`,
        sessionIdleMinutes: 200,
        mfaReauthIdleHours: 6,
      },
    });
    const razaoSocial = 'Beta Imunizações Fictícias Ltda';
    const le = await tx.legalEntity.create({
      data: { tenantId, cnpj: CNPJ_B, corporateName: razaoSocial, tradeName: 'Beta Vacinas' },
    });
    const unidade = (name: string, code: string, city: string, uf: string, timezone: string) =>
      tx.unit.create({
        data: { tenantId, legalEntityId: le.id, name, code, city, uf, timezone },
        select: { id: true },
      });
    const bel = await unidade('Beta Belém - Nazaré', 'BEL-01', 'Belém', 'PA', 'America/Belem');
    const mao = await unidade('Beta Manaus - Centro', 'MAO-01', 'Manaus', 'AM', 'America/Manaus');
    await syncSystemRoles(tx, tenantId);
    const sistema = await tx.role.findMany({
      where: { tenantId, isSystem: true },
      select: { id: true, systemKey: true },
    });
    const papeis = Object.fromEntries(sistema.map((r) => [r.systemKey, r.id])) as Record<SystemRoleKey, string>;
    const admin = await tx.user.create({
      data: {
        tenantId,
        email: `admin.${sufixo}@rede-beta.test`,
        name: 'Bia Administradora Beta',
        passwordHash: adminHash,
        mustChangePassword: false,
      },
    });
    const caixa = await tx.user.create({
      data: {
        tenantId,
        email: `caixa.${sufixo}@rede-beta.test`,
        name: 'Caio Caixa Beta',
        passwordHash: caixaHash,
        mustChangePassword: false,
      },
    });
    const emUso = await tx.role.create({ data: { tenantId, name: 'Papel Beta em uso', scope: 'unit' } });
    const semUso = await tx.role.create({ data: { tenantId, name: 'Papel Beta sem uso', scope: 'unit' } });
    await tx.rolePermission.createMany({
      data: [
        { tenantId, roleId: emUso.id, permissionCode: 'dashboard.view' },
        { tenantId, roleId: semUso.id, permissionCode: 'dashboard.view' },
      ],
    });
    await tx.membership.createMany({
      data: [
        { tenantId, userId: admin.id, roleId: papeis.network_admin, unitId: null },
        { tenantId, userId: caixa.id, roleId: papeis.cashier, unitId: bel.id },
        { tenantId, userId: caixa.id, roleId: emUso.id, unitId: bel.id },
      ],
    });
    return {
      tenantId,
      legalEntityId: le.id,
      cnpj: CNPJ_B,
      razaoSocial,
      unidades: { BEL: bel.id, MAO: mao.id },
      papeis,
      admin: { id: admin.id, email: admin.email, nome: admin.name },
      caixa: { id: caixa.id, email: caixa.email },
      papelEmUso: { id: emUso.id, nome: emUso.name },
      papelSemUso: semUso.id,
    };
  });
}

/** Sessão ativa mais recente, dispositivo confiável e último evento de auditoria de um usuário/tenant. */
export async function rastrosDe(
  owner: PrismaClient,
  tenantId: string,
  userId: string,
): Promise<{ sessionId: string; trustedDeviceId: string; auditEventId: string }> {
  return runInTenantTransaction(owner, { tenantId }, async (tx) => {
    const session = await tx.session.findFirstOrThrow({
      where: { tenantId, userId, revokedAt: null, authStep: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    const device = await tx.trustedDevice.findFirstOrThrow({
      where: { tenantId, userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    const event = await tx.auditEvent.findFirstOrThrow({
      where: { tenantId },
      orderBy: { id: 'desc' },
      select: { id: true },
    });
    return { sessionId: session.id, trustedDeviceId: device.id, auditEventId: event.id };
  });
}
