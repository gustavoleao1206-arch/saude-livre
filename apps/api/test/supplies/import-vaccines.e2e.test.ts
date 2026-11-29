import { normalizeCatalogName, rndsImmunobiological } from '@sl/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { IMPORT_ORIGIN, importVaccines } from '../../src/scripts/catalog/import-vaccines.js';
import { SBIM_2026_PRIVATE_VACCINES, SBIM_2026_SIPNI_CODES } from '../../src/scripts/catalog/sbim-2026.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';

/** Importação das vacinas SBIm 2026/2027 da rede privada (catalog:import-vaccines), no sl_test. */
describe('catálogo: importação das vacinas SBIm 2026/2027 (sl_test)', () => {
  let owner: PrismaClient;
  let net: NetworkFixture;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    net = await seedNetwork(owner);
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const importar = (dryRun = false) =>
    runInTenantTransaction(owner, { tenantId: net.tenantId }, (tx) =>
      importVaccines(tx, net.tenantId, SBIM_2026_PRIVATE_VACCINES, { dryRun }),
    );

  it('cadastra as 29 com auditoria; a prévia não grava; rodar de novo e nome já existente não duplicam', async () => {
    expect(SBIM_2026_PRIVATE_VACCINES).toHaveLength(29);
    // Uma vacina com o mesmo nome (em outra grafia) já existe: fica como está e só ganha a linha do cartão.
    await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccine.create({
        data: {
          tenantId: net.tenantId,
          name: 'FEBRE AMARELA',
          nameKey: normalizeCatalogName('FEBRE AMARELA'),
          route: 'subcutaneous',
        },
      }),
    );

    const previa = await importar(true);
    expect(previa).toMatchObject({ grouped: ['FEBRE AMARELA'], skipped: [] });
    expect(previa.created).toHaveLength(28);
    expect(await inTenant(owner, net.tenantId, (tx) => tx.vaccine.count())).toBe(1);

    const primeira = await importar();
    expect(primeira.created).toHaveLength(28);
    expect(primeira.grouped).toEqual(['FEBRE AMARELA']);
    const segunda = await importar();
    expect(segunda).toMatchObject({ created: [], grouped: [] });
    expect(segunda.skipped).toHaveLength(29);

    const vacinas = await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccine.findMany({ select: { name: true, abbreviation: true, route: true, cardGroup: true, status: true } }),
    );
    expect(vacinas).toHaveLength(29);
    expect(vacinas).toContainEqual({
      name: 'Rotavírus pentavalente',
      abbreviation: 'RV5',
      route: 'oral',
      cardGroup: 'rotavirus',
      status: 'active',
    });
    expect(vacinas).toContainEqual(expect.objectContaining({ name: 'FEBRE AMARELA', cardGroup: 'yellow_fever' }));
    expect(vacinas).toContainEqual(expect.objectContaining({ name: 'Meningocócica C conjugada', cardGroup: null }));
    const combinadas = await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccine.findMany({ where: { alsoCovers: { isEmpty: false } }, select: { name: true, alsoCovers: true } }),
    );
    expect(combinadas).toEqual(
      expect.arrayContaining([
        { name: 'Hexavalente acelular (DTPa-HB-VIP-Hib)', alsoCovers: ['hepatitis_b'] },
        { name: 'Tetraviral (sarampo, caxumba, rubéola e varicela)', alsoCovers: ['varicella'] },
        { name: 'Hepatites A e B', alsoCovers: ['hepatitis_a', 'hepatitis_b'] },
      ]),
    );
    expect(combinadas).toHaveLength(3);
    const linha = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'vaccine.updated' } }),
    );
    expect(linha.map((e) => e.changes)).toEqual([
      {
        before: { cardGroup: null, sipniCode: null },
        after: { cardGroup: 'yellow_fever', sipniCode: '14' },
        origin: IMPORT_ORIGIN,
      },
    ]);
    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'vaccine.created' } }),
    );
    expect(eventos).toHaveLength(28);
    expect(
      eventos.every((e) => e.actorUserId === null && (e.changes as { origin?: string }).origin === IMPORT_ORIGIN),
    ).toBe(true);
  });

  it('código do SI-PNI (0.22.2): os da lista existem e estão ativos na tabela da RNDS; só preenche onde falta', async () => {
    const nomes = new Set(SBIM_2026_PRIVATE_VACCINES.map((v) => v.name));
    for (const [nome, codigo] of Object.entries(SBIM_2026_SIPNI_CODES)) {
      expect(nomes.has(nome), nome).toBe(true);
      expect(rndsImmunobiological(codigo), nome).toMatchObject({ code: codigo });
      expect(rndsImmunobiological(codigo)?.inactive, nome).toBeUndefined();
    }
    // Sem código na vacina: dependem da apresentação ou faltam decidir (ver sbim-2026.ts).
    expect(SBIM_2026_PRIVATE_VACCINES.filter((v) => !v.sipniCode).map((v) => v.name)).toEqual([
      'Hepatite A',
      'Hepatites A e B',
      'Vírus sincicial respiratório',
      'Raiva (inativada)',
      'Nirsevimabe (anticorpo monoclonal contra o VSR)',
      'Clesrovimabe (anticorpo monoclonal contra o VSR)',
    ]);

    // Uma já cadastrada com outro código (à mão) fica como está; as demais ganham o da lista.
    await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccine.create({
        data: {
          tenantId: net.tenantId,
          name: 'Varicela',
          nameKey: normalizeCatalogName('Varicela'),
          route: 'subcutaneous',
          cardGroup: 'varicella',
          sipniCode: '73',
        },
      }),
    );
    await importar();
    const codigos = await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccine.findMany({ select: { name: true, sipniCode: true } }),
    );
    expect(codigos).toContainEqual({ name: 'Varicela', sipniCode: '73' });
    expect(codigos).toContainEqual({ name: 'Pneumocócica conjugada 20-valente', sipniCode: '107' });
    expect(codigos).toContainEqual({ name: 'Hepatite A', sipniCode: null });
  });
});
