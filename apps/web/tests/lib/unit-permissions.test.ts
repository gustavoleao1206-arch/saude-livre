import { describe, expect, it } from "vitest";
import type { SessionContext, SessionUnit } from "@sl/contracts";
import { unitPermissions, unitsWithPermission } from "@/lib/session/unit-permissions";
import { getMockSession } from "@/mocks/session";

const permission = "dashboard.management.read";
const base = getMockSession("admin");
const mcz: SessionUnit = { ...base.units[0]!, permissions: [permission] };
const rec: SessionUnit = { ...base.units[2]!, permissions: [permission] };
const ssa: SessionUnit = {
  ...base.units[1]!,
  code: "SSA-01",
  name: "Salvador",
  city: "Salvador",
  uf: "BA",
  timezone: "America/Bahia",
  permissions: [],
};
const manager: SessionContext = {
  ...getMockSession("gerente"),
  units: [mcz, ssa, rec],
  permissions: [permission],
  networkPermissions: [],
};

describe("Permissões por unidade", () => {
  it.each([true, false])("a permissão de rede vale em todas, com permissões por unidade: %s", (explicit) => {
    const session: SessionContext = {
      ...manager,
      permissions: [],
      networkPermissions: [permission],
      units: manager.units.map((unit) => ({ ...unit, permissions: explicit ? [] : undefined })),
    };
    expect(unitsWithPermission(session, permission)).toEqual(session.units);
  });

  it.each([mcz, rec, ssa])("oferece MCZ e REC na ordem da sessão com $code ativa", (active) => {
    const session = { ...manager, activeUnitId: active.id, permissions: active.permissions! };
    expect(unitsWithPermission(session, permission)).toEqual([mcz, rec]);
    expect(unitsWithPermission({ ...session, units: [rec, ssa, mcz] }, permission)).toEqual([rec, mcz]);
  });

  it("usa a lista explícita da unidade, inclusive vazia, sem substituir pela sessão", () => {
    expect(unitPermissions(manager, rec)).toEqual([permission]);
    expect(unitPermissions({ ...manager, activeUnitId: ssa.id }, ssa)).toEqual([]);
  });

  it("sem permissões por unidade, usa somente as da ativa e não infere acesso às demais", () => {
    const units = manager.units.map((unit) => ({ ...unit, permissions: undefined }));
    for (const active of units) {
      const session = { ...manager, units, activeUnitId: active.id };
      expect(unitsWithPermission(session, permission)).toEqual([active]);
      expect(unitPermissions(session, active)).toEqual([permission]);
      expect(
        unitPermissions(
          session,
          units.find((unit) => unit.id !== active.id)!,
        ),
      ).toEqual([]);
      expect(unitsWithPermission({ ...session, permissions: [] }, permission)).toEqual([]);
    }
  });

  it("somente lê a sessão", () => {
    const session = structuredClone(manager);
    const before = structuredClone(session);
    Object.freeze(session.permissions);
    Object.freeze(session.networkPermissions);
    for (const unit of session.units) {
      Object.freeze(unit.permissions);
      Object.freeze(unit);
    }
    Object.freeze(session.units);
    Object.freeze(session);
    expect(unitsWithPermission(session, permission)).toEqual([mcz, rec]);
    expect(session).toEqual(before);
  });
});
