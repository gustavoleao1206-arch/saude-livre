import { ApplicationOptionsSchema, ProfessionalRegistryViewSchema, VaccineApplicationSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PiiCipher } from '../../src/core/crypto/pii.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/** CNS fictício e válido (provisório, começa com 9). */
const CNS = '987654321098766';
const CNS_COM_ESPACOS = '987 6543 2109 8766';

/**
 * Envio à RNDS, F1 (contratos 0.22.0; .ai/architecture/M08-datasus.md): o CNS do vacinador no registro profissional,
 * cifrado, só com a dica na saída e fora da auditoria; a aplicação guarda a cópia do texto cifrado (sl_test).
 */
describe('CNS do vacinador: registro profissional e cópia na aplicação (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    unidade = net.manager.unitIds[0]!;
    const legalEntityId = (
      await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }))
    ).legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    com = await semearComercial(admin, 'A', unidade, legalEntityId, sup.vacinaId, familia);
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses]);
    // O número nunca sai inteiro em resposta nenhuma.
    for (const { res } of [...admin.responses, ...gerente.responses])
      expect(JSON.stringify(res.body ?? null)).not.toContain(CNS);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const url = () => `/users/${net.manager.id}/professional-registry`;
  const registro = (extra: Record<string, unknown> = {}) => ({
    registry: { council: 'COREN', number: '123456', uf: 'AL', ...extra },
  });
  const linha = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.professionalRegistry.findUnique({
        where: { tenantId_userId: { tenantId: net.tenantId, userId: net.manager.id } },
      }),
    );
  const dica = (body: unknown) => ProfessionalRegistryViewSchema.parse(body).registry?.cnsHint;

  async function aplicar(): Promise<string> {
    const opcoes = await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${com.direitoId}`);
    expectStatus(opcoes, 200);
    const o = ApplicationOptionsSchema.parse(opcoes.body);
    const res = await gerente.post(
      '/applications',
      {
        unitId: unidade,
        entitlementId: com.direitoId,
        lotId: o.lots[0]!.lotId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: o.screening.version,
        screening: o.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      chave(),
    );
    expectStatus(res, 201);
    return VaccineApplicationSchema.parse(res.body).id;
  }

  it('grava cifrado e devolve só a dica; ausente mantém o mesmo texto cifrado; nulo remove; a auditoria não leva o número', async () => {
    const gravado = await admin.put(url(), registro({ cns: CNS_COM_ESPACOS }));
    expectStatus(gravado, 200);
    expect(dica(gravado.body)).toBe('••• •••• •••• ••66');
    expect(dica((await admin.get(url())).body)).toBe('••• •••• •••• ••66');

    // No banco: cifrado, preso ao usuário (abre com ele e com nenhum outro).
    const cifrado = (await linha())!.cnsCiphertext!;
    expect(Buffer.from(cifrado).toString('latin1')).not.toContain(CNS);
    const pii = t.app.get(PiiCipher);
    expect(pii.openProfessionalCns({ tenantId: net.tenantId, userId: net.manager.id }, cifrado)).toBe(CNS);
    expect(() => pii.openProfessionalCns({ tenantId: net.tenantId, userId: net.admin.id }, cifrado)).toThrow();

    // A tela que só conhece o conselho (sem `cns`) não apaga o CNS nem troca o texto cifrado.
    const semCns = await admin.put(url(), registro({ number: '654321' }));
    expectStatus(semCns, 200);
    expect(dica(semCns.body)).toBe('••• •••• •••• ••66');
    expect(Buffer.from((await linha())!.cnsCiphertext!).equals(Buffer.from(cifrado))).toBe(true);

    // CNS inválido: recusado, nada muda.
    expectProblem(await admin.put(url(), registro({ cns: '987654321098767' })), 400, 'validation_failed');
    expect(Buffer.from((await linha())!.cnsCiphertext!).equals(Buffer.from(cifrado))).toBe(true);

    // Vazio (ou nulo) remove só o CNS; o registro continua.
    const removido = await admin.put(url(), registro({ cns: '' }));
    expectStatus(removido, 200);
    expect(ProfessionalRegistryViewSchema.parse(removido.body).registry).toMatchObject({
      number: '123456',
      cnsHint: null,
    });
    expect((await linha())!.cnsCiphertext).toBeNull();

    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({
        where: { action: 'user.professional_registry_updated', entityId: net.manager.id },
        orderBy: { occurredAt: 'asc' },
      }),
    );
    expect(eventos.map((e) => (e.changes as { cnsChanged?: boolean }).cnsChanged)).toEqual([true, false, true]);
    expect(JSON.stringify(eventos)).not.toContain(CNS);
  });

  it('a aplicação guarda a cópia do CNS cifrado do registro em vigor; sem CNS, nenhuma', async () => {
    expectStatus(await admin.put(url(), registro({ cns: CNS })), 200);
    const comCns = await aplicar();
    const doRegistro = (await linha())!.cnsCiphertext!;
    const aplicacao = await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccineApplication.findUniqueOrThrow({ where: { id: comCns } }),
    );
    expect(Buffer.from(aplicacao.vaccinatorCnsCiphertext!).equals(Buffer.from(doRegistro))).toBe(true);
    expect(
      t.app
        .get(PiiCipher)
        .openProfessionalCns({ tenantId: net.tenantId, userId: net.manager.id }, aplicacao.vaccinatorCnsCiphertext!),
    ).toBe(CNS);

    // A cópia fica com a aplicação: remover o CNS do registro depois não muda a aplicação já feita.
    expectStatus(await admin.put(url(), registro({ cns: null })), 200);
    const depois = await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccineApplication.findUniqueOrThrow({ where: { id: comCns } }),
    );
    expect(Buffer.from(depois.vaccinatorCnsCiphertext!).equals(Buffer.from(doRegistro))).toBe(true);
  });

  it('aplicar sem CNS continua permitido (a fila da RNDS é que vai esperar por ele)', async () => {
    expectStatus(await admin.put(url(), registro()), 200);
    const id = await aplicar();
    const aplicacao = await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccineApplication.findUniqueOrThrow({ where: { id } }),
    );
    expect(aplicacao.vaccinatorCnsCiphertext).toBeNull();
  });
});
