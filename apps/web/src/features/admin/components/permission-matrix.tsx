"use client";
import type { Permission, PermissionCode, RoleScope } from "@sl/contracts";
const modules: Record<string, string> = {
  core: "Painel",
  patients: "Pacientes",
  appointments: "Agendamentos",
  applications: "Aplicações",
  sales: "Vendas",
  packages: "Pacotes",
  crm: "Relacionamento",
  stock: "Estoque",
  purchases: "Compras",
  suppliers: "Fornecedores",
  finance: "Financeiro",
  reports: "Relatórios",
  fiscal: "Fiscal",
  admin: "Administração",
};
export function PermissionMatrix({
  catalog,
  scope,
  value,
  onChange,
}: {
  catalog: Permission[];
  scope: RoleScope;
  value: PermissionCode[];
  onChange: (value: PermissionCode[]) => void;
}) {
  return (
    <div className="space-y-4">
      {[...new Set(catalog.map((p) => p.module))].map((module) => (
        <fieldset key={module} className="rounded-lg border p-3">
          <legend className="px-1 font-medium">{modules[module] ?? module}</legend>
          {catalog
            .filter((p) => p.module === module)
            .map((p) => (
              <label key={p.code} className="flex min-h-11 items-start gap-3 py-2 text-sm">
                <input
                  className="mt-0.5 size-5 shrink-0"
                  type="checkbox"
                  disabled={scope === "unit" && p.networkOnly}
                  checked={value.includes(p.code)}
                  onChange={(event) =>
                    onChange(event.target.checked ? [...value, p.code] : value.filter((code) => code !== p.code))
                  }
                />
                <span>
                  {p.description}
                  {p.sensitive && <span className="block text-xs text-muted-foreground">Exige MFA</span>}
                  {p.networkOnly && (
                    <span className="block text-xs text-muted-foreground">
                      Somente papéis de rede{scope === "unit" ? " — indisponível neste escopo" : ""}
                    </span>
                  )}
                </span>
              </label>
            ))}
        </fieldset>
      ))}
    </div>
  );
}
