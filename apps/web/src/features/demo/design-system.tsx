"use client";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Info, Plus, ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Field, FieldLabel, FieldDescription, FieldError } from "@/components/ui/field";
import { Select, SelectTrigger, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { Combobox } from "@/components/ui/combobox";
import { DatePicker } from "@/components/ui/date-picker";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Card, CardHeader, CardContent, CardTitle, CardDescription, CardFooter } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog";
import { Sheet, SheetTrigger, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuCheckboxItem,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Kbd } from "@/components/ui/kbd";
import { Empty, EmptyMedia, EmptyHeader, EmptyTitle, EmptyDescription } from "@/components/ui/empty";
import { StatusBadge, statusTones } from "@/components/ds/status-badge";
import { EmptyState } from "@/components/ds/empty-state";
import { ErrorState } from "@/components/ds/error-state";
import { KpiCard } from "@/components/ds/kpi-card";
import { ChartCard } from "@/components/ds/chart-card";
import { PageHeader } from "@/components/ds/page-header";
import { DataTable } from "@/components/ds/data-table";
import { Pagination } from "@/components/ds/pagination";
import { ThemeMenu } from "@/components/shell/theme-menu";
import { BrandLogo } from "@/components/shell/brand-logo";
import { appointmentColumns } from "./appointment-columns";
import { DemoCharts } from "./demo-charts";
import { appointments } from "@/mocks/dashboard";
import { PatientForm } from "./patient-form";
const buttonLabels = {
  primary: "Primário",
  secondary: "Secundário",
  outline: "Contorno",
  ghost: "Discreto",
  destructive: "Destrutivo",
  link: "Link",
} as const;
const sizes = { sm: "Pequeno", md: "Médio", lg: "Grande", icon: "Ícone" } as const;
function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <div className="border-b pb-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}
export function DesignSystem() {
  const [unit, setUnit] = useState("");
  const [date, setDate] = useState<Date>();
  const [page, setPage] = useState(0);
  const [checked, setChecked] = useState(true);
  return (
    <div className="min-h-svh">
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-8">
          <div className="rounded-xl bg-brand-900 p-4">
            <BrandLogo />
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" asChild>
              <Link href="/dashboard">Voltar ao dashboard</Link>
            </Button>
            <ThemeMenu />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl space-y-12 px-4 py-8 sm:px-8">
        <PageHeader
          title="Design system"
          description="Fundamentos e componentes do Saúde Livre. Explore os temas claro, escuro e sistema pelo controle de aparência."
          breadcrumb={[{ label: "Desenvolvimento" }, { label: "Design system" }]}
        />

        <Section
          title="Identidade e cores"
          description="Azul-marinho como base e turquesa como acento. Paleta institucional do manual da marca."
        >
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Cores institucionais">
            {[
              ["Azul-marinho", "#15335e", "bg-brand-900"],
              ["Azul", "#17497e", "bg-brand-600"],
              ["Azul médio", "#0072a2", "bg-brand-500"],
              ["Turquesa", "#6de0e4", "bg-aqua-500"],
              ["Azul escuro", "#0b4780", "bg-brand-700"],
              ["Cinza escuro", "#464753", "bg-slate-800"],
              ["Cinza", "#8f9498", "bg-slate-500"],
            ].map(([name, hex, color]) => (
              <li key={hex} className="surface overflow-hidden">
                <div aria-hidden="true" className={`h-16 ${color}`} />
                <div className="p-3 text-sm">
                  <span className="block font-semibold">{name}</span>
                  <span className="text-muted-foreground">{hex}</span>
                </div>
              </li>
            ))}
          </ul>
          <figure className="surface overflow-hidden">
            <div aria-hidden="true" className="h-12 bg-[image:var(--brand-gradient)]" />
            <figcaption className="p-3 text-sm text-muted-foreground">
              Degradê institucional: turquesa em 30%, azul médio em 80% e azul escuro em 100%.
            </figcaption>
          </figure>
          <div className="grid gap-4 sm:grid-cols-2">
            {["light", "dark"].map((theme) => (
              <div key={theme} className={`${theme} rounded-lg border bg-background p-5 text-foreground`}>
                <h3 className="mb-3 font-medium">Tema {theme === "light" ? "claro" : "escuro"}</h3>
                <div className="flex flex-wrap gap-2">
                  <span className="rounded bg-primary px-3 py-2 text-primary-foreground">Cor primária</span>
                  <span className="rounded bg-accent px-3 py-2 text-accent-foreground">Acento turquesa</span>
                  <span className="rounded bg-card px-3 py-2 text-card-foreground">Superfície</span>
                  <span className="rounded bg-muted px-3 py-2 text-muted-foreground">Texto secundário</span>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  {(["Disponível", "Pendente", "Vencido", "Agendado", "Cancelado"] as const).map((status) => (
                    <StatusBadge key={status} status={status} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Tipografia e marca oficial" description="Cabin nos quatro pesos do manual da marca.">
          <div className="surface grid gap-4 p-5 sm:grid-cols-2">
            <p className="font-normal">Regular · 400 — Cuidado em cada atendimento.</p>
            <p className="font-medium">Medium · 500 — Cuidado em cada atendimento.</p>
            <p className="font-semibold">Semibold · 600 — Cuidado em cada atendimento.</p>
            <p className="font-bold">Bold · 700 — Cuidado em cada atendimento.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl bg-brand-900 p-5 text-white">
              <h3 className="mb-3 text-sm font-medium">Marca completa</h3>
              <BrandLogo />
            </div>
            <div className="rounded-xl bg-brand-900 p-5 text-white">
              <h3 className="mb-3 text-sm font-medium">Símbolo · modo compacto</h3>
              <BrandLogo compact />
            </div>
          </div>
          <p className="text-sm text-muted-foreground">logotipo oficial; não recolorir, não distorcer, mínimo 120 px</p>
        </Section>

        <Section title="Botões" description="Todas as variantes, tamanhos e estados.">
          <div className="space-y-4">
            {Object.entries(buttonLabels).map(([variant, label]) => (
              <div key={variant} className="surface flex flex-wrap items-center gap-3 p-4">
                <h3 className="w-24 text-xs font-medium text-muted-foreground">{label}</h3>
                {Object.entries(sizes).map(([size, sizeLabel]) => (
                  <Button
                    key={size}
                    variant={variant as keyof typeof buttonLabels}
                    size={size as keyof typeof sizes}
                    aria-label={`${label} ${sizeLabel}`}
                    onClick={() => toast.info(`Botão ${label.toLowerCase()} acionado`)}
                  >
                    {size === "icon" ? <Plus /> : sizeLabel}
                  </Button>
                ))}
                <Button variant={variant as keyof typeof buttonLabels} disabled>
                  Desabilitado
                </Button>
                <Button variant={variant as keyof typeof buttonLabels} loading>
                  Carregando
                </Button>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Campos e seleção">
          <div className="surface grid gap-6 p-5 sm:grid-cols-2 lg:grid-cols-3">
            <Field>
              <FieldLabel htmlFor="example-name">Campo de texto</FieldLabel>
              <Input id="example-name" placeholder="Digite um nome fictício" />
              <FieldDescription>Texto de ajuda para o preenchimento.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="example-invalid">Campo com erro</FieldLabel>
              <Input id="example-invalid" aria-invalid aria-describedby="example-error" defaultValue="Valor inválido" />
              <FieldError id="example-error">Confira o valor informado.</FieldError>
            </Field>
            <Field>
              <FieldLabel htmlFor="example-disabled">Campo desabilitado</FieldLabel>
              <Input id="example-disabled" disabled placeholder="Indisponível" />
            </Field>
            <Field>
              <FieldLabel htmlFor="example-notes">Observações</FieldLabel>
              <Textarea id="example-notes" placeholder="Observações fictícias" />
            </Field>
            <div className="space-y-2">
              <Label htmlFor="example-select">Seleção de unidade</Label>
              <Select>
                <SelectTrigger id="example-select" className="h-10 w-full">
                  <SelectValue placeholder="Selecione" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pv">Ponta Verde</SelectItem>
                  <SelectItem value="bv">Boa Viagem</SelectItem>
                  <SelectItem value="soon" disabled>
                    Nova unidade · em breve
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <p className="text-sm font-medium">Seleção com busca</p>
              <Combobox
                label="Escolher unidade"
                value={unit}
                onChange={setUnit}
                options={[
                  { value: "pv", label: "Ponta Verde" },
                  { value: "bv", label: "Boa Viagem" },
                ]}
              />
            </div>
            <div className="space-y-2">
              <p className="text-sm font-medium">Calendário em português</p>
              <DatePicker value={date} onChange={setDate} />
            </div>
            <div className="space-y-4">
              <Label>
                <Checkbox checked={checked} onCheckedChange={(value) => setChecked(!!value)} />
                Receber lembretes
              </Label>
              <Label>
                <Checkbox checked="indeterminate" />
                Seleção parcial
              </Label>
              <Label>
                <Checkbox disabled />
                Opção desabilitada
              </Label>
              <Label>
                <Switch defaultChecked />
                Notificações ativas
              </Label>
              <Label>
                <Switch size="sm" />
                Controle pequeno
              </Label>
              <Label>
                <Switch disabled />
                Controle indisponível
              </Label>
            </div>
            <RadioGroup defaultValue="presencial" aria-label="Tipo de atendimento">
              <Label>
                <RadioGroupItem value="presencial" />
                Presencial
              </Label>
              <Label>
                <RadioGroupItem value="domiciliar" />
                Domiciliar
              </Label>
              <Label>
                <RadioGroupItem value="indisponivel" disabled />
                Indisponível
              </Label>
            </RadioGroup>
          </div>
        </Section>

        <Section title="Conteúdo e indicadores">
          <div className="grid gap-4 sm:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Cartão padrão</CardTitle>
                <CardDescription>Conteúdo com hierarquia e espaçamento.</CardDescription>
              </CardHeader>
              <CardContent>
                <p>Uma base consistente para os módulos.</p>
              </CardContent>
              <CardFooter>Rodapé do cartão</CardFooter>
            </Card>
            <Card size="sm">
              <CardHeader>
                <CardTitle>Cartão compacto</CardTitle>
                <CardDescription>Para informações de apoio.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                {(["default", "secondary", "destructive", "outline", "ghost", "link"] as const).map(
                  (variant, index) => (
                    <Badge key={variant} variant={variant}>
                      {["Padrão", "Secundário", "Atenção", "Contorno", "Discreto", "Link"][index]}
                    </Badge>
                  ),
                )}
              </CardContent>
              <CardFooter className="gap-3">
                {(["sm", "default", "lg"] as const).map((size) => (
                  <Avatar key={size} size={size}>
                    <AvatarFallback>SL</AvatarFallback>
                  </Avatar>
                ))}
              </CardFooter>
            </Card>
          </div>
          <div className="surface flex flex-wrap gap-3 p-5">
            {(Object.keys(statusTones) as (keyof typeof statusTones)[]).map((status) => (
              <StatusBadge key={status} status={status} />
            ))}
          </div>
        </Section>

        <Section title="Sobreposições e navegação">
          <div className="surface flex flex-wrap gap-3 p-5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="outline">Dica de contexto</Button>
              </TooltipTrigger>
              <TooltipContent>Informação complementar acessível pelo teclado.</TooltipContent>
            </Tooltip>
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="outline">Abrir diálogo</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Revisar informações</DialogTitle>
                  <DialogDescription>Exemplo de diálogo. Nenhuma alteração será salva.</DialogDescription>
                </DialogHeader>
                <p className="text-sm">O foco permanece neste diálogo até que ele seja fechado.</p>
                <DialogFooter>
                  <DialogClose asChild>
                    <Button>Entendi</Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            {(["left", "right", "top", "bottom"] as const).map((side, index) => (
              <Sheet key={side}>
                <SheetTrigger asChild>
                  <Button variant="outline">Painel {["esquerdo", "direito", "superior", "inferior"][index]}</Button>
                </SheetTrigger>
                <SheetContent side={side}>
                  <SheetHeader>
                    <SheetTitle>Painel de demonstração</SheetTitle>
                    <SheetDescription>Conteúdo complementar com navegação por teclado.</SheetDescription>
                  </SheetHeader>
                </SheetContent>
              </Sheet>
            ))}
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="outline">Abrir popover</Button>
              </PopoverTrigger>
              <PopoverContent>
                <h3 className="font-medium">Informação rápida</h3>
                <p className="text-muted-foreground">Este conteúdo pode ser fechado com Escape.</p>
              </PopoverContent>
            </Popover>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">Abrir menu</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem onSelect={() => toast.info("Ação demonstrativa")}>
                  Ação demonstrativa
                </DropdownMenuItem>
                <DropdownMenuCheckboxItem checked={checked} onCheckedChange={setChecked}>
                  Receber lembretes
                </DropdownMenuCheckboxItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled>Em breve</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => toast.info("Nenhum registro foi excluído")}>
                  Excluir demonstração
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {(["default", "line"] as const).map((variant) => (
            <Tabs key={variant} defaultValue="overview">
              <TabsList variant={variant} aria-label={`Abas ${variant === "line" ? "sublinhadas" : "padrão"}`}>
                <TabsTrigger value="overview">Visão geral</TabsTrigger>
                <TabsTrigger value="history">Histórico</TabsTrigger>
                <TabsTrigger value="soon" disabled>
                  Em breve
                </TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="rounded-lg border p-4">
                Conteúdo da visão geral.
              </TabsContent>
              <TabsContent value="history" className="rounded-lg border p-4">
                Nenhuma movimentação neste exemplo.
              </TabsContent>
            </Tabs>
          ))}
        </Section>

        <Section title="Feedback e estados">
          <div className="flex flex-wrap gap-2">
            {(["success", "error", "warning", "info"] as const).map((kind, index) => (
              <Button
                key={kind}
                variant="outline"
                onClick={() =>
                  toast[kind](
                    [
                      "Operação demonstrativa concluída.",
                      "Não foi possível concluir a demonstração.",
                      "Confira as informações antes de continuar.",
                      "Você está no ambiente de demonstração.",
                    ][index],
                  )
                }
              >
                {["Sucesso", "Erro", "Atenção", "Informação"][index]}
              </Button>
            ))}
            <Button
              variant="outline"
              onClick={() => {
                const id = toast.loading("Carregando demonstração…");
                setTimeout(() => toast.success("Demonstração carregada.", { id }), 1000);
              }}
            >
              Toast de carregamento
            </Button>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Alert>
              <Info />
              <AlertTitle>Ambiente demonstrativo</AlertTitle>
              <AlertDescription>Os dados desta tela são fictícios.</AlertDescription>
            </Alert>
            <Alert variant="destructive">
              <Info />
              <AlertTitle>Não foi possível salvar</AlertTitle>
              <AlertDescription>Exemplo de mensagem de erro.</AlertDescription>
            </Alert>
            <div className="surface space-y-3 p-5">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-16 w-full" />
              <div className="flex items-center gap-2">
                <Spinner />
                <span className="text-sm">Carregando…</span>
                <Kbd>Ctrl</Kbd>
                <Kbd>K</Kbd>
              </div>
            </div>
            <Empty className="border">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Info />
                </EmptyMedia>
                <EmptyTitle>Nenhum item</EmptyTitle>
                <EmptyDescription>Primitivo de estado vazio.</EmptyDescription>
              </EmptyHeader>
            </Empty>
            <EmptyState
              title="Nenhum agendamento"
              description="Os novos agendamentos aparecerão aqui."
              action={<Button onClick={() => toast.info("Ação demonstrativa")}>Novo agendamento</Button>}
            />
            <ErrorState onRetry={() => toast.success("Nova tentativa demonstrada.")} />
          </div>
        </Section>

        <Section title="Indicadores e estrutura">
          <div className="grid gap-4 sm:grid-cols-2">
            <KpiCard label="Vendas do dia" value="R$ 8.420,00" change={12.8} icon={ShoppingBag} />
            <KpiCard label="Variação demonstrativa" value="R$ 1.200,00" change={-2.5} icon={ShoppingBag} />
            <ChartCard title="Área de gráfico" description="Título, descrição e conteúdo do gráfico">
              <p className="py-6 text-sm text-muted-foreground">
                Os gráficos interativos de área e barras estão na seção “Gráficos”, logo abaixo.
              </p>
            </ChartCard>
            <div className="surface p-5">
              <Pagination page={page} pages={3} onChange={setPage} />
            </div>
          </div>
        </Section>

        <Section
          title="Gráficos"
          description="Área e barras com tabela de valores acessível. Dados fictícios, só nesta vitrine."
        >
          <DemoCharts />
        </Section>

        <Section
          title="Tabela de dados"
          description="Ordene pelas colunas, filtre, selecione linhas e altere a densidade."
        >
          <div className="surface p-4">
            <DataTable
              columns={appointmentColumns}
              data={appointments}
              caption="Agendamentos de demonstração"
              search={{ placeholder: "Buscar agendamento por nome ou vacina" }}
              filter={{ column: "status", label: "Situação", options: ["Agendado", "Pendente"] }}
              actions={(selected) => (
                <Button size="sm" onClick={() => toast.info(`${selected.length} registros na seleção demonstrativa`)}>
                  Revisar seleção
                </Button>
              )}
            />
          </div>
          <Tabs defaultValue="loading">
            <TabsList aria-label="Estados da tabela">
              <TabsTrigger value="loading">Carregando</TabsTrigger>
              <TabsTrigger value="empty">Vazia</TabsTrigger>
            </TabsList>
            <TabsContent value="loading">
              <DataTable columns={appointmentColumns} data={[]} loading caption="Tabela carregando" search={false} />
            </TabsContent>
            <TabsContent value="empty">
              <DataTable columns={appointmentColumns} data={[]} caption="Tabela vazia" search={false} />
            </TabsContent>
          </Tabs>
        </Section>

        <Section
          title="Cadastro de paciente (demo)"
          description="React Hook Form, Zod, mensagens de erro e responsável legal condicional."
        >
          <div className="surface p-5">
            <PatientForm />
          </div>
        </Section>
      </main>
      <footer className="border-t px-4 py-6 text-center text-xs text-muted-foreground">
        Saúde Livre · Biblioteca de componentes · Demonstração
      </footer>
    </div>
  );
}
