"use client";
import { useCallback, useId } from "react";
import type { FieldErrors } from "react-hook-form";
import type { MembershipInput, RoleOption } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { useAdmin, useLoad, LoadState, selectClass } from "./shared";
export function MembershipEditor({
  value,
  onChange,
  errors,
}: {
  value: MembershipInput[];
  onChange: (value: MembershipInput[]) => void;
  errors?: FieldErrors<{ memberships: MembershipInput[] }>["memberships"];
}) {
  const session = useSession();
  const id = useId();
  const api = useAdmin();
  const load = useCallback(async () => {
    // Uma chamada para a rede e todas as unidades da sessão (lote de papéis concedíveis).
    const batch = await api.assignableRolesByUnit([null, ...session.units.map((unit) => unit.id)]);
    const network = batch.items.filter((item) => item.unitId === null).flatMap((item) => item.roles);
    const perUnit = batch.items
      .filter((item): item is { unitId: string; roles: RoleOption[] } => item.unitId !== null)
      .map((item) => ({ unitId: item.unitId, roles: item.roles }));
    return {
      roles: [...new Map([...network, ...perUnit.flatMap((u) => u.roles)].map((r) => [r.id, r])).values()],
      perUnit,
    };
  }, [api, session.units]);
  const result = useLoad(load);
  function patch(index: number, update: Partial<MembershipInput>) {
    onChange(value.map((m, i) => (i === index ? { ...m, ...update } : m)));
  }
  function changeRole(index: number, role: RoleOption | undefined) {
    patch(index, { roleId: role?.id ?? "", unitId: role?.scope === "network" ? null : "" });
  }
  return (
    <fieldset className="space-y-4">
      <legend className="mb-3 font-semibold">Vínculos de acesso</legend>
      <p className="text-sm text-muted-foreground">
        Conceda apenas os acessos necessários. Papéis de rede valem para todas as unidades.
      </p>
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {value.map((membership, index) => {
        const rowErrors = errors?.[index];
        const roleError = rowErrors?.roleId?.message;
        const unitError = rowErrors?.unitId?.message;
        const role = result.data?.roles.find((r) => r.id === membership.roleId);
        const availableUnits = session.units.filter((u) =>
          result.data?.perUnit.find((item) => item.unitId === u.id)?.roles.some((r) => r.id === membership.roleId),
        );
        return (
          <div key={index} className="space-y-3 rounded-lg border p-3">
            <label className="block space-y-2 text-sm">
              <span>Papel do vínculo {index + 1}</span>
              <select
                className={selectClass}
                aria-invalid={!!roleError}
                aria-describedby={roleError ? `${id}-${index}-role-error` : undefined}
                value={membership.roleId}
                onChange={(e) =>
                  changeRole(
                    index,
                    result.data?.roles.find((r) => r.id === e.target.value),
                  )
                }
              >
                <option value="">Selecione o papel</option>
                {membership.roleId && !role && (
                  <option value={membership.roleId}>Papel atual (indisponível para concessão)</option>
                )}
                {result.data?.roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            {roleError && (
              <p id={`${id}-${index}-role-error`} className="text-sm text-danger">
                {roleError}
              </p>
            )}
            {role?.scope === "network" ? (
              <p className="text-sm">Todas as unidades</p>
            ) : (
              <label className="block space-y-2 text-sm">
                <span>Unidade do vínculo {index + 1}</span>
                <select
                  className={selectClass}
                  aria-invalid={!!unitError}
                  aria-describedby={unitError ? `${id}-${index}-unit-error` : undefined}
                  value={membership.unitId ?? ""}
                  onChange={(e) => patch(index, { unitId: e.target.value })}
                >
                  <option value="">Selecione a unidade</option>
                  {availableUnits.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {unitError && (
              <p id={`${id}-${index}-unit-error`} className="text-sm text-danger">
                {unitError}
              </p>
            )}
            <Button type="button" variant="ghost" onClick={() => onChange(value.filter((_, i) => i !== index))}>
              Remover vínculo {index + 1}
            </Button>
          </div>
        );
      })}
      <Button type="button" variant="outline" onClick={() => onChange([...value, { roleId: "", unitId: "" }])}>
        Adicionar vínculo
      </Button>
    </fieldset>
  );
}
