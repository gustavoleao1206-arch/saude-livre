import { randomBytes, randomUUID } from 'node:crypto';
import {
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  type MembershipInput,
  NETWORK_ONLY_PERMISSION_CODES,
  UNIT_HEADER,
} from '@sl/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../../src/bootstrap.js';
import { authCookieNames } from '../../src/core/auth/cookies.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { systemRoleIds, unitId } from '../support/admin.js';
import { createTestApp, expectStatus, type SendOptions, type TestApp } from '../support/auth-app.js';
import { inTenant, PASSWORDS, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import {
  acertoDe,
  concedePelaRegra,
  dispositivoNovo,
  ehNa,
  extratoDe,
  PASSOS,
  apuracaoDe,
  bemDe,
  catalogoDe,
  centralDe,
  contabilDe,
  cotacaoDe,
  pendenteDe,
  ROTAS,
  type Inocua,
  type Lado,
  type Mundo,
  type PassoPendente,
  type Persona,
  type PersonaChave,
} from './routes.js';
import {
  cadastrar,
  cadastrarEEntrar,
  criarPapel,
  criarRedeB,
  documentaCabecalho,
  ehMiddlewareGlobal,
  entrar,
  entrarComMfa,
  fotografia,
  lerOpenApi,
  type Metodo,
  METODOS,
  Navegador,
  novaSenha,
  operacaoNoDocumento,
  operacoesDoDocumento,
  operacoesDoExpress,
  papelDeUnidadeComPermissoesDeRede,
  problemasNaoDocumentados,
  rastrosDe,
  recusasAuditadas,
  semSegredos,
  SENHAS_B,
  Verificador,
  vinculosDe,
} from './support.js';
import { semearFamilia } from '../support/patients.js';
import { semearAditivo, semearComercial, semearDevolucao } from '../support/commerce.js';
import { semearAgenda } from '../support/appointments.js';
import { semearOrcamentoDePacote, semearPacotes } from '../support/packages.js';
import { semearExportacao } from '../support/tenant-exports.js';
import { semearMarca } from '../support/brand.js';
import { semearImportacao } from '../support/data-imports.js';
import { semearInsumos } from '../support/consumables.js';
import { semearNota } from '../support/nfe.js';
import { semearSuprimentos } from '../support/supplies.js';
import { semearSanitario } from '../support/sanitary-api.js';
import { seedStockManagement } from '../support/stock-management.js';

/**
 * SUÍTE DE ISOLAMENTO E CONTENÇÃO DO M01 (seção 3.6) — escrita por um autor independente da API.
 *
 * A lista de rotas vem do OpenAPI gerado (`packages/contracts/openapi/openapi.json`); cada
 * operação precisa de uma entrada em `ROTAS` (routes.ts), e o primeiro teste falha se aparecer
 * rota nova sem entrada, rota no Express fora do documento ou documento desatualizado. Para cada
 * rota, prova:
 *   (a) tenant B não lê, lista, altera nem descobre nada do tenant A (e vice-versa);
 *   (b) usuário da unidade X não age na unidade Y sem vínculo (`access.unit_not_allowed`);
 *   (c) permissão ausente → `access.forbidden` (e a permissão certa passa);
 *   (d) permissão `networkOnly` vinda de vínculo de unidade não vale;
 *   (e) contenção: gerente não age sobre conta mais privilegiada ou de rede, não concede o que
 *       não tem, não edita os próprios vínculos, ninguém derruba o último administrador;
 *   (f) sessão pré-autenticação não acessa rota autenticada;
 *   (g) sem cookie → `auth.unauthenticated`;
 *   (h) sem CSRF → `auth.csrf_failed`.
 * Uma dimensão que não se aplica à rota é declarada com a justificativa (`na(...)`) ou decorre do
 * tipo de acesso (rota pública, método seguro), e o próprio teste confere a justificativa.
 */

const OPERACOES = operacoesDoDocumento(lerOpenApi());

/** Fim de uma varredura: conferiu alguma coisa (no mínimo uma por operação) e nada falhou. */
/** Rotas com `Idempotency-Key` obrigatório (`Inocua.idempotente`): uma chave nova a cada chamada. */
function comChave(c: Inocua, opcoes: SendOptions = {}): SendOptions {
  if (!c.idempotente) return opcoes;
  return { ...opcoes, headers: { 'Idempotency-Key': randomUUID(), ...opcoes.headers } };
}
/**
 * `minimo`: quantas verificações a varredura precisa fazer, no mínimo. Nas varreduras de todas as rotas, mais que o
 * número de operações; na contenção, que só vale para parte das rotas, ao menos uma por rota com contenção (com a
 * soma das três frentes de 28/11, as rotas passaram as verificações de contenção sem nenhuma falha real).
 */
function concluir(v: Verificador, minimo = OPERACOES.length + 1): void {
  expect(v.verificacoes, 'a varredura não conferiu nada').toBeGreaterThanOrEqual(minimo);
  expect(v.falhas).toEqual([]);
}
const metodoDe = (op: string): Metodo => op.split(' ')[0]!.toLowerCase() as Metodo;

describe('isolamento e contenção do M01 em todas as rotas do OpenAPI (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let m: Mundo;

  beforeAll(async () => {
    owner = createOwnerClient();
    t = await createTestApp();
    m = await montarMundo(t, owner);
    // (M10c, ADR-0030) A configuração do acerto e um fechamento em cada rede, antes de qualquer fotografia.
    await acertoDe(m, m.A);
    await acertoDe(m, m.B);
    // (ADR-0045 etapa 3) Uma cotação aberta em cada rede.
    await cotacaoDe(m, m.A);
    await cotacaoDe(m, m.B);
    // (0.57.0) Um cadastro pendente do saldo inicial em cada rede.
    await pendenteDe(m, m.A);
    await pendenteDe(m, m.B);
    // ADR-0056: o centro de custo, a dispensa e o fechamento reaberto de cada rede.
    await contabilDe(m, m.A);
    await contabilDe(m, m.B);
    await apuracaoDe(m, m.A);
    await apuracaoDe(m, m.B);
    // ADR-0058: um bem do imobilizado de cada rede.
    await bemDe(m, m.A);
    await bemDe(m, m.B);
    // ADR-0059: o extrato do banco de cada rede.
    await extratoDe(m, m.A);
    await extratoDe(m, m.B);
    // ADR-0060: a foto, a bula e a ficha clínica de cada rede.
    await catalogoDe(m, m.A);
    await catalogoDe(m, m.B);
    // ADR-0068: uma dose aplicada, uma previsão e uma reação de cada rede.
    await centralDe(m, m.A);
    await centralDe(m, m.B);
  }, 180_000);

  afterAll(async () => {
    expect(semSegredos(Navegador.todos), 'respostas com hash de senha, segredo TOTP ou hash de token').toEqual([]);
    await t?.close();
    await owner?.$disconnect();
  });

  /** Sessão pré-autenticação parada no passo pedido. */
  async function preAuth(passo: PassoPendente): Promise<Navegador> {
    const nav = new Navegador(t);
    let res: Awaited<ReturnType<Navegador['post']>>;
    if (passo === 'mfa_required') {
      res = await nav.post('/auth/login', { email: m.credMfa.email, password: m.credMfa.senha });
    } else {
      const vinculo: MembershipInput =
        passo === 'password_change_required'
          ? { roleId: m.papel.cashier, unitId: m.un.MCZ }
          : { roleId: m.papel.soUsuarios, unitId: null };
      const usuario = await cadastrar(m.nav.admin, [vinculo]);
      res = await nav.post('/auth/login', { email: usuario.email, password: usuario.temporaria });
      if (passo === 'mfa_enrollment_required') {
        expect((res.body as { status: string }).status).toBe('password_change_required');
        res = await nav.post('/auth/password/change-required', { newPassword: novaSenha() });
      }
    }
    expectStatus(res, 200);
    expect((res.body as { status: string }).status).toBe(passo);
    return nav;
  }

  const preAuthTodos = async (): Promise<Record<PassoPendente, Navegador>> => ({
    password_change_required: await preAuth('password_change_required'),
    mfa_enrollment_required: await preAuth('mfa_enrollment_required'),
    mfa_required: await preAuth('mfa_required'),
  });

  const rotaDe = (v: Verificador, op: string) => {
    const rota = ROTAS[op];
    if (!rota) v.falha(op, 'operação do OpenAPI sem entrada na matriz de isolamento');
    return rota;
  };

  // ================================================================ cobertura

  it('cobertura: toda operação do OpenAPI (e do Express) tem entrada na matriz — rota nova sem teste falha aqui', async () => {
    expect(OPERACOES.length).toBeGreaterThan(0);
    expect(
      OPERACOES.filter((op) => !(op in ROTAS)),
      'rotas do OpenAPI sem entrada em ROTAS (test/isolation/routes.ts)',
    ).toEqual([]);
    expect(
      Object.keys(ROTAS).filter((op) => !OPERACOES.includes(op)),
      'entradas em ROTAS que não existem mais no OpenAPI',
    ).toEqual([]);
    expect(
      operacoesDoDocumento(buildOpenApiDocument(t.app)),
      'openapi.json desatualizado em relação à aplicação: rode pnpm contracts:openapi',
    ).toEqual(OPERACOES);
    const doExpress = operacoesDoExpress(t.app);
    expect(doExpress.length, 'nenhuma rota lida do Express').toBeGreaterThan(0);
    expect(
      doExpress.filter((op) => !ehMiddlewareGlobal(op)),
      'rotas registradas no Express ≠ operações do OpenAPI',
    ).toEqual(OPERACOES);

    // As camadas curinga do Express são o middleware de log, não endpoints: rota desconhecida → 404.
    for (const metodo of METODOS) {
      const res = await new Navegador(t).send(metodo, '/rota-que-nao-existe', {});
      expect(res.status, `${metodo} em rota inexistente`).toBe(404);
      expect((res.body as { code?: string }).code).toBe('resource.not_found');
    }

    // Justificativas e documentação de erro coerentes com o tipo de acesso.
    const documento = lerOpenApi();
    const problemas: string[] = [];
    for (const op of OPERACOES) {
      const rota = ROTAS[op]!;
      for (const [dimensao, valor] of [
        ['tenant (a)', rota.tenant],
        ['contenção (e)', rota.contencao],
      ] as const) {
        if (ehNa(valor) && valor.na.trim().length < 20) problemas.push(`${op}: ${dimensao} sem justificativa`);
      }
      if (rota.semCsrf !== undefined && (rota.acesso.tipo !== 'publica' || rota.semCsrf.trim().length < 20)) {
        problemas.push(`${op}: sem CSRF só em rota pública, com justificativa`);
      }
      const [metodo, caminho] = op.split(' ') as [string, string];
      const respostas = Object.keys(
        (
          (documento.paths[`/api/v1${caminho}`] as Record<string, unknown> | undefined)?.[metodo.toLowerCase()] as
            { responses?: object } | undefined
        )?.responses ?? {},
      );
      if (rota.acesso.tipo !== 'publica' && !respostas.includes('401')) problemas.push(`${op}: não documenta 401`);
      // X-Unit-Id: o UnitScopeGuard o valida em toda rota que aceita sessão completa (b); rota pública
      // ou só de passo do login o ignora — e não deve anunciá-lo.
      const aceitaSessaoCompleta =
        rota.acesso.tipo === 'sessao' ||
        rota.acesso.tipo === 'permissao' ||
        (rota.acesso.tipo === 'passos' && rota.acesso.passos.includes('authenticated'));
      const documentaUnidade = documentaCabecalho(operacaoNoDocumento(documento, op), UNIT_HEADER);
      if (aceitaSessaoCompleta && !documentaUnidade) problemas.push(`${op}: não documenta o cabeçalho ${UNIT_HEADER}`);
      if (!aceitaSessaoCompleta && documentaUnidade) {
        problemas.push(`${op}: documenta ${UNIT_HEADER}, mas a rota não aceita sessão completa`);
      }
      // 403: CSRF (métodos que alteram estado) ou, com sessão completa, permissão e X-Unit-Id recusado.
      if ((metodo !== 'GET' || aceitaSessaoCompleta) && !respostas.includes('403')) {
        problemas.push(`${op}: não documenta 403`);
      }
    }
    expect(problemas).toEqual([]);
  });

  // ================================================================ (g) sem cookie

  it('(g) sem cookie de sessão → 401 auth.unauthenticated em toda rota não pública', async () => {
    const v = new Verificador();
    const nomes = authCookieNames(t.env);
    const encerrada = await entrar(t, m.credMfa.email, m.credMfa.senha, undefined, m.credMfa.segredo);
    const cookieEncerrado = encerrada.cookies.get(nomes.session)!;
    const cookieConfianca = encerrada.cookies.get(nomes.trustedDevice);
    expectStatus(await encerrada.post('/auth/logout'), 204);
    expect(cookieConfianca, 'pré-condição: dispositivo confiável lembrado').toBeTruthy();

    const variantes: {
      nome: string;
      cookies: Record<string, string>;
      code: 'auth.unauthenticated' | 'auth.session_expired';
    }[] = [
      { nome: 'sem cookie', cookies: {}, code: 'auth.unauthenticated' },
      {
        nome: 'cookie de sessão forjado',
        cookies: { [nomes.session]: randomBytes(32).toString('base64url') },
        code: 'auth.unauthenticated',
      },
      {
        nome: 'só o cookie de dispositivo confiável',
        cookies: { [nomes.trustedDevice]: cookieConfianca! },
        code: 'auth.unauthenticated',
      },
      {
        nome: 'cookie de sessão encerrada (logout)',
        cookies: { [nomes.session]: cookieEncerrado },
        code: 'auth.session_expired',
      },
    ];
    const antes = await fotografia(owner, m.A.tenantId, { volateis: true });
    for (const op of OPERACOES) {
      const rota = rotaDe(v, op);
      if (!rota) continue;
      v.prefixo = `${op} — `;
      const c = rota.inocua(m);
      for (const variante of variantes) {
        const nav = new Navegador(t);
        for (const [nome, valor] of Object.entries(variante.cookies)) nav.cookies.set(nome, valor);
        const res = await nav.send(metodoDe(op), c.caminho, c.corpo, comChave(c));
        // Rota pública: a ausência de sessão não a bloqueia (é a justificativa do "não se aplica").
        if (rota.acesso.tipo === 'publica') v.status(`pública, ${variante.nome}`, res, c.status);
        else v.problema(variante.nome, res, variante.code);
      }
    }
    v.prefixo = '';
    v.igual('nenhuma gravação no tenant A', await fotografia(owner, m.A.tenantId, { volateis: true }), antes);
    concluir(v);
  }, 120_000);

  // ================================================================ (h) CSRF

  it('(h) POST/PUT/PATCH/DELETE (e os GET de paciente) sem a proteção CSRF → 403 auth.csrf_failed (inclusive login e logout)', async () => {
    const v = new Verificador();
    const pre = await preAuthTodos();
    const descartavel = await entrar(t, m.A.userEmail, m.A.userSenha);
    const origem = new URL(t.env.APP_ORIGIN).origin;
    const maliciosa = 'https://site-malicioso.example';
    const variantes: { nome: string; headers: Record<string, string> }[] = [
      { nome: 'sem o cabeçalho X-SL-Requested-With', headers: { Origin: origem } },
      { nome: 'cabeçalho CSRF com valor errado', headers: { [CSRF_HEADER]: 'XMLHttpRequest', Origin: origem } },
      { nome: 'Origin de outro site', headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE, Origin: maliciosa } },
      {
        nome: 'navegador de outro site sem Origin',
        headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE, 'Sec-Fetch-Site': 'cross-site' },
      },
    ];
    const antes = await fotografia(owner, m.A.tenantId, { volateis: true });
    for (const op of OPERACOES) {
      const rota = rotaDe(v, op);
      if (!rota) continue;
      v.prefixo = `${op} — `;
      const c = rota.inocua(m);
      const metodo = metodoDe(op);
      const acesso = rota.acesso;
      const passoPendente =
        acesso.tipo === 'passos' ? acesso.passos.find((p): p is PassoPendente => p !== 'authenticated') : undefined;
      const nav =
        acesso.tipo === 'publica'
          ? op === 'POST /auth/logout'
            ? descartavel
            : new Navegador(t)
          : passoPendente
            ? pre[passoPendente]
            : m.nav.admin;
      // Webhook de provedor (servidor a servidor): a assinatura do corpo substitui o CSRF (justificativa em
      // `semCsrf`); sem assinatura, nada acontece.
      if (rota.semCsrf) {
        for (const variante of variantes) {
          const res = await nav.send(
            metodo,
            c.caminho,
            c.corpo,
            comChave(c, { csrf: false, headers: variante.headers }),
          );
          v.status(`${variante.nome} (webhook assinado)`, res, c.status);
        }
        continue;
      }
      if (metodo === 'get' && !rota.csrfNaLeitura) {
        // Método seguro: o CSRF não se aplica (e a rota não pode alterar estado).
        v.status(
          'GET com Origin de outro site (método seguro)',
          await nav.get(c.caminho, { headers: { Origin: maliciosa } }),
          c.status,
        );
        continue;
      }
      for (const variante of variantes) {
        const res = await nav.send(metodo, c.caminho, c.corpo, comChave(c, { csrf: false, headers: variante.headers }));
        v.problema(variante.nome, res, 'auth.csrf_failed');
      }
    }
    v.prefixo = '';
    v.status('o logout sem CSRF não encerrou a sessão', await descartavel.get('/me'), 200);
    for (const { passo } of PASSOS) {
      const res = await pre[passo].get('/me');
      v.verdade(
        `a sessão pré-auth (${passo}) continua no passo`,
        (res.body as { code?: string }).code === `auth.${passo}`,
        JSON.stringify(res.body),
      );
    }
    v.igual('nenhuma gravação no tenant A', await fotografia(owner, m.A.tenantId, { volateis: true }), antes);
    concluir(v);
  }, 120_000);

  // ================================================================ (f) pré-autenticação

  it('(f) sessão pré-autenticação (troca de senha, cadastro de MFA, MFA) não acessa rota autenticada', async () => {
    const v = new Verificador();
    const pre = await preAuthTodos();
    const antes = await fotografia(owner, m.A.tenantId, { volateis: true });
    for (const op of OPERACOES) {
      const rota = rotaDe(v, op);
      if (!rota) continue;
      v.prefixo = `${op} — `;
      // Rota pública não exige sessão completa: (g) prova que ela é de fato pública.
      if (rota.acesso.tipo === 'publica') continue;
      const c = rota.inocua(m);
      const permitidos: readonly string[] = rota.acesso.tipo === 'passos' ? rota.acesso.passos : ['authenticated'];
      for (const { passo, code } of PASSOS) {
        if (permitidos.includes(passo)) continue;
        v.problema(
          `sessão pré-auth no passo ${passo}`,
          await pre[passo].send(metodoDe(op), c.caminho, c.corpo, comChave(c)),
          code,
        );
      }
      if (!permitidos.includes('authenticated')) {
        v.problema(
          'sessão completa numa rota de passo do login',
          await m.nav.recepcao.send(metodoDe(op), c.caminho, c.corpo, comChave(c)),
          'access.forbidden',
        );
      }
    }
    v.prefixo = '';
    v.igual('nenhuma gravação no tenant A', await fotografia(owner, m.A.tenantId, { volateis: true }), antes);
    // Controle positivo: cada sessão pré-auth entra na rota do próprio passo.
    for (const op of OPERACOES) {
      const rota = ROTAS[op];
      if (rota?.acesso.tipo !== 'passos') continue;
      const c = rota.inocua(m);
      for (const passo of rota.acesso.passos) {
        if (passo === 'authenticated') continue;
        v.status(
          `${op} — controle: sessão no passo ${passo}`,
          await pre[passo].send(metodoDe(op), c.caminho, c.corpo, comChave(c)),
          c.status,
        );
      }
    }
    concluir(v);
  }, 120_000);

  // ================================================================ (c) permissão

  const PERSONAS_C = (mundo: Mundo): Persona[] => [
    { nome: 'recepção (MCZ)', chave: 'recepcao', unidade: mundo.un.MCZ },
    { nome: 'gerente de unidade (MCZ)', chave: 'gerente', unidade: mundo.un.MCZ },
    { nome: 'gerente na MCZ agindo na SSA, onde é recepção', chave: 'gerenteDividido', unidade: mundo.un.SSA },
    { nome: 'supervisor de unidade (MCZ)', chave: 'supervisor', unidade: mundo.un.MCZ },
    { nome: 'gerente da MCZ que também é financeiro de rede', chave: 'gerenteFinanceiro', unidade: mundo.un.MCZ },
    { nome: 'só CNPJs e unidades (rede)', chave: 'soUnidades' },
    { nome: 'só usuários (rede)', chave: 'soUsuarios' },
    { nome: 'só papéis (rede)', chave: 'soPapeis' },
    { nome: 'só auditoria (rede)', chave: 'soAuditoria' },
    { nome: 'só configurações (rede)', chave: 'soConfig' },
    { nome: 'administrador da rede', chave: 'admin' },
  ];

  /** Varre as rotas com permissão para as personas: quem tem (pela regra 3.6.1) passa, quem não tem → 403. */
  async function varrerPermissoes(v: Verificador, personas: Persona[]): Promise<number> {
    const vinculos = new Map(
      await Promise.all(
        personas.map(async (p) => [p.chave, await vinculosDe(owner, m.A.tenantId, m.id[p.chave])] as const),
      ),
    );
    let recusas = 0;
    for (const op of OPERACOES) {
      const rota = rotaDe(v, op);
      if (rota?.acesso.tipo !== 'permissao') continue;
      v.prefixo = `${op} — `;
      const c = rota.inocua(m);
      for (const p of personas) {
        const headers = p.unidade ? { [UNIT_HEADER]: p.unidade } : undefined;
        const res = await m.nav[p.chave].send(metodoDe(op), c.caminho, c.corpo, comChave(c, { headers }));
        if (concedePelaRegra(vinculos.get(p.chave)!, p.unidade, rota.acesso)) {
          v.status(`${p.nome} (tem a permissão)`, res, c.status);
        } else {
          recusas += 1;
          v.problema(`${p.nome} (sem a permissão)`, res, 'access.forbidden');
        }
      }
    }
    v.prefixo = '';
    return recusas;
  }

  it('(c) permissão ausente → 403 access.forbidden; cada rota aceita exatamente a(s) sua(s) permissão(ões)', async () => {
    const v = new Verificador();
    const antes = await recusasAuditadas(owner, m.A.tenantId);
    const recusas = await varrerPermissoes(v, PERSONAS_C(m));
    v.igual(
      'toda recusa por permissão é auditada (auth.access_denied)',
      (await recusasAuditadas(owner, m.A.tenantId)) - antes,
      recusas,
    );
    v.verdade('a varredura recusou alguma coisa', recusas > 0);
    // Rotas de sessão completa sem permissão própria: quem não tem nenhuma permissão administrativa passa.
    for (const op of OPERACOES) {
      const rota = ROTAS[op];
      if (rota?.acesso.tipo !== 'sessao') continue;
      const c = rota.inocua(m);
      v.status(
        `${op} — recepção (rota sem permissão do catálogo)`,
        await m.nav.recepcao.send(metodoDe(op), c.caminho, c.corpo, comChave(c)),
        c.status,
      );
    }
    concluir(v);
  }, 120_000);

  // ================================================================ (d) só de rede

  it('(d) permissão networkOnly vinda de vínculo de unidade não vale (guard, SessionContext, concessão e busca)', async () => {
    const v = new Verificador();
    for (const papel of [m.papel.turbinado, m.papel.turbinadoGestor]) {
      const gravadas = await vinculosDe(
        owner,
        m.A.tenantId,
        papel === m.papel.turbinado ? m.id.turbinado : m.id.turbinadoGestor,
      );
      v.igual(
        'pré-condição: o vínculo de UNIDADE tem todas as permissões só de rede no banco',
        NETWORK_ONLY_PERMISSION_CODES.filter((c) => !(gravadas.porUnidade.get(m.un.MCZ) ?? []).includes(c)),
        [],
      );
    }
    const antes = await recusasAuditadas(owner, m.A.tenantId);
    const recusas = await varrerPermissoes(v, [
      { nome: 'papel de unidade com todas as só de rede', chave: 'turbinado', unidade: m.un.MCZ },
      {
        nome: 'papel de unidade com todas as só de rede + admin.users.manage',
        chave: 'turbinadoGestor',
        unidade: m.un.MCZ,
      },
    ]);
    v.igual('toda recusa é auditada', (await recusasAuditadas(owner, m.A.tenantId)) - antes, recusas);
    for (const op of OPERACOES) {
      const rota = ROTAS[op];
      if (!rota?.soRede) continue;
      v.prefixo = `${op} — `;
      await rota.soRede(m, v);
    }
    concluir(v);
  }, 120_000);

  // ================================================================ (b) unidade

  it('(b) usuário da unidade X não age na unidade Y sem vínculo → 403 access.unit_not_allowed', async () => {
    const v = new Verificador();
    const pre = await preAuthTodos();
    const vinculosGerente = await vinculosDe(owner, m.A.tenantId, m.id.gerente);
    const variantes: { nome: string; chave: PersonaChave; unidade: string }[] = [
      { nome: 'gerente → SSA (sem vínculo)', chave: 'gerente', unidade: m.un.SSA },
      { nome: 'gerente → unidade de outro tenant', chave: 'gerente', unidade: m.B.unitId },
      { nome: 'recepção da MCZ → REC (sem vínculo)', chave: 'recepcao', unidade: m.un.REC },
      { nome: 'administrador da rede → unidade desativada', chave: 'admin', unidade: m.un.INA },
      { nome: 'recepção → X-Unit-Id que não é UUID', chave: 'recepcao', unidade: 'unidade-qualquer' },
    ];
    const antes = await recusasAuditadas(owner, m.A.tenantId);
    let recusas = 0;
    for (const op of OPERACOES) {
      const rota = rotaDe(v, op);
      if (!rota) continue;
      v.prefixo = `${op} — `;
      const c = rota.inocua(m);
      const metodo = metodoDe(op);
      const acesso = rota.acesso;
      if (acesso.tipo === 'publica') {
        // Sem sessão não há unidade: o cabeçalho é ignorado.
        v.status(
          'pública: X-Unit-Id ignorado',
          await new Navegador(t).send(
            metodo,
            c.caminho,
            c.corpo,
            comChave(c, { headers: { [UNIT_HEADER]: m.un.SSA } }),
          ),
          c.status,
        );
        continue;
      }
      if (acesso.tipo === 'passos') {
        for (const passo of acesso.passos) {
          if (passo === 'authenticated') continue;
          const res = await pre[passo].send(
            metodo,
            c.caminho,
            c.corpo,
            comChave(c, { headers: { [UNIT_HEADER]: m.un.SSA } }),
          );
          v.status(`sessão pré-auth (${passo}) não tem unidade: X-Unit-Id ignorado`, res, c.status);
        }
        if (!acesso.passos.includes('authenticated')) continue;
      }
      for (const variante of variantes) {
        recusas += 1;
        const res = await m.nav[variante.chave].send(
          metodo,
          c.caminho,
          c.corpo,
          comChave(c, {
            headers: { [UNIT_HEADER]: variante.unidade },
          }),
        );
        v.problema(variante.nome, res, 'access.unit_not_allowed');
      }
      // Controles positivos: unidade com vínculo (gerente → REC) e vínculo de rede (administrador → FOR).
      const rec = await m.nav.gerente.send(
        metodo,
        c.caminho,
        c.corpo,
        comChave(c, { headers: { [UNIT_HEADER]: m.un.REC } }),
      );
      if (acesso.tipo === 'permissao' && !concedePelaRegra(vinculosGerente, m.un.REC, acesso)) {
        recusas += 1;
        v.problema('controle: gerente → REC (com vínculo, sem a permissão)', rec, 'access.forbidden');
      } else {
        v.status('controle: gerente → REC (com vínculo)', rec, c.status);
      }
      v.status(
        'controle: administrador → FOR (vínculo de rede)',
        await m.nav.admin.send(metodo, c.caminho, c.corpo, comChave(c, { headers: { [UNIT_HEADER]: m.un.FOR } })),
        c.status,
      );
    }
    v.prefixo = '';
    v.igual('toda recusa por unidade é auditada', (await recusasAuditadas(owner, m.A.tenantId)) - antes, recusas);
    for (const op of OPERACOES) {
      const rota = ROTAS[op];
      if (!rota?.unidade) continue;
      v.prefixo = `${op} — `;
      await rota.unidade(m, v);
    }
    concluir(v);
  }, 120_000);

  // ================================================================ (a) tenants

  it('(a) um tenant não lê, lista, altera nem descobre a existência de nada do outro (nos dois sentidos)', async () => {
    const v = new Verificador();
    const sentidos: [Lado, Lado][] = [
      [m.B, m.A],
      [m.A, m.B],
    ];
    for (const [atacante, vitima] of sentidos) {
      // Alvo válido para as provas de dispositivo confiável (fora da fotografia: criado antes dela).
      vitima.trustedDeviceId = await dispositivoNovo(m, vitima);
      const antes = await fotografia(owner, vitima.tenantId);
      for (const op of OPERACOES) {
        const rota = rotaDe(v, op);
        if (!rota || ehNa(rota.tenant)) continue;
        v.prefixo = `${atacante.nome} → ${vitima.nome} ${op} — `;
        await rota.tenant(m, v, atacante, vitima);
      }
      v.prefixo = '';
      v.igual(
        `${atacante.nome} → ${vitima.nome}: nenhuma linha do tenant ${vitima.nome} mudou (nem auditoria)`,
        await fotografia(owner, vitima.tenantId),
        antes,
      );
      for (const op of OPERACOES) {
        const prova = ROTAS[op]?.tenantForaDaFotografia;
        if (!prova) continue;
        v.prefixo = `${atacante.nome} → ${vitima.nome} ${op} — `;
        await prova(m, v, atacante, vitima);
      }
    }
    concluir(v);
  }, 180_000);

  // ================================================================ (e) contenção

  it('(e) contenção do M01 3.6: alcance do gerente, concessão, próprios vínculos e último administrador', async () => {
    const v = new Verificador();
    let comContencao = 0;
    for (const op of OPERACOES) {
      const rota = rotaDe(v, op);
      if (!rota || ehNa(rota.contencao)) continue;
      comContencao += 1;
      v.prefixo = `${op} — `;
      await rota.contencao(m, v);
    }
    expect(comContencao, 'nenhuma rota com contenção').toBeGreaterThan(0);
    concluir(v, comContencao);
  }, 180_000);

  // ================================================================ contrato × comportamento

  it('documentação: todo Problem que a suíte recebeu está documentado na operação, no mesmo status', () => {
    // Roda por último (os testes do arquivo são sequenciais): confere as respostas de toda a suíte.
    const { verificadas, faltando } = problemasNaoDocumentados(Navegador.todos, lerOpenApi());
    expect(
      faltando,
      `códigos de erro devolvidos pela API e ausentes do OpenAPI da operação (${verificadas} respostas de erro conferidas)`,
    ).toEqual([]);
  });
});

