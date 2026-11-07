import { hashPassword } from '../../src/core/auth/passwords.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { buildDemoPlan } from '../../src/scripts/bootstrap/bootstrap-plan.js';
import { runBootstrap } from '../../src/scripts/bootstrap/run-bootstrap.js';
import { resetTenantData } from './db.js';

/** Senhas fictícias que passam na política (sem palavra comum como miolo). */
export const PASSWORDS = {
  reception: 'Ipê amarelo na varanda 42',
  manager: 'Jangada azul sobre o recife 7',
  adminNew: 'Coqueiral ao vento de março 2027',
  adminNewer: 'Maré cheia em Pajuçara às 6h',
} as const;

export interface NetworkFixture {
  tenantId: string;
  units: { id: string; code: string; name: string }[];
  admin: { id: string; email: string; temporaryPassword: string };
  reception: { id: string; email: string; password: string; unitId: string };
  manager: { id: string; email: string; password: string; unitIds: string[] };
}

/**
 * Rede de demonstração pelo MESMO caminho do primeiro acesso (`admin:bootstrap --demo`):
 * tenant, 2 CNPJs, 4 unidades, os 7 papéis e o administrador com senha provisória (MFA
 * obrigatório). Acrescenta uma recepcionista (MFA opcional) e um gerente de duas unidades.
 */
export async function seedNetwork(owner: PrismaClient, now: Date = new Date()): Promise<NetworkFixture> {
  await resetTenantData(owner);
  const boot = await runBootstrap(owner, buildDemoPlan({ email: 'admin@rede-demo.test' }), now);
  const tenantId = boot.tenant.id;
  const units = boot.units.map((u) => ({ id: u.id, code: u.code, name: u.name }));
  const unit = (code: string) => units.find((u) => u.code === code)!;
  const [receptionHash, managerHash] = await Promise.all([
    hashPassword(PASSWORDS.reception),
    hashPassword(PASSWORDS.manager),
  ]);

  const created = await runInTenantTransaction(owner, { tenantId }, async (tx) => {
    const roles = await tx.role.findMany({ where: { isSystem: true }, select: { id: true, systemKey: true } });
    const roleId = (key: string) => roles.find((r) => r.systemKey === key)!.id;
    const reception = await tx.user.create({
      data: {
        tenantId,
        email: 'recepcao@rede-demo.test',
        name: 'Rita Recepção Fictícia',
        passwordHash: receptionHash,
        mustChangePassword: false,
        createdAt: now,
        passwordChangedAt: now,
      },
    });
    const manager = await tx.user.create({
      data: {
        tenantId,
        email: 'gerente@rede-demo.test',
        name: 'Gil Gerente Fictício',
        passwordHash: managerHash,
        mustChangePassword: false,
        createdAt: now,
        passwordChangedAt: now,
      },
    });
    await tx.membership.createMany({
      data: [
        { tenantId, userId: reception.id, roleId: roleId('reception'), unitId: unit('MCZ-01').id },
        { tenantId, userId: manager.id, roleId: roleId('unit_manager'), unitId: unit('MCZ-01').id },
        { tenantId, userId: manager.id, roleId: roleId('unit_manager'), unitId: unit('REC-01').id },
      ],
    });
    return { reception, manager };
  });

  return {
    tenantId,
    units,
    admin: { id: boot.admin.id, email: boot.admin.email, temporaryPassword: boot.credentials.temporaryPassword },
    reception: {
      id: created.reception.id,
      email: created.reception.email,
      password: PASSWORDS.reception,
      unitId: unit('MCZ-01').id,
    },
    manager: {
      id: created.manager.id,
      email: created.manager.email,
      password: PASSWORDS.manager,
      unitIds: [unit('MCZ-01').id, unit('REC-01').id],
    },
  };
}

/** Lê dados do tenant como dono (RLS com app.tenant_id), para conferir o que foi gravado. */
export const inTenant = <T>(
  owner: PrismaClient,
  tenantId: string,
  fn: Parameters<typeof runInTenantTransaction<T>>[2],
) => runInTenantTransaction(owner, { tenantId }, fn);
