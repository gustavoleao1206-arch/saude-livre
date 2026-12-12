import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ErrorState({
  onRetry,
  title = "Não foi possível carregar os dados",
}: {
  onRetry: () => void;
  title?: string;
}) {
  return (
    <div role="alert" className="surface flex min-h-48 flex-col items-center justify-center gap-3 p-6 text-center">
      <CircleAlert className="size-8 text-danger" aria-hidden="true" />
      <h2 className="font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">Tente de novo para atualizar esta consulta.</p>
      <Button type="button" variant="outline" onClick={onRetry}>
        Tentar de novo
      </Button>
    </div>
  );
}
