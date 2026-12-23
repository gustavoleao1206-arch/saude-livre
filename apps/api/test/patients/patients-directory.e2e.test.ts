import { randomUUIDv7 } from 'node:crypto';
import { type Patient, type PatientDirectoryPage, PatientDirectoryPageSchema, PatientPageSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { nameColumns } from '../../src/modules/patients/patient-rules.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith, unitId } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { adulto, chave, cpfValido, nascidoHa } from '../support/patients.js';

/** A lista com a busca junto (ADR-0073): responsável, filtros, total, permissão, limites e auditoria (sl_test). */
describe('pacientes: a lista com a busca junto (ADR-0073, sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  const navegadores: TestBrowser[] = [];

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    navegadores.splice(0, navegadores.length, admin);
  });
  afterEach(async () => {
    const respostas = navegadores.flatMap((n) => n.responses);
    expectNoInternalFields(respostas);
    for (const { route, res } of respostas) {
      expect(route).not.toMatch(/query=|directory\?/);
      expect(JSON.stringify(res.body ?? null), route).not.toMatch(
        /"[^"]*(?:ciphertext|Index|cpf_index|search_name|name_key|motherName_)[^"]*":/i,
      );
    }
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const entrar = async (email: string, senha: string) => {
    const nav = await signInWith(t, email, senha);
    navegadores.push(nav);
    return nav;
  };
  const lista = async (corpo: object = {}, nav = admin): Promise<PatientDirectoryPage> => {
    const res = await nav.post('/patients/directory', corpo);
    expectStatus(res, 200);
    return PatientDirectoryPageSchema.parse(res.body);
  };
  const nomes = (p: { items: { displayName: string }[] }) => p.items.map((i) => i.displayName);
  const cadastrar = async (corpo: object): Promise<Patient> => {
    const res = await admin.post('/patients', corpo, chave());
    expectStatus(res, 201);
    return res.body as Patient;
  };
  const auditoria = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));
  const limites = (data: Record<string, number>) =>
    inTenant(owner, net.tenantId, (tx) => tx.tenant.update({ where: { id: net.tenantId }, data }));
  /** Cadastros sintéticos direto no banco, com as colunas derivadas do nome calculadas pela regra da API. */
  const pessoas = (
    itens: {
      fullName: string;
      motherName?: string;
      birthDate?: string;
      unidade?: string;
      status?: 'active' | 'inactive';
    }[],
  ) =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.patient.createMany({
        data: itens.map((p) => ({
          tenantId: net.tenantId,
          id: randomUUIDv7(),
          fullName: p.fullName,
          motherName: p.motherName ?? null,
          ...nameColumns({ fullName: p.fullName, socialName: null, motherName: p.motherName ?? null }),
          birthDate: p.birthDate ? new Date(`${p.birthDate}T00:00:00Z`) : null,
          registeredUnitId: unitId(net, p.unidade ?? 'MCZ-01'),
          status: p.status ?? 'active',
          ...(p.status === 'inactive' ? { inactivationReason: 'other', inactivatedAt: t.clock.now() } : {}),
        })),
      }),
    );

  /** Lúcia (mãe) com duas crianças sem CPF; o pai Otávio é responsável só da primeira. */
  async function familia() {
    const hoje = t.clock.now();
    const maeCpf = cpfValido();
    const mais = await cadastrar({
      fullName: 'Bento Modelo Albuquerque',
      birthDate: nascidoHa(6, hoje),
      sex: 'male',
      cpfPending: true,
      guardians: [
        {
          newGuardian: {
            fullName: 'Lúcia Modelo Albuquerque',
            birthDate: nascidoHa(34, hoje),
            cpf: maeCpf,
            phones: [{ number: '82 98811-2233', whatsapp: true }],
          },
          relationship: 'mother',
          isLegal: true,
          isFinancial: true,
        },
        {
          newGuardian: {
            fullName: 'Otávio Fictício Barreto',
            birthDate: nascidoHa(36, hoje),
            cpf: cpfValido(),
            phones: [{ number: '82 98822-3344', whatsapp: false }],
          },
          relationship: 'father',
          isLegal: true,
          isFinancial: false,
        },
      ],
    });
    const mae = mais.guardians.find((g) => g.relationship === 'mother')!.guardian;
    const nova = await cadastrar({
      fullName: 'Aurora Modelo Teste',
      birthDate: nascidoHa(1, hoje),
      sex: 'female',
      cpfPending: true,
      guardians: [{ guardianId: mae.id, relationship: 'mother', isLegal: true, isFinancial: true }],
    });
    return { mais, nova, mae, maeCpf, vinculoPai: mais.guardians.find((g) => g.relationship === 'father')! };
  }

  it('sem termo é a mesma lista do GET /patients: ordem, páginas, filtros e total', async () => {
    await familia();
    await pessoas([
      { fullName: 'Ângela Prado', unidade: 'REC-01' },
      { fullName: 'Érica Melo' },
      { fullName: 'Zélia Ramos', status: 'inactive' },
      ...Array.from({ length: 30 }, (_, i) => ({ fullName: `Pessoa Sintética ${String.fromCharCode(65 + (i % 26))}` })),
    ]);
    for (const filtro of [
      { pageSize: 25 },
      { pageSize: 25, page: 2 },
      { pageSize: 25, page: 9 },
      { status: 'inactive' },
      { status: 'all', pageSize: 100 },
      { initial: 'A' },
      { registeredUnitId: unitId(net, 'REC-01') },
    ]) {
      const query = new URLSearchParams(Object.entries(filtro).map(([k, v]) => [k, String(v)]));
      const antes = PatientPageSchema.parse((await admin.get(`/patients?${query.toString()}`)).body);
      const agora = await lista(filtro);
      expect(agora.items.map((i) => i.id)).toEqual(antes.items.map((i) => i.id));
      expect(agora).toMatchObject({ total: antes.total, page: antes.page, pageSize: antes.pageSize, truncated: false });
      expect(agora.items.every((i) => i.guardianMatch === null)).toBe(true);
      expect(agora.items.map((i) => i.hasPendingIssues)).toEqual(agora.items.map((i) => i.pendingIssues.length > 0));
    }
    // Termo em branco é a lista, não um erro.
    expect((await lista({ query: '   ' })).total).toBe((await lista()).total);
    for (const corpo of [
      { pageSize: 10 },
      { page: 0 },
      { initial: 'Á' },
      { status: 'merged' },
      { query: 'ab' },
      { query: '123' },
    ])
      expectProblem(await admin.post('/patients/directory', corpo), 400, 'validation_failed');
    expect(
      expectProblem(
        await admin.post('/patients/directory', { registeredUnitId: randomUUIDv7() }),
        400,
        'validation_failed',
      ).errors,
    ).toEqual([{ path: 'registeredUnitId', message: 'Unidade não encontrada' }]);
  });

  it('procura pela pessoa e pelo responsável, e diz por quem ela veio', async () => {
    const { mais, nova, mae, maeCpf, vinculoPai } = await familia();
    await cadastrar(adulto(t.clock.now(), { fullName: 'Antônia Amostra Lins', phones: [{ number: '82 98833-4455' }] }));

    // Sem acento e em qualquer ordem: a própria Lúcia primeiro, depois as duas crianças dela, em ordem alfabética.
    const porNome = await lista({ query: 'albuquerque LUCIA' });
    expect(nomes(porNome)).toEqual(['Lúcia Modelo Albuquerque', 'Aurora Modelo Teste', 'Bento Modelo Albuquerque']);
    expect(porNome.total).toBe(3);
    const vindoDaMae = {
      source: 'guardian',
      displayName: 'Lúcia Modelo Albuquerque',
      relationship: 'mother',
      isLegal: true,
    };
    expect(porNome.items.map((i) => i.guardianMatch)).toEqual([null, vindoDaMae, vindoDaMae]);

    // CPF e telefone da mãe, com e sem pontuação: acham também as crianças sem CPF.
    const comPontos = `${maeCpf.slice(0, 3)}.${maeCpf.slice(3, 6)}.${maeCpf.slice(6, 9)}-${maeCpf.slice(9)}`;
    for (const query of [maeCpf, comPontos, '82988112233', '(82) 98811-2233', '+55 82 98811-2233']) {
      const achados = await lista({ query });
      expect(
        achados.items.map((i) => i.id),
        query,
      ).toEqual([mae.id, nova.id, mais.id]);
      expect(achados.items[0]!.cpfHint).toBe(`•••.•••.•••-${maeCpf.slice(9)}`);
      expect(JSON.stringify(achados)).not.toContain(maeCpf);
    }
    // O pai é responsável só do Bento; com o vínculo encerrado, ele deixa de trazer a criança.
    const porPai = await lista({ query: 'Otávio Barreto' });
    expect(
      porPai.items.map((i) => [i.displayName, i.guardianMatch?.source === 'guardian' && i.guardianMatch.relationship]),
    ).toEqual([
      ['Otávio Fictício Barreto', false],
      ['Bento Modelo Albuquerque', 'father'],
    ]);
    expectStatus(
      await admin.post(`/patients/${mais.id}/guardians/${vinculoPai.id}/end`, { reason: 'Encerrado no teste' }),
      200,
    );
    expect(nomes(await lista({ query: 'Otávio Barreto' }))).toEqual(['Otávio Fictício Barreto']);
    // Os filtros valem para quem aparece, não para o responsável.
    expect(nomes(await lista({ query: 'Lúcia Albuquerque', initial: 'B' }))).toEqual(['Bento Modelo Albuquerque']);
  });

  it('a mãe escrita na ficha só vale para o menor, e vem dita como "na ficha"', async () => {
    const hoje = t.clock.now();
    await pessoas([
      { fullName: 'Ícaro Amostra', motherName: 'Quitéria Modelo Farias', birthDate: nascidoHa(3, hoje) },
      { fullName: 'Rute Amostra', motherName: 'Quitéria Modelo Farias', birthDate: nascidoHa(41, hoje) },
      { fullName: 'Sem Nascimento Amostra', motherName: 'Quitéria Modelo Farias' },
    ]);
    const achados = await lista({ query: 'quiteria farias' });
    expect(achados.items.map((i) => [i.displayName, i.guardianMatch])).toEqual([
      ['Ícaro Amostra', { source: 'mother_on_record', displayName: 'Quitéria Modelo Farias' }],
    ]);
  });

  it('pendências do cadastro com o texto; o menor inativo sem outra pendência fica "não conferido"', async () => {
    const { mae } = await familia();
    const completa = await cadastrar({
      fullName: 'Aurélio Modelo Completo',
      birthDate: nascidoHa(9, t.clock.now()),
      sex: 'male',
      cpf: cpfValido(),
      guardians: [{ guardianId: mae.id, relationship: 'mother', isLegal: true, isFinancial: true }],
    });
    const antes = (await lista({ query: 'Aurélio' })).items[0]!;
    expect(antes).toMatchObject({ pendingIssues: [], pendingIssuesChecked: true });
    expectStatus(
      await admin.post(`/patients/${completa.id}/inactivate`, {
        reason: 'other',
        note: 'Inativado no teste',
        version: completa.version,
      }),
      200,
    );
    const todos = await lista({ status: 'all' });
    const item = (nome: string) => todos.items.find((i) => i.displayName === nome)!;
    expect(item('Bento Modelo Albuquerque')).toMatchObject({
      pendingIssues: [{ code: 'cpf_pending_minor', label: 'Menor ainda sem CPF' }],
      pendingIssuesChecked: true,
    });
    expect(item('Lúcia Modelo Albuquerque')).toMatchObject({ pendingIssues: [], pendingIssuesChecked: true });
    expect(item('Aurélio Modelo Completo')).toMatchObject({
      status: 'inactive',
      pendingIssues: [],
      hasPendingIssues: false,
      pendingIssuesChecked: false,
    });
  });

  it('com termo e filtros, o total é o da mesma consulta e as páginas não repetem nem pulam ninguém', async () => {
    await pessoas([
      ...Array.from({ length: 60 }, (_, i) => ({
        fullName: `Homônima Sintética ${String.fromCharCode(65 + (i % 3))}`,
        unidade: i % 2 ? 'REC-01' : 'MCZ-01',
        status: i % 10 === 0 ? ('inactive' as const) : ('active' as const),
      })),
      { fullName: 'Sintética Homônima' },
      { fullName: 'Outra Pessoa' },
    ]);
    const paginas = [];
    for (const page of [1, 2, 3, 4]) paginas.push(await lista({ query: 'homonima sintetica', pageSize: 25, page }));
    expect(paginas.map((p) => p.total)).toEqual([55, 55, 55, 55]);
    expect(paginas.map((p) => p.items.length)).toEqual([25, 25, 5, 0]);
    expect(new Set(paginas.flatMap((p) => p.items.map((i) => i.id))).size).toBe(55);
    // Quem começa pelo termo vem antes.
    expect(paginas[2]!.items.at(-1)!.displayName).toBe('Sintética Homônima');
    const recife = await lista({ query: 'homonima', registeredUnitId: unitId(net, 'REC-01'), pageSize: 100 });
    expect(recife.total).toBe(30);
    expect(recife.items).toHaveLength(30);
    expect((await lista({ query: 'homonima', status: 'inactive' })).total).toBe(6);
    expect((await lista({ query: 'homonima', status: 'all' })).total).toBe(61);
    expect((await lista({ query: 'homonima', initial: 'S' })).total).toBe(1);
  });

  it('sem patients.list: o termo é obrigatório, até 50, sem página seguinte', async () => {
    await pessoas(Array.from({ length: 53 }, () => ({ fullName: 'Repetida Sintética' })));
    const recepcao = await entrar(net.reception.email, net.reception.password);
    for (const corpo of [{}, { query: '  ' }, { initial: 'R' }])
      expect(
        expectProblem(await recepcao.post('/patients/directory', corpo), 400, 'validation_failed').errors,
      ).toMatchObject([{ path: 'query' }]);
    const achados = await lista({ query: 'repetida', pageSize: 100 }, recepcao);
    expect(achados).toMatchObject({ total: 50, truncated: true });
    expect(achados.items).toHaveLength(50);
    expect(
      expectProblem(
        await recepcao.post('/patients/directory', { query: 'repetida', page: 2 }),
        400,
        'validation_failed',
      ).errors,
    ).toMatchObject([{ path: 'page' }]);
    expect(await lista({ query: 'inexistente' }, recepcao)).toMatchObject({ total: 0, truncated: false });
    // Quem tem a lista vê o total de verdade.
    expect(await lista({ query: 'repetida' })).toMatchObject({ total: 53, truncated: false });
  });

  it('divide o limite de buscas, conta o identificador sem resultado e audita sem o termo nem os nomes', async () => {
    const { maeCpf, nova } = await familia();
    const semDono = cpfValido();
    const daqui = net.units.find((u) => u.name === (nova.registeredUnitName ?? ''))!;
    await lista({ query: 'Lúcia Albuquerque', registeredUnitId: daqui.id });
    await lista({ query: maeCpf });
    await lista({ query: semDono });
    await lista({ page: 1, initial: 'B' });
    const buscas = await auditoria('patient.searched');
    // O cadastro da família não busca; ficam só as três desta tela.
    expect(buscas.map((e) => e.changes)).toEqual([
      {
        kind: 'name',
        results: 3,
        truncated: false,
        includeInactive: false,
        dateFilter: false,
        page: 1,
        total: 3,
        throughGuardian: 2,
        unitFilter: true,
        initialFilter: false,
      },
      expect.objectContaining({ kind: 'cpf', total: 3, throughGuardian: 2 }),
      expect.objectContaining({ kind: 'cpf', total: 0, throughGuardian: 0 }),
    ]);
    expect((await auditoria('patient.listed')).map((e) => e.changes)).toEqual([
      { page: 1, pageSize: 50, results: 1, total: 1, status: 'active', unitFilter: false, initialFilter: true },
    ]);
    const texto = JSON.stringify(buscas.map((e) => [e.changes, e.entityLabel, e.entityId]));
    for (const proibido of ['Lúcia', 'lucia', 'Bento', maeCpf, semDono]) expect(texto).not.toContain(proibido);

    await limites({ patientSearchesPerHour: 10, patientIdentifierMissesPerDay: 5 });
    const recepcao = await entrar(net.reception.email, net.reception.password);
    for (let i = 0; i < 5; i += 1) await lista({ query: cpfValido() }, recepcao);
    expectProblem(
      await recepcao.post('/patients/directory', { query: cpfValido() }),
      429,
      'patient.usage_limit_reached',
    );
    // A recusa do identificador também gastou uma busca: sobram quatro das dez.
    for (let i = 0; i < 4; i += 1) await lista({ query: 'Bento' }, recepcao);
    const recusa = expectProblem(
      await recepcao.post('/patients/directory', { query: 'Bento' }),
      429,
      'patient.usage_limit_reached',
    );
    expect(recusa.retryAfterSeconds).toBeGreaterThan(0);
    expectProblem(await recepcao.post('/patients/search', { query: 'Bento' }), 429, 'patient.usage_limit_reached');
  });
});