// ================================================================== montagem do mundo

async function montarMundo(t: TestApp, owner: PrismaClient): Promise<Mundo> {
  const net = await seedNetwork(owner, t.clock.now());
  const tenantA = net.tenantId;
  // Inatividade longa (dentro do contrato): a suíte avança o relógio a cada cadastro de MFA e as
  // sessões abertas no começo precisam continuar válidas até o fim.
  await inTenant(owner, tenantA, (tx) =>
    tx.tenant.update({ where: { id: tenantA }, data: { sessionIdleMinutes: 240 } }),
  );
  const redeB = await criarRedeB(owner);
  const sistemaA = await systemRoleIds(owner, tenantA);
  const un = {
    MCZ: unitId(net, 'MCZ-01'),
    REC: unitId(net, 'REC-01'),
    SSA: unitId(net, 'SSA-01'),
    FOR: unitId(net, 'FOR-01'),
  };

  const { nav: admin, segredo: segredoA } = await entrarComMfa(t, net.admin.email, net.admin.temporaryPassword, {
    newPassword: PASSWORDS.adminNew,
  });
  const gerente = await entrar(t, net.manager.email, net.manager.password);
  const recepcao = await entrar(t, net.reception.email, net.reception.password);

  const papel = {
    ...sistemaA,
    soUnidades: await criarPapel(admin, 'Só CNPJs e unidades', 'network', ['admin.units.manage']),
    soUsuarios: await criarPapel(admin, 'Só usuários', 'network', ['admin.users.manage']),
    soPapeis: await criarPapel(admin, 'Só papéis', 'network', ['admin.roles.manage']),
    soAuditoria: await criarPapel(admin, 'Só auditoria', 'network', ['admin.audit.read']),
    soConfig: await criarPapel(admin, 'Só configurações', 'network', ['admin.settings.manage']),
    supervisor: await criarPapel(admin, 'Supervisor de unidade', 'unit', ['admin.users.manage', 'dashboard.view']),
    soPainel: await criarPapel(admin, 'Só painel', 'unit', ['dashboard.view']),
    turbinado: await papelDeUnidadeComPermissoesDeRede(owner, tenantA, 'Turbinado de unidade', [
      ...NETWORK_ONLY_PERMISSION_CODES,
      'dashboard.view',
    ]),
    turbinadoGestor: await papelDeUnidadeComPermissoesDeRede(owner, tenantA, 'Turbinado gestor de unidade', [
      ...NETWORK_ONLY_PERMISSION_CODES,
      'admin.users.manage',
      'dashboard.view',
    ]),
  };
  const papelSemUsoA = await criarPapel(admin, 'Papel A sem uso', 'unit', ['dashboard.view']);
  const um = (roleId: string, unit: string | null): MembershipInput[] => [{ roleId, unitId: unit }];

  const soUnidades = await cadastrarEEntrar(t, admin, um(papel.soUnidades, null));
  const soUsuarios = await cadastrarEEntrar(t, admin, um(papel.soUsuarios, null));
  const soPapeis = await cadastrarEEntrar(t, admin, um(papel.soPapeis, null));
  const soAuditoria = await cadastrarEEntrar(t, admin, um(papel.soAuditoria, null));
  const soConfig = await cadastrarEEntrar(t, admin, um(papel.soConfig, null));
  const supervisor = await cadastrarEEntrar(t, admin, um(papel.supervisor, un.MCZ));
  const gerenteDividido = await cadastrarEEntrar(t, admin, [
    { roleId: papel.unit_manager, unitId: un.MCZ },
    { roleId: papel.reception, unitId: un.SSA },
  ]);
  const gerenteFinanceiro = await cadastrarEEntrar(t, admin, [
    { roleId: papel.unit_manager, unitId: un.MCZ },
    { roleId: papel.finance, unitId: null },
  ]);
  // Com o papel de rede ele acessa todas as unidades e a ativa seria a primeira pelo nome; a gestão
  // de usuários dele é na MCZ (a permissão é conferida na unidade da requisição).
  expectStatus(await gerenteFinanceiro.nav.put('/me/active-unit', { unitId: un.MCZ }), 200);
  const turbinado = await cadastrarEEntrar(t, admin, um(papel.turbinado, un.MCZ));
  const turbinadoGestor = await cadastrarEEntrar(t, admin, um(papel.turbinadoGestor, un.MCZ));

  const nomeAlvoRede = 'Ana Auditora Só de Rede';
  const alvo = {
    rede: (await cadastrar(admin, um(papel.auditor, null), nomeAlvoRede)).id,
    misto: (
      await cadastrar(admin, [
        { roleId: papel.finance, unitId: null },
        { roleId: papel.cashier, unitId: un.MCZ },
      ])
    ).id,
    foraDoAlcance: (
      await cadastrar(admin, [
        { roleId: papel.cashier, unitId: un.MCZ },
        { roleId: papel.cashier, unitId: un.SSA },
      ])
    ).id,
    soSSA: (await cadastrar(admin, um(papel.cashier, un.SSA))).id,
    livre: (await cadastrar(admin, um(papel.cashier, un.MCZ))).id,
    painel: (await cadastrar(admin, um(papel.soPainel, un.MCZ))).id,
    painelSSA: (
      await cadastrar(admin, [
        { roleId: papel.cashier, unitId: un.MCZ },
        { roleId: papel.soPainel, unitId: un.SSA },
      ])
    ).id,
  };

  // O administrador também atende na MCZ: fica VISÍVEL ao gerente da MCZ (3.6.6), e a contenção
  // (3.6.4/3.6.5) é que precisa barrar a gestão dele. Gravado no banco: ninguém altera os próprios
  // vínculos pela API.
  await inTenant(owner, tenantA, (tx) =>
    tx.membership.create({
      data: { tenantId: tenantA, userId: net.admin.id, roleId: papel.reception, unitId: un.MCZ },
    }),
  );

  const leA = await inTenant(owner, tenantA, (tx) =>
    tx.legalEntity.findFirstOrThrow({ where: { tenantId: tenantA, cnpj: '11222333000181' } }),
  );
  const ina = await admin.post('/units', {
    legalEntityId: leA.id,
    name: 'Unidade Desativada',
    code: 'INA-01',
    city: 'Maceió',
    uf: 'AL',
    timezone: 'America/Maceio',
  });
  expectStatus(ina, 201);
  const inaId = (ina.body as { id: string }).id;
  expectStatus(await admin.post(`/units/${inaId}/deactivate`), 200);

  const { nav: adminB, segredo: segredoB } = await entrarComMfa(t, redeB.admin.email, SENHAS_B.admin);
  // (M02) Uma família em cada rede, pela API: alvos das provas de acesso cruzado das rotas de paciente.
  const familiaA = await semearFamilia(admin, 'A', t.clock.now());
  const familiaB = await semearFamilia(adminB, 'B', t.clock.now());
  // (M03/M04) Vacina, apresentação e fornecedor em cada rede, pela API.
  const suprimentosA = await semearSuprimentos(admin, 'A', un.MCZ, t.clock.now(), un.REC);
  const suprimentosB = await semearSuprimentos(adminB, 'B', redeB.unidades.BEL, t.clock.now(), redeB.unidades.MAO);
  // (Etapa 4a) Configuração comercial e financeira em cada rede, pela API.
  const comercialA = await semearAditivo(
    owner,
    tenantA,
    net.admin.id,
    await semearDevolucao(
      owner,
      tenantA,
      await semearComercial(admin, 'A', un.MCZ, leA.id, suprimentosA.vacinaId, familiaA),
    ),
  );
  const comercialB = await semearAditivo(
    owner,
    redeB.tenantId,
    redeB.admin.id,
    await semearDevolucao(
      owner,
      redeB.tenantId,
      await semearComercial(adminB, 'B', redeB.unidades.BEL, redeB.legalEntityId, suprimentosB.vacinaId, familiaB),
    ),
  );
  // (M07a) Grade, exceção e um agendamento em cada rede, pela API.
  const agendaA = await semearAgenda(admin, un.MCZ, suprimentosA.vacinaId, familiaA.filhoId, t.clock);
  const agendaB = await semearAgenda(adminB, redeB.unidades.BEL, suprimentosB.vacinaId, familiaB.filhoId, t.clock);
  const pacotesA = await semearPacotes(admin, 'A');
  const pacotesB = await semearPacotes(adminB, 'B');
  // (ADR-0065) Um orçamento de pacote em cada rede: o termo e as escolhas de quem contrata.
  const orcamentoA = await semearOrcamentoDePacote(admin, pacotesA, un.MCZ, familiaA.maeId, familiaA.filhoId);
  const orcamentoB = await semearOrcamentoDePacote(
    adminB,
    pacotesB,
    redeB.unidades.BEL,
    familiaB.maeId,
    familiaB.filhoId,
  );
  // (M15, ADR-0027) Uma exportação pronta em cada rede: pedida pelo administrador e gerada pela plataforma.
  const exportacaoA = await semearExportacao(owner, admin, tenantA, t.env.DATA_ENCRYPTION_KEY);
  const exportacaoB = await semearExportacao(owner, adminB, redeB.tenantId, t.env.DATA_ENCRYPTION_KEY);
  // (M15d, ADR-0029) Nome de exibição, logotipo e endereço próprios em cada rede.
  const marcaA = await semearMarca(owner, admin, tenantA, 'a');
  const marcaB = await semearMarca(owner, adminB, redeB.tenantId, 'b');
  // (ADR-0033) Uma importação de fornecedores com a prévia pronta em cada rede (só na memória da API).
  const importacaoA = await semearImportacao(admin, 'A');
  const importacaoB = await semearImportacao(adminB, 'B');
  // (ADR-0054) Uma nota de entrada em XML em cada rede, pela API.
  const notaA = await semearNota(admin, un.MCZ, leA.cnpj, suprimentosA.fornecedorCnpj);
  const notaB = await semearNota(adminB, redeB.unidades.BEL, redeB.cnpj, suprimentosB.fornecedorCnpj);
  const creditoDa = async (tenantId: string, nfeDocumentId: string): Promise<string> =>
    (await inTenant(owner, tenantId, (tx) => tx.fiscalCredit.findFirstOrThrow({ where: { nfeDocumentId } }))).id;
  // (ADR-0054 §11) Um insumo com saldo em cada rede, pela API.
  const insumosA = await semearInsumos(admin, 'A', un.MCZ);
  const insumosB = await semearInsumos(adminB, 'B', redeB.unidades.BEL);
  // (ADR-0045 etapa 4) Quarentena avaliada, descarte com arquivo e ocorrência do equipamento, pela API (no fim: as
  // doses do lote não mudam o que as sementes anteriores usam).
  const sanitarioA = await semearSanitario(admin, un.MCZ, suprimentosA, t.clock.now());
  const sanitarioB = await semearSanitario(adminB, redeB.unidades.BEL, suprimentosB, t.clock.now());
  // (ADR-0045 etapa 5) Regra do alerta, execução da rotina semanal e o relatório dela, gravados como a rotina grava
  // (no banco: a rotina não tem rota de inclusão). Limites diferentes, para a prova ver de qual rede é a regra.
  const gestaoDe = async (tenantId: string, userId: string, unitId: string, limiteSemMovimento: number) => {
    const ids = await seedStockManagement(owner, { tenantId, userId, unitId, noMovementDays: limiteSemMovimento });
    return { execucaoId: ids.routineRunId, relatorioId: ids.scheduledReportId, limiteSemMovimento };
  };
  const gestaoA = await gestaoDe(tenantA, net.admin.id, un.MCZ, 121);
  const gestaoB = await gestaoDe(redeB.tenantId, redeB.admin.id, redeB.unidades.BEL, 151);
  const adminANome = (
    await inTenant(owner, tenantA, (tx) => tx.user.findFirstOrThrow({ where: { tenantId: tenantA, id: net.admin.id } }))
  ).name;

  const A: Lado = {
    nome: 'A',
    tenantId: tenantA,
    admin,
    adminSenha: PASSWORDS.adminNew,
    adminSegredo: segredoA!,
    adminId: net.admin.id,
    adminNome: adminANome,
    adminEmail: net.admin.email,
    cnpj: leA.cnpj,
    razaoSocial: leA.corporateName,
    legalEntityId: leA.id,
    unitId: un.MCZ,
    unitCode: 'MCZ-01',
    userId: net.reception.id,
    userEmail: net.reception.email,
    userSenha: net.reception.password,
    papeis: sistemaA,
    papelEmUso: { id: papel.soUsuarios, nome: 'Só usuários' },
    papelSemUso: papelSemUsoA,
    ...(await rastrosDe(owner, tenantA, net.admin.id)),
    familia: familiaA,
    suprimentos: suprimentosA,
    insumos: insumosA,
    sanitario: sanitarioA,
    gestao: gestaoA,
    comercial: comercialA,
    agenda: agendaA,
    pacotes: pacotesA,
    orcamento: orcamentoA,
    exportacaoId: exportacaoA,
    marca: marcaA,
    importacaoId: importacaoA,
    notaId: notaA,
    creditoId: await creditoDa(tenantA, notaA),
  };
  const B: Lado = {
    nome: 'B',
    tenantId: redeB.tenantId,
    admin: adminB,
    adminSenha: SENHAS_B.admin,
    adminSegredo: segredoB!,
    adminId: redeB.admin.id,
    adminNome: redeB.admin.nome,
    adminEmail: redeB.admin.email,
    cnpj: redeB.cnpj,
    razaoSocial: redeB.razaoSocial,
    legalEntityId: redeB.legalEntityId,
    unitId: redeB.unidades.BEL,
    unitCode: 'BEL-01',
    userId: redeB.caixa.id,
    userEmail: redeB.caixa.email,
    userSenha: SENHAS_B.caixa,
    papeis: redeB.papeis,
    papelEmUso: redeB.papelEmUso,
    papelSemUso: redeB.papelSemUso,
    ...(await rastrosDe(owner, redeB.tenantId, redeB.admin.id)),
    familia: familiaB,
    suprimentos: suprimentosB,
    insumos: insumosB,
    sanitario: sanitarioB,
    gestao: gestaoB,
    comercial: comercialB,
    agenda: agendaB,
    pacotes: pacotesB,
    orcamento: orcamentoB,
    exportacaoId: exportacaoB,
    marca: marcaB,
    importacaoId: importacaoB,
    notaId: notaB,
    creditoId: await creditoDa(redeB.tenantId, notaB),
  };

  return {
    t,
    owner,
    A,
    B,
    un: { ...un, INA: inaId },
    papel,
    nav: {
      admin,
      gerente,
      recepcao,
      gerenteDividido: gerenteDividido.nav,
      gerenteFinanceiro: gerenteFinanceiro.nav,
      supervisor: supervisor.nav,
      soUnidades: soUnidades.nav,
      soUsuarios: soUsuarios.nav,
      soPapeis: soPapeis.nav,
      soAuditoria: soAuditoria.nav,
      soConfig: soConfig.nav,
      turbinado: turbinado.nav,
      turbinadoGestor: turbinadoGestor.nav,
    },
    id: {
      admin: net.admin.id,
      gerente: net.manager.id,
      recepcao: net.reception.id,
      gerenteDividido: gerenteDividido.id,
      gerenteFinanceiro: gerenteFinanceiro.id,
      supervisor: supervisor.id,
      soUnidades: soUnidades.id,
      soUsuarios: soUsuarios.id,
      soPapeis: soPapeis.id,
      soAuditoria: soAuditoria.id,
      soConfig: soConfig.id,
      turbinado: turbinado.id,
      turbinadoGestor: turbinadoGestor.id,
    },
    alvo,
    nomeAlvoRede,
    credMfa: { email: soConfig.email, senha: soConfig.senha, segredo: soConfig.segredo! },
  };
}
