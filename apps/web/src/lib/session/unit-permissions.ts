import type { PermissionCode, SessionContext, SessionUnit } from "@sl/contracts";

/** As permissões efetivas numa unidade. Sem unit.permissions: as da sessão só para a ativa. */
export function unitPermissions(session: SessionContext, unit: SessionUnit): readonly PermissionCode[] {
  return unit.permissions ?? (unit.id === session.activeUnitId ? session.permissions : []);
}

/** As unidades em que a pessoa tem a permissão: a de rede vale em todas; senão, a de cada unidade. */
export function unitsWithPermission(session: SessionContext, code: PermissionCode): SessionUnit[] {
  return session.units.filter(
    (unit) => session.networkPermissions.includes(code) || unitPermissions(session, unit).includes(code),
  );
}
