import { notFound } from "next/navigation";
import { DesignSystem } from "@/features/demo/design-system";
export const metadata = { title: "Design system" };
export default function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  return <DesignSystem />;
}
