import type { SessionContext } from "@sl/contracts";
import { getMockSession } from "@/mocks/session";

const base = getMockSession("admin");
export const managerSession: SessionContext = {
  ...getMockSession("gerente"),
  permissions: ["dashboard.management.read"],
  networkPermissions: [],
  units: [
    { ...base.units[0]!, permissions: ["dashboard.management.read"] },
    { ...base.units[2]!, permissions: ["dashboard.management.read"] },
    {
      ...base.units[1]!,
      code: "SSA-01",
      name: "Salvador",
      city: "Salvador",
      uf: "BA",
      timezone: "America/Bahia",
      permissions: [],
    },
  ],
};
