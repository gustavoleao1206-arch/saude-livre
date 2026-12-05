import { createHash, randomUUID, randomUUIDv7 } from 'node:crypto';
import {
  formatCpf,
  type Patient,
  PatientDuplicateCheckResultSchema,
  PatientIdentifiersSchema,
  PatientRecentListSchema,
  PatientSchema,
  PatientSearchResultSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  createTestApp,
  expectProblem,
  expectStatus,
  MINUTE,
  type TestApp,
  type TestBrowser,
} from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import {
  createUser,
  expectNoInternalFields,
  signInAdmin,
  signInWith,
  systemRoleIds,
  unitId,
} from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { adulto, chave, cnsValido, cpfValido, criancaComMae, maeNova, nascidoHa } from '../support/patients.js';

/** Cadastro, busca, abertura, "mostrar completo" e alteração de pessoas (M02 2.4), pela API e no sl_test. */
describe('pacientes: cadastro, busca e leitura (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let recepcao: TestBrowser;
  let hoje: Date;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    hoje = t.clock.now();
    net = await seedNetwork(owner, hoje);
    admin = await signInAdmin(t, net);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...recepcao.responses]);
    for (const { route, res } of [...admin.responses, ...recepcao.responses]) {
      // Só as CHAVES do JSON: um valor aleatório (o segredo do MFA, em base32) pode conter "INDEX" por acaso.
      expect(JSON.stringify(res.body ?? null), route).not.toMatch(
        /"[^"]*(?:ciphertext|Index|cpf_index|search_name)[^"]*":/i,
      );
    }
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const criar = async (nav: TestBrowser, corpo: object): Promise<Patient> => {
    const res = await nav.post('/patients', corpo, chave());
    expectStatus(res, 201);
    return PatientSchema.parse(res.body);
  };
  const auditoria = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));
  const tudoDoTenant = async () =>
    JSON.stringify(
      await inTenant(owner, net.tenantId, async (tx) => ({
        patients: await tx.patient.findMany(),
        audit: await tx.auditEvent.findMany(),
        idempotency: await tx.idempotencyKey.findMany(),
        consents: await tx.consentEvent.findMany(),
      })),
      (_k, v: unknown) => (v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v),
    );
  const limites = (data: Record<string, number>) =>
    inTenant(owner, net.tenantId, (tx) => tx.tenant.update({ where: { id: net.tenantId }, data }));

  // ---------------------------------------------------------------- cadastro

  it('criança com a mãe cadastrada junto: vínculo legal, dependente do lado da mãe, pendência e auditoria sem nome', async () => {
    const corpo = criancaComMae(hoje, 4);
    const filho = await criar(recepcao, corpo);
    expect(filho.isMinor).toBe(true);
    expect(filho.age).toBe(4);
    expect(filho.cpfPending).toBe(true);
    expect(filho.cpfHint).toBeNull();
    expect(filho.registeredUnitName).toBeTruthy();
    expect(filho.version).toBe(1);
    expect(filho.pendingIssues.map((p) => p.code)).toEqual(['cpf_pending_minor']);
    expect(filho.guardians).toHaveLength(1);
    const [vinculo] = filho.guardians;
    expect(vinculo).toMatchObject({ relationship: 'mother', isLegal: true, isFinancial: true, legalEffective: true });
    expect(vinculo!.guardian.cpfHint).toMatch(/^•••\.•••\.•••-\d{2}$/);
    expect(vinculo!.guardian.phones).toEqual([{ number: '+5582988771122', whatsapp: true }]);

    const mae = PatientSchema.parse((await recepcao.get(`/patients/${vinculo!.guardian.id}`)).body);
    expect(mae.dependents).toEqual([
      expect.objectContaining({ relationship: 'mother', isLegal: true, legalEffective: true }),
    ]);
    expect(mae.dependents[0]!.dependent.id).toBe(filho.id);
    expect(mae.isPatient).toBe(false);
    expect(mae.pendingIssues).toEqual([]);

    expect((await auditoria('patient.created')).map((e) => e.entityLabel)).toEqual([null, null]);
    expect(await auditoria('patient.guardian_linked')).toHaveLength(1);
    const texto = await tudoDoTenant();
    const cpfMae = (corpo.guardians[0]!.newGuardian as { cpf: string }).cpf;
    // Nada em claro (nem formatado) e nada derivado SEM chave (hash simples) em nenhuma tabela.
    for (const proibido of [
      cpfMae,
      formatCpf(cpfMae),
      createHash('sha256').update(cpfMae).digest('hex'),
      createHash('sha256').update(cpfMae).digest('base64'),
    ]) {
      expect(texto).not.toContain(proibido);
    }
    const audit = JSON.stringify(await inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany()));
    expect(audit).not.toContain(corpo.fullName);
    expect(audit).not.toContain((corpo.guardians[0]!.newGuardian as { fullName: string }).fullName);
  });

  it('campos por papel (decisão 4): CPF para todos, telefone de maior, "ainda sem CPF" só de menor, sexo do paciente', async () => {
    const semCpf = await recepcao.post('/patients', { ...adulto(hoje), cpf: null }, chave());
    expect(expectProblem(semCpf, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['cpf']);

    const semTelefone = await recepcao.post('/patients', { ...adulto(hoje), phones: [] }, chave());
    expect(expectProblem(semTelefone, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['phones']);

    const pendenteAdulto = await recepcao.post('/patients', { ...adulto(hoje), cpf: null, cpfPending: true }, chave());
    expect(expectProblem(pendenteAdulto, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['cpfPending']);

    const semSexo = await recepcao.post('/patients', { ...adulto(hoje), sex: null }, chave());
    expect(expectProblem(semSexo, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['sex']);

    // Pessoa aninhada: o caminho aponta o campo do responsável novo.
    const maeSemTelefone = criancaComMae(hoje, 3);
    (maeSemTelefone.guardians[0]!.newGuardian as Record<string, unknown>).phones = [];
    const aninhado = await recepcao.post('/patients', maeSemTelefone, chave());
    expect(expectProblem(aninhado, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual([
      'guardians.0.newGuardian.phones',
    ]);

    // Estrangeiro com documento não precisa de CPF; o menor usa o telefone do responsável.
    const estrangeiro = await criar(recepcao, {
      ...adulto(hoje),
      cpf: null,
      foreignDocument: { type: 'passport', country: 'pt', number: 'cb-123.456' },
    });
    expect(estrangeiro.foreignDocument).toEqual({ type: 'passport', country: 'PT', hint: '•••56' });
    expect(estrangeiro.pendingIssues).toEqual([]);
    const crianca = await criar(recepcao, criancaComMae(hoje, 2));
    expect(crianca.phones).toEqual([]);
    expect(crianca.pendingIssues.map((p) => p.code)).toEqual(['cpf_pending_minor']);
  });

  it('menor exige responsável legal válido para a idade; adulto não aceita mãe como legal', async () => {
    const semResponsavel = await recepcao.post('/patients', { ...criancaComMae(hoje, 6), guardians: [] }, chave());
    expectProblem(semResponsavel, 422, 'patient.guardian_required');

    const avo = { ...maeNova(hoje), relationship: 'grandparent', isLegal: false, isFinancial: true };
    const soAvo = await recepcao.post('/patients', { ...criancaComMae(hoje, 6), guardians: [avo] }, chave());
    expectProblem(soAvo, 422, 'patient.guardian_required');

    const curador = { ...maeNova(hoje), relationship: 'curator' };
    const curadorDeMenor = await recepcao.post(
      '/patients',
      { ...criancaComMae(hoje, 6), guardians: [maeNova(hoje), curador] },
      chave(),
    );
    expect(expectProblem(curadorDeMenor, 422, 'patient.guardian_invalid').errors?.[0]?.path).toBe(
      'guardians.1.relationship',
    );

    const maeDeAdulto = await recepcao.post('/patients', { ...adulto(hoje), guardians: [maeNova(hoje)] }, chave());
    expect(expectProblem(maeDeAdulto, 422, 'patient.guardian_invalid').errors?.[0]?.path).toBe(
      'guardians.0.relationship',
    );

    // Adulto curatelado: curador legal vale; a avó entra como financeira em qualquer idade.
    const curatelado = await criar(recepcao, {
      ...adulto(hoje),
      guardians: [curador, { ...avo, newGuardian: { ...adulto(hoje), isPatient: false } }],
    });
    expect(curatelado.guardians.map((g) => [g.relationship, g.legalEffective])).toEqual([
      ['curator', true],
      ['grandparent', false],
    ]);
  });

  it('CPF único na rede (inclusive na pessoa aninhada) e Idempotency-Key obrigatório, sem dado pessoal guardado', async () => {
    const primeiro = await criar(recepcao, adulto(hoje));
    const linha = await inTenant(owner, net.tenantId, (tx) =>
      tx.patient.findUniqueOrThrow({ where: { id: primeiro.id } }),
    );
    const cpf = (await recepcao.post(`/patients/${primeiro.id}/reveal-identifiers`)).body as { cpf: string };

    const repetido = await recepcao.post('/patients', adulto(hoje, { cpf: formatCpf(cpf.cpf) }), chave());
    const problema = expectProblem(repetido, 409, 'patient.cpf_duplicate');
    expect(problema.existingId).toBe(primeiro.id);
    expect(problema.errors?.map((e) => e.path)).toEqual(['cpf']);

    const aninhado = criancaComMae(hoje, 3);
    (aninhado.guardians[0]!.newGuardian as Record<string, unknown>).cpf = cpf.cpf;
    const problemaAninhado = expectProblem(
      await recepcao.post('/patients', aninhado, chave()),
      409,
      'patient.cpf_duplicate',
    );
    expect(problemaAninhado.errors?.map((e) => e.path)).toEqual(['guardians.0.newGuardian.cpf']);

    const cns = cnsValido();
    await criar(recepcao, adulto(hoje, { cns }));
    expectProblem(await recepcao.post('/patients', adulto(hoje, { cns }), chave()), 409, 'patient.cns_duplicate');

    // Sem a chave: recusado antes de gravar.
    const semChave = await recepcao.post('/patients', adulto(hoje));
    expect(expectProblem(semChave, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['Idempotency-Key']);
    // Mesma chave e mesmo corpo: devolve o mesmo cadastro (relido), sem criar outro.
    const corpo = adulto(hoje);
    const key = randomUUID();
    const r1 = await recepcao.post('/patients', corpo, { headers: { 'Idempotency-Key': key } });
    const r2 = await recepcao.post('/patients', corpo, { headers: { 'Idempotency-Key': key } });
    expectStatus(r1, 201);
    expectStatus(r2, 201);
    expect((r2.body as Patient).id).toBe((r1.body as Patient).id);
    const chaves = await inTenant(owner, net.tenantId, (tx) => tx.idempotencyKey.findMany({ where: { key } }));
    expect(chaves).toHaveLength(1);
    expect(chaves[0]!.response).toBeNull();
    expect(chaves[0]!.createdId).toBe((r1.body as Patient).id);
    expect(linha.cpfCiphertext).not.toBeNull();
  });

  it('provável duplicidade: aviso antes de salvar, recusa sem confirmação e cadastro confirmado auditado', async () => {
    const existente = await criar(recepcao, adulto(hoje, { motherName: 'Rita Gomes de Sá' }));
    const gemeo = { ...adulto(hoje), birthDate: existente.birthDate, motherName: 'Rita Gomes de Sa' };
    gemeo.fullName = `${existente.fullName.split(' ')[0]} Gêmeo Feitosa`;

    const check = await recepcao.post('/patients/duplicate-check', {
      fullName: existente.fullName,
      birthDate: existente.birthDate,
    });
    const resultado = PatientDuplicateCheckResultSchema.parse(check.body);
    expect(resultado.exact).toBeNull();
    expect(resultado.possible).toEqual([
      expect.objectContaining({ id: existente.id, reason: 'name_and_birth_date', displayName: existente.displayName }),
    ]);

    const recusa = expectProblem(await recepcao.post('/patients', gemeo, chave()), 409, 'patient.possible_duplicate');
    expect(recusa.duplicates).toEqual([expect.objectContaining({ id: existente.id, reason: 'birth_date_and_mother' })]);

    const confirmado = await criar(recepcao, { ...gemeo, acknowledgedDuplicateIds: [existente.id] });
    const [evento] = await auditoria('patient.duplicate_acknowledged');
    expect(evento).toMatchObject({ entityId: confirmado.id, entityLabel: null });
    expect(evento!.changes).toEqual({ candidates: [existente.id], reasons: ['birth_date_and_mother'] });

    // Mesmo identificador: `exact` (cadastro bloqueado), com o próprio excluído na edição.
    const revelado = (await recepcao.post(`/patients/${existente.id}/reveal-identifiers`)).body as { cpf: string };
    const exato = PatientDuplicateCheckResultSchema.parse(
      (await recepcao.post('/patients/duplicate-check', { fullName: 'Outro Nome', cpf: revelado.cpf })).body,
    );
    expect(exato.exact).toMatchObject({ id: existente.id, reason: 'cpf' });
    const propria = PatientDuplicateCheckResultSchema.parse(
      (
        await recepcao.post('/patients/duplicate-check', {
          fullName: existente.fullName,
          birthDate: existente.birthDate,
          cpf: revelado.cpf,
          excludeId: existente.id,
        })
      ).body,
    );
    expect(propria).toEqual({ exact: null, possible: [] });
  });

  // ---------------------------------------------------------------- busca

  it('busca por nome (sem acento), CPF, CNS, telefone e documento; inativos só com o filtro; auditoria sem o termo', async () => {
    const cns = cnsValido();
    const pessoa = await criar(
      recepcao,
      adulto(hoje, {
        fullName: 'Conceição Araújo Lins',
        socialName: 'Ceça Lins',
        cns,
        phones: [{ number: '(81) 99123-4567', whatsapp: false }],
      }),
    );
    const outra = await criar(recepcao, adulto(hoje, { fullName: 'Conceição Barreto Albuquerque' }));
    const busca = async (corpo: object) => {
      const res = await recepcao.post('/patients/search', corpo);
      expectStatus(res, 200);
      return PatientSearchResultSchema.parse(res.body);
    };
    const nomes = (r: { items: { id: string }[] }) => r.items.map((i) => i.id);

    expect(nomes(await busca({ query: 'conceicao araujo' }))).toEqual([pessoa.id]);
    expect(nomes(await busca({ query: 'CEÇA' }))).toEqual([pessoa.id]);
    expect(new Set(nomes(await busca({ query: 'Conceição' })))).toEqual(new Set([pessoa.id, outra.id]));
    const porNome = await busca({ query: 'Lins' });
    expect(porNome.items[0]).toMatchObject({ id: pessoa.id, displayName: 'Ceça Lins', isMinor: false });
    expect(JSON.stringify(porNome)).not.toContain('Araújo');

    const { cpf } = (await recepcao.post(`/patients/${pessoa.id}/reveal-identifiers`)).body as { cpf: string };
    expect(nomes(await busca({ query: formatCpf(cpf) }))).toEqual([pessoa.id]);
    expect(nomes(await busca({ query: cns }))).toEqual([pessoa.id]);
    expect(nomes(await busca({ query: '81991234567' }))).toEqual([pessoa.id]);
    expect(nomes(await busca({ query: '+55 81 99123-4567' }))).toEqual([pessoa.id]);
    expect(nomes(await busca({ query: 'Conceição', birthDate: nascidoHa(10, hoje) }))).toEqual([]);

    const estrangeiro = await criar(
      recepcao,
      adulto(hoje, { cpf: null, foreignDocument: { type: 'rnm', country: 'VE', number: 'V1234567' } }),
    );
    expect(nomes(await busca({ foreignDocument: { type: 'rnm', country: 've', number: 'v123-4567' } }))).toEqual([
      estrangeiro.id,
    ]);

    expectStatus(
      await recepcao.post(`/patients/${outra.id}/inactivate`, { reason: 'titular_request', version: outra.version }),
      200,
    );
    expect(nomes(await busca({ query: 'Conceição' }))).toEqual([pessoa.id]);
    expect(new Set(nomes(await busca({ query: 'Conceição', includeInactive: true })))).toEqual(
      new Set([pessoa.id, outra.id]),
    );

    expect(
      expectProblem(await recepcao.post('/patients/search', { query: 'ab' }), 400, 'validation_failed').errors?.[0]
        ?.path,
    ).toBe('query');
    expectProblem(await recepcao.post('/patients/search', { query: '12345' }), 400, 'validation_failed');

    const eventos = await auditoria('patient.searched');
    expect(eventos.map((e) => (e.changes as { kind: string }).kind)).toEqual(
      expect.arrayContaining(['name', 'cpf', 'cns', 'phone', 'foreign_document']),
    );
    const texto = JSON.stringify(eventos);
    for (const termo of ['onceic', 'Lins', cpf, cns, '99123']) expect(texto).not.toContain(termo);
  });

  it('até 50 resultados sem página seguinte (`truncated`)', async () => {
    const unidade = unitId(net, 'MCZ-01');
    await inTenant(owner, net.tenantId, (tx) =>
      tx.patient.createMany({
        data: Array.from({ length: 55 }, (_, i) => ({
          tenantId: net.tenantId,
          id: randomUUIDv7(),
          fullName: `Pessoa Sintética Truncada ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`,
          nameKey: `pessoa sintetica truncada ${i}`,
          searchName: `pessoa sintetica truncada ${i}`,
          registeredUnitId: unidade,
        })),
      }),
    );
    const res = PatientSearchResultSchema.parse((await recepcao.post('/patients/search', { query: 'truncada' })).body);
    expect(res.items).toHaveLength(50);
    expect(res.truncated).toBe(true);
  });

  it('limites por usuário gravados no banco: buscas por hora e identificadores sem resultado por dia', async () => {
    await limites({ patientSearchesPerHour: 10, patientIdentifierMissesPerDay: 5 });
    for (let i = 0; i < 5; i += 1) {
      expectStatus(await recepcao.post('/patients/search', { query: cpfValido() }), 200);
    }
    // Sexta busca por identificador: recusada mesmo que fosse encontrar alguém.
    const miss = await recepcao.post('/patients/search', { query: cpfValido() });
    const problema = expectProblem(miss, 429, 'patient.usage_limit_reached');
    expect(problema.retryAfterSeconds).toBeGreaterThan(0);
    expect(miss.headers['retry-after']).toBe(String(problema.retryAfterSeconds));
    // Nome ainda passa até o limite por hora (10, contando as 6 tentativas acima).
    for (let i = 0; i < 4; i += 1) expectStatus(await recepcao.post('/patients/search', { query: 'Maria' }), 200);
    expectProblem(await recepcao.post('/patients/search', { query: 'Maria' }), 429, 'patient.usage_limit_reached');
    expectProblem(await recepcao.post('/patients/search', { query: 'Maria' }), 429, 'patient.usage_limit_reached');
    // Outro usuário tem os próprios contadores.
    expectStatus(await admin.post('/patients/search', { query: 'Maria' }), 200);
    // Uma vez por janela e tipo na auditoria, como recusa.
    const eventos = await auditoria('patient.usage_limit_reached');
    expect(eventos.map((e) => [(e.changes as { bucket: string }).bucket, e.outcome])).toEqual([
      ['identifier_miss', 'denied'],
      ['patient_search', 'denied'],
    ]);
    // Na hora seguinte o limite libera (nova sessão: a anterior expira por inatividade). Os contadores
    // são do usuário, não da sessão.
    t.clock.advance(61 * MINUTE);
    const novaSessao = await signInWith(t, net.reception.email, net.reception.password);
    expectStatus(await novaSessao.post('/patients/search', { query: 'Maria' }), 200);
  });

  // ---------------------------------------------------------------- abertura

  it('abrir: "últimos abertos", `patient.viewed` a cada 15 minutos e limite de cadastros diferentes por dia', async () => {
    await limites({ patientViewsPerDay: 20 });
    const pessoas: Patient[] = [];
    for (let i = 0; i < 21; i += 1) pessoas.push(await criar(admin, adulto(hoje)));
    for (const p of pessoas.slice(0, 20)) {
      t.clock.advance(1000);
      expectStatus(await recepcao.get(`/patients/${p.id}`), 200);
    }
    expectProblem(await recepcao.get(`/patients/${pessoas[20]!.id}`), 429, 'patient.usage_limit_reached');
    // Reabrir um já contado não conta de novo.
    t.clock.advance(1000);
    expectStatus(await recepcao.get(`/patients/${pessoas[3]!.id}`), 200);

    const recentes = PatientRecentListSchema.parse((await recepcao.get('/patients/recent')).body);
    expect(recentes.items).toHaveLength(20);
    expect(recentes.items[0]!.id).toBe(pessoas[3]!.id);
    expect(recentes.items.some((i) => i.id === pessoas[20]!.id)).toBe(false);

    const vistos = (await auditoria('patient.viewed')).filter((e) => e.entityId === pessoas[3]!.id);
    expect(vistos).toHaveLength(1);
    t.clock.advance(16 * MINUTE);
    expectStatus(await recepcao.get(`/patients/${pessoas[3]!.id}`), 200);
    expect((await auditoria('patient.viewed')).filter((e) => e.entityId === pessoas[3]!.id)).toHaveLength(2);

    expectProblem(await recepcao.get(`/patients/${randomUUID()}`), 404, 'resource.not_found');
    // Link de outro site aberto como navegação (sem o cabeçalho): não grava nada em nome do usuário.
    expectProblem(
      await recepcao.get(`/patients/${pessoas[5]!.id}`, { csrf: false, headers: { 'Sec-Fetch-Site': 'cross-site' } }),
      403,
      'auth.csrf_failed',
    );
  });

  it('"mostrar completo": permissão própria, auditado e limitado', async () => {
    const roles = await systemRoleIds(owner, net.tenantId);
    const { browser: auditor } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: roles.auditor, unitId: null }] },
      { login: true },
    );
    const cns = cnsValido();
    const pessoa = await criar(recepcao, adulto(hoje, { cns }));
    expect(pessoa.cnsHint).toBe(`••• •••• •••• ••${cns.slice(-2)}`);
    expectStatus(await auditor!.get(`/patients/${pessoa.id}`), 200);
    expectProblem(await auditor!.post(`/patients/${pessoa.id}/reveal-identifiers`), 403, 'access.forbidden');

    const res = await recepcao.post(`/patients/${pessoa.id}/reveal-identifiers`);
    const ids = PatientIdentifiersSchema.parse(res.body);
    expect(ids.cns).toBe(cns);
    expect(pessoa.cpfHint).toBe(`•••.•••.•••-${ids.cpf!.slice(-2)}`);
    expect(res.headers['cache-control']).toBe('no-store');
    const [evento] = await auditoria('patient.identifiers_revealed');
    expect(evento).toMatchObject({ entityId: pessoa.id, changes: { fields: ['cpf', 'cns'] } });
    expect(JSON.stringify(evento)).not.toContain(ids.cpf);

    await limites({ identifierRevealsPerHour: 5, identifierRevealsPerDay: 10 });
    for (let i = 0; i < 4; i += 1) expectStatus(await recepcao.post(`/patients/${pessoa.id}/reveal-identifiers`), 200);
    expectProblem(await recepcao.post(`/patients/${pessoa.id}/reveal-identifiers`), 429, 'patient.usage_limit_reached');
  });

  // ---------------------------------------------------------------- alteração

  it('alteração: trava otimista, só os campos enviados, auditoria com os nomes dos campos e exigências no campo alterado', async () => {
    const pessoa = await criar(recepcao, adulto(hoje));
    const alterado = PatientSchema.parse(
      (
        await recepcao.patch(`/patients/${pessoa.id}`, {
          socialName: 'Nome Social Exibido',
          phones: [{ number: '82 98877-1122', whatsapp: true }, { number: '82 3333-4444' }],
          version: pessoa.version,
        })
      ).body,
    );
    expect(alterado.version).toBe(2);
    expect(alterado.displayName).toBe('Nome Social Exibido');
    expect(alterado.fullName).toBe(pessoa.fullName);
    const [evento] = await auditoria('patient.updated');
    expect(evento!.changes).toEqual({ fields: ['phones', 'socialName'] });

    const antiga = await recepcao.patch(`/patients/${pessoa.id}`, {
      notes: 'Prefere ser chamada pelo nome social',
      version: 1,
    });
    expect(expectProblem(antiga, 409, 'resource.version_conflict').errors?.[0]?.path).toBe('version');

    const semCpf = await recepcao.patch(`/patients/${pessoa.id}`, { cpf: null, version: 2 });
    expect(expectProblem(semCpf, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['cpf']);
    const semTelefone = await recepcao.patch(`/patients/${pessoa.id}`, { phones: [], version: 2 });
    expect(expectProblem(semTelefone, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['phones']);

    // Trocar o CPF exige o número novo completo; o repetido de outra pessoa é recusado.
    const outra = await criar(recepcao, adulto(hoje));
    const { cpf: cpfOutra } = (await recepcao.post(`/patients/${outra.id}/reveal-identifiers`)).body as { cpf: string };
    expectProblem(
      await recepcao.patch(`/patients/${pessoa.id}`, { cpf: cpfOutra, version: 2 }),
      409,
      'patient.cpf_duplicate',
    );
    const novoCpf = cpfValido();
    const trocado = PatientSchema.parse(
      (await recepcao.patch(`/patients/${pessoa.id}`, { cpf: novoCpf, version: 2 })).body,
    );
    expect(trocado.cpfHint).toBe(`•••.•••.•••-${novoCpf.slice(-2)}`);

    // Pessoa inativa não é editada.
    expectStatus(
      await recepcao.post(`/patients/${outra.id}/inactivate`, {
        reason: 'other',
        note: 'Teste de inativação',
        version: 1,
      }),
      200,
    );
    expectProblem(
      await recepcao.patch(`/patients/${outra.id}`, { notes: 'Teste', version: 2 }),
      409,
      'patient.inactive',
    );
  });

  it('nova data de nascimento que torna menor: exige o responsável na mesma alteração (0.3.1)', async () => {
    const pessoa = await criar(recepcao, adulto(hoje));
    const menor = nascidoHa(12, hoje);
    expectProblem(
      await recepcao.patch(`/patients/${pessoa.id}`, { birthDate: menor, version: 1 }),
      422,
      'patient.guardian_required',
    );
    const corrigido = PatientSchema.parse(
      (await recepcao.patch(`/patients/${pessoa.id}`, { birthDate: menor, guardians: [maeNova(hoje)], version: 1 }))
        .body,
    );
    expect(corrigido.isMinor).toBe(true);
    expect(corrigido.guardians).toEqual([expect.objectContaining({ relationship: 'mother', legalEffective: true })]);
    expect(corrigido.pendingIssues).toEqual([]);
  });

  it('auditoria sem nome gravado: o nome exibido aparece na leitura só para quem tem patients.read', async () => {
    const pessoa = await criar(recepcao, adulto(hoje, { socialName: 'Nome Social na Auditoria' }));
    const papel = await admin.post('/roles', {
      name: 'Só auditoria',
      scope: 'network',
      permissions: ['admin.audit.read'],
    });
    expectStatus(papel, 201);
    const { browser: auditor } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: (papel.body as { id: string }).id, unitId: null }] },
      { login: true },
    );
    const ler = async (nav: TestBrowser) => {
      const res = await nav.get(`/audit-events?entityType=patient&entityId=${pessoa.id}`);
      expectStatus(res, 200);
      return (res.body as { items: { action: string; entityLabel: string | null }[] }).items;
    };
    const doAdmin = await ler(admin);
    expect(doAdmin.find((e) => e.action === 'patient.created')?.entityLabel).toBe('Nome Social na Auditoria');
    const doAuditor = await ler(auditor!);
    expect(doAuditor.length).toBeGreaterThan(0);
    expect(doAuditor.every((e) => e.entityLabel === 'Paciente')).toBe(true);
    const gravado = await auditoria('patient.created');
    expect(gravado.every((e) => e.entityLabel === null)).toBe(true);
    // S3: na lista geral (sem filtrar um cadastro), nem quem tem patients.read vê os nomes.
    const geral = (await admin.get('/audit-events?action=patient.created')).body as {
      items: { entityLabel: string | null }[];
    };
    expect(geral.items.length).toBeGreaterThan(0);
    expect(geral.items.every((e) => e.entityLabel === 'Paciente')).toBe(true);
  });

  it('revisão final (S1, S2, S4, S8, S9): consultas sem atalho em volta dos limites e da auditoria', async () => {
    await limites({ patientSearchesPerHour: 10, patientIdentifierMissesPerDay: 5 });
    // S1: a conferência de duplicidade conta como busca e, sem resultado, no limite de identificadores.
    for (let i = 0; i < 5; i += 1) {
      expectStatus(
        await recepcao.post('/patients/duplicate-check', { fullName: 'Pessoa Qualquer', cpf: cpfValido() }),
        200,
      );
    }
    expectProblem(
      await recepcao.post('/patients/duplicate-check', { fullName: 'Pessoa Qualquer', cpf: cpfValido() }),
      429,
      'patient.usage_limit_reached',
    );
    const kinds = (await auditoria('patient.searched')).map((e) => (e.changes as { kind: string }).kind);
    expect(kinds.filter((k) => k === 'duplicate_check')).toHaveLength(5);
    // S1: cadastro que falharia por outra regra não revela se o CPF existe.
    const existente = await criar(admin, adulto(hoje));
    const { cpf } = (await admin.post(`/patients/${existente.id}/reveal-identifiers`)).body as { cpf: string };
    expectProblem(
      await admin.post('/patients', { ...criancaComMae(hoje, 5), guardians: [], cpfPending: false, cpf }, chave()),
      422,
      'patient.guardian_required',
    );
    // S2: alteração vazia e reativação de ativo não devolvem o cadastro.
    const semMudanca = await admin.patch(`/patients/${existente.id}`, { isPatient: existente.isPatient, version: 1 });
    expect(expectProblem(semMudanca, 400, 'validation_failed').errors?.[0]?.message).toBe(
      'Nenhuma alteração para salvar',
    );
    expect(JSON.stringify(semMudanca.body)).not.toContain(existente.fullName);
    expectProblem(await admin.post(`/patients/${existente.id}/reactivate`, { version: 1 }), 400, 'validation_failed');
    // S4: "a a a" não é busca por nome; telefone sem resultado conta como identificador.
    expectProblem(await admin.post('/patients/search', { query: 'a a a' }), 400, 'validation_failed');
    expectStatus(await admin.post('/patients/search', { query: '82 3456-7890' }), 200);
    const misses = await inTenant(owner, net.tenantId, (tx) =>
      tx.usageCounter.findMany({ where: { bucket: 'identifier_miss' } }),
    );
    expect(misses.reduce((acc, r) => acc + r.count, 0)).toBe(6);
    // S9: papel com "cadastrar" ou "mostrar documentos" sem "consultar" é recusado.
    expectProblem(
      await admin.post('/roles', {
        name: 'Só mostra documentos',
        scope: 'unit',
        permissions: ['patients.identifiers.reveal'],
      }),
      400,
      'validation_failed',
    );
  });

  it('revisão final (S8): autorização do próprio titular exige nascimento; quem tem responsável legal não perde a data', async () => {
    const pagador = await criar(recepcao, { ...adulto(hoje), isPatient: false, birthDate: null, sex: null });
    const publicar = async () => {
      const draft = await admin.post('/consent-terms', {
        purpose: 'promotions',
        body: 'Texto fictício de promoções para o teste.',
      });
      return ((await admin.post(`/consent-terms/${(draft.body as { id: string }).id}/publish`)).body as { id: string })
        .id;
    };
    const termId = await publicar();
    const res = await recepcao.post(
      `/patients/${pagador.id}/consents`,
      { purpose: 'promotions', channels: ['sms'], termId, givenBy: 'self', method: 'verbal_in_person' },
      chave(),
    );
    expect(expectProblem(res, 400, 'validation_failed').errors?.[0]?.path).toBe('givenBy');
    const filho = await criar(recepcao, criancaComMae(hoje, 9));
    expect(
      expectProblem(
        await recepcao.patch(`/patients/${filho.id}`, { birthDate: null, version: 1 }),
        400,
        'validation_failed',
      ).errors?.map((e) => e.path),
    ).toContain('birthDate');
  });

  it('cadastro é da rede: a gerente da REC encontra e abre a pessoa cadastrada na MCZ', async () => {
    const pessoa = await criar(recepcao, adulto(hoje));
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    const REC = unitId(net, 'REC-01');
    const res = await gerente.get(`/patients/${pessoa.id}`, { headers: { 'X-Unit-Id': REC } });
    expectStatus(res, 200);
    expect((res.body as Patient).registeredUnitName).toBe(pessoa.registeredUnitName);
    // Decisão 14 (Etapa 4): o Caixa consulta pacientes (pagador e beneficiário); o Aplicador continua sem.
    const ids = await systemRoleIds(owner, net.tenantId);
    const caixa = await createUser(
      t,
      admin,
      { memberships: [{ roleId: ids.cashier, unitId: unitId(net, 'MCZ-01') }] },
      { login: true },
    );
    expectStatus(await caixa.browser!.get(`/patients/${pessoa.id}`), 200);
    const aplicador = await createUser(
      t,
      admin,
      { memberships: [{ roleId: ids.vaccinator, unitId: unitId(net, 'MCZ-01') }] },
      { login: true },
    );
    expectProblem(await aplicador.browser!.get(`/patients/${pessoa.id}`), 403, 'access.forbidden');
  });
});
