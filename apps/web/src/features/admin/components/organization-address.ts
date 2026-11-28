import { formatCep, type Address, type Unit } from "@sl/contracts";

export function addressLine(address: Address): string {
  return (
    [
      address.street,
      address.number,
      address.complement,
      address.district,
      [address.city, address.uf].filter(Boolean).join(" / "),
      address.postalCode ? `CEP ${formatCep(address.postalCode)}` : null,
    ]
      .filter(Boolean)
      .join(" · ") || "Endereço não informado"
  );
}

export function unitAddressLine(unit: Unit): string {
  return Object.values(unit.address).some(Boolean)
    ? addressLine({ ...unit.address, city: unit.city, uf: unit.uf })
    : "Endereço não informado";
}
