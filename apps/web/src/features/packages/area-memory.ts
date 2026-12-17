import type { PermissionCode, SessionContext } from "@sl/contracts";

export const canReadPackageReports = (permissions: PermissionCode[]) =>
  permissions.includes("sales.read") || permissions.includes("reports.read");
export const canReadPackageDemand = (permissions: PermissionCode[]) =>
  permissions.includes("stock.read") || canReadPackageReports(permissions);
export const canReadSoldPackages = (permissions: PermissionCode[]) =>
  permissions.includes("sales.read") && permissions.includes("patients.read");

export function packageAreas(permissions: PermissionCode[]) {
  const read = permissions.includes("packages.read");
  return [
    { href: "/pacotes", label: "Catálogo", visible: read },
    { href: "/pacotes/vendidos", label: "Pacotes vendidos", visible: canReadSoldPackages(permissions) },
    { href: "/pacotes/termo", label: "Termo do pacote", visible: read },
    { href: "/pacotes/relatorios", label: "Relatórios", visible: canReadPackageReports(permissions) },
    { href: "/pacotes/demanda", label: "Demanda para compras", visible: canReadPackageDemand(permissions) },
  ] as const;
}

const key = (s: SessionContext) => ["packages-area", s.tenant.id, s.user.id, s.activeUnitId].join(".");

// Guarda só o nome da área. Não lembrar pessoas, buscas, identificadores de venda ou endereços de detalhes.
export function rememberPackageArea(session: SessionContext, pathname: string, enabled: boolean) {
  try {
    if (!enabled) sessionStorage.removeItem(key(session));
    else if (packageAreas(session.permissions).some((area) => area.visible && area.href === pathname))
      sessionStorage.setItem(key(session), pathname);
  } catch {
    // O catálogo continua disponível quando o navegador bloqueia armazenamento.
  }
}

export function previousPackageArea(session: SessionContext) {
  try {
    const stored = sessionStorage.getItem(key(session));
    return packageAreas(session.permissions).find((area) => area.visible && area.href === stored)?.href;
  } catch {
    return undefined;
  }
}
