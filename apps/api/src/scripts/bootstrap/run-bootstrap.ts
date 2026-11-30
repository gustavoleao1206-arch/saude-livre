import { type PermissionSeedResult, seedPermissionCatalog } from '../../core/access/permission-catalog.js';
import { type SystemRoleKey, syncSystemRoles } from '../../core/access/system-roles.js';
import { generateTemporaryPassword, hashPassword, temporaryPasswordExpiresAt } from '../../core/auth/passwords.js';
import { runInTenantTransaction } from '../../core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { BootstrapPlan } from './bootstrap-plan.js';

export class BootstrapRefusedError extends Error {
  override readonly name = 'BootstrapRefusedError';
}

export interface BootstrapResult {
  tenant: { id: string; name: string; slug: string };
  legalEntities: { id: string; cnpj: string; corporateName: string }[];
  units: { id: string; code: string; name: string; city: string; uf: string; timezone: string }[];
  admin: { id: string; name: string; email: string };
  rolesCreated: SystemRoleKey[];
  permissions: PermissionSeedResult;
  /** Exibida UMA vez no terminal; só o hash argon2id fica no banco. */
  credentials: { temporaryPassword: string; expiresAt: Date };
}

const ORIGIN = { origin: 'admin:bootstrap' } as const;

/**
 * Cria a rede inicial: tenant, CNPJ(s), unidade(s), os 7 papéis do sistema e o administrador
 * da rede (senha provisória de 72 h, troca obrigatória; MFA obrigatório no primeiro acesso,
 * pelo papel). Roda com o papel de migração (sl_owner), sujeito ao RLS como a API:
 * cada escrita acontece na transação de tenant (`app.tenant_id`).
 *
 * Recusa (`BootstrapRefusedError`) se já existir qualquer tenant — verificação feita sob
 * trava consultiva, na mesma transação da criação (duas execuções simultâneas não passam).
 */
/** (M15a) Opções do comando da plataforma: criar ao lado de outras redes e registrar a rede de fora do grupo. */
export interface BootstrapPlatformOptions {
  readonly allowExistingTenants?: boolean;
  readonly external?: { readonly saasContractRef: string; readonly lgpdDocsRef: string } | null;
}

export async function runBootstrap(
  owner: PrismaClient,
  plan: BootstrapPlan,
  now: Date = new Date(),
  platform: BootstrapPlatformOptions = {},
): Promise<BootstrapResult> {
  const permissions = await seedPermissionCatalog(owner);

  // Hash fora da transação (argon2id leva dezenas de ms).
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const expiresAt = temporaryPasswordExpiresAt(now);

  const [generated] = await owner.$queryRaw<{ id: string }[]>`SELECT uuidv7()::text AS id`;
  if (!generated) throw new Error('uuidv7() não retornou valor');
  const tenantId = generated.id;

  const created = await runInTenantTransaction(
    owner,
    { tenantId },
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sl:admin-bootstrap'))`;
      // Política `owner_bootstrap_check`: o dono enxerga todos os tenants só para esta checagem.
      const [state] = await tx.$queryRaw<{ any_tenant: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM tenants) AS any_tenant`;
      if (state?.any_tenant && !platform.allowExistingTenants) {
        throw new BootstrapRefusedError(
          'Já existe uma rede (tenant) neste banco: o bootstrap só roda em banco vazio. Nada foi gravado.',
        );
      }

      const tenant = await tx.tenant.create({
        data: {
          id: tenantId,
          name: plan.tenant.name,
          slug: plan.tenant.slug,
          ...(platform.external
            ? {
                external: true,
                saasContractRef: platform.external.saasContractRef,
                lgpdDocsRef: platform.external.lgpdDocsRef,
              }
            : {}),
        },
        select: { id: true, name: true, slug: true },
      });

      const legalEntities = [];
      for (const entity of plan.legalEntities) {
        legalEntities.push(
          await tx.legalEntity.create({
            data: { tenantId, cnpj: entity.cnpj, corporateName: entity.corporateName, tradeName: entity.tradeName },
            select: { id: true, cnpj: true, corporateName: true },
          }),
        );
      }

      const units = [];
      for (const u of plan.units) {
        const legalEntity = legalEntities[u.legalEntityIndex];
        if (!legalEntity) throw new Error(`Unidade ${u.code} aponta para CNPJ inexistente no plano`);
        units.push(
          await tx.unit.create({
            data: {
              tenantId,
              legalEntityId: legalEntity.id,
              name: u.name,
              code: u.code,
              city: u.city,
              uf: u.uf,
              timezone: u.timezone,
              cnes: u.cnes,
            },
            select: { id: true, code: true, name: true, city: true, uf: true, timezone: true },
          }),
        );
      }

      const roles = await syncSystemRoles(tx, tenantId);
      const adminRole = await tx.role.findFirstOrThrow({
        where: { tenantId, systemKey: 'network_admin' },
        select: { id: true },
      });

      const admin = await tx.user.create({
        data: {
          tenantId,
          email: plan.admin.email,
          name: plan.admin.name,
          passwordHash,
          mustChangePassword: true,
          temporaryPasswordExpiresAt: expiresAt,
          passwordChangedAt: now,
        },
        select: { id: true, name: true, email: true },
      });
      await tx.membership.create({ data: { tenantId, userId: admin.id, roleId: adminRole.id, unitId: null } });

      await tx.auditEvent.createMany({
        data: [
          ...legalEntities.map((l) => ({
            tenantId,
            action: 'legal_entity.created',
            outcome: 'success',
            entityType: 'legal_entity',
            entityId: l.id,
            entityLabel: l.corporateName,
            changes: ORIGIN,
          })),
          ...units.map((u) => ({
            tenantId,
            action: 'unit.created',
            outcome: 'success',
            unitId: u.id,
            unitName: u.name,
            entityType: 'unit',
            entityId: u.id,
            entityLabel: u.code,
            changes: ORIGIN,
          })),
          {
            tenantId,
            action: 'user.created',
            outcome: 'success',
            entityType: 'user',
            entityId: admin.id,
            entityLabel: admin.name,
            changes: { ...ORIGIN, roles: ['network_admin'] },
          },
        ],
      });

      return { tenant, legalEntities, units, admin, rolesCreated: roles.created };
    },
    { timeout: 30_000 },
  );

  return { ...created, permissions, credentials: { temporaryPassword, expiresAt } };
}
