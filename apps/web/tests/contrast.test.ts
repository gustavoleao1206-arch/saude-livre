import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
const css = readFileSync("src/app/globals.css", "utf8");
function tokens(selector: string) {
  const block = css.split(/}\s*/).find((block) => block.split("{")[0]?.replace(/\s+/g, " ").trim() === selector)!;
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6})/gi)].map((match) => [match[1], match[2]]),
  ) as Record<string, string>;
}
function channels(hex: string) {
  return hex
    .slice(1)
    .match(/../g)!
    .map((channel) => parseInt(channel, 16));
}
function composite(foreground: string, opacity: number, background: string) {
  const backdrop = channels(background);
  // Composição alfa em sRGB, arredondada para canais de 8 bits como no caso reportado pelo axe.
  return channels(foreground).map((channel, index) => Math.round(channel * opacity + backdrop[index]! * (1 - opacity)));
}
function luminance(color: string | number[]) {
  const rgb = (typeof color === "string" ? channels(color) : color).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
}
function contrast(a: string | number[], b: string | number[]) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0]! + 0.05) / (values[1]! + 0.05);
}
for (const selector of [":root, .light", ".dark"])
  describe(`Contraste de tokens ${selector}`, () => {
    const theme = tokens(selector);
    it.each([
      ["foreground", "background"],
      ["link", "background"],
      ["link", "card"],
      ["link", "popover"],
      ["link", "muted"],
      ["card-foreground", "card"],
      ["popover-foreground", "popover"],
      ["primary-foreground", "primary"],
      ["secondary-foreground", "secondary"],
      ["muted-foreground", "card"],
      ["muted-foreground", "background"],
      ["muted-foreground", "muted"],
      ["accent-foreground", "accent"],
      ["sidebar-foreground", "sidebar"],
      ["sidebar-primary-foreground", "sidebar-primary"],
      ["sidebar-accent-foreground", "sidebar-accent"],
      ["success", "success-soft"],
      ["warning", "warning-soft"],
      ["danger", "danger-soft"],
      ["destructive", "background"],
      ["destructive", "card"],
      ["destructive", "popover"],
      ["info", "info-soft"],
    ])("texto %s / %s ≥ 4,5:1", (fg, bg) => {
      expect(contrast(theme[fg]!, theme[bg]!)).toBeGreaterThanOrEqual(4.5);
    });
    it.each(["background", "card", "popover"])("botão destrutivo sobre %s: normal e hover sem regressão", (surface) => {
      const opacities = selector === ".dark" ? [0.2, 0.3] : [0.1, 0.2];
      const previousDestructive = selector === ".dark" ? "#ff9caf" : "#a51d32";
      for (const opacity of opacities) {
        const background = composite(theme.destructive!, opacity, theme[surface]!);
        const previousBackground = composite(previousDestructive, opacity, theme[surface]!);
        expect(contrast(theme.destructive!, background)).toBeGreaterThanOrEqual(
          contrast(previousDestructive, previousBackground),
        );
        // O hover escuro a 30% já ficava abaixo de AA em card/popover; esta rodada não pode piorá-lo.
        if (opacity <= 0.2) expect(contrast(theme.destructive!, background)).toBeGreaterThanOrEqual(4.5);
      }
    });
    it.each(["background", "card", "popover"])("aviso de erro sobre %s ≥ 4,5:1", (surface) => {
      const background = composite(theme.destructive!, 0.05, theme[surface]!);
      expect(contrast(theme.destructive!, background)).toBeGreaterThanOrEqual(4.5);
    });
    it("descrição do alerta destrutivo a 90% sobre cartão ≥ 4,5:1", () => {
      const foreground = composite(theme.destructive!, 0.9, theme.card!);
      expect(contrast(foreground, theme.card!)).toBeGreaterThanOrEqual(4.5);
    });
    it.each(["input", "ring"])("controle %s / superfície ≥ 3:1", (token) => {
      expect(contrast(theme[token]!, theme.card!)).toBeGreaterThanOrEqual(3);
      expect(contrast(theme[token]!, theme.background!)).toBeGreaterThanOrEqual(3);
    });
    it.each(["sidebar-ring", "sidebar-border"])("controle %s / barra lateral ≥ 3:1", (token) => {
      expect(contrast(theme[token]!, theme.sidebar!)).toBeGreaterThanOrEqual(3);
      expect(contrast(theme[token]!, theme["sidebar-accent"]!)).toBeGreaterThanOrEqual(3);
    });
  });
it("texto do campo com erro sobre o fundo do campo no cartão, tema escuro ≥ 4,5:1", () => {
  const theme = tokens(".dark");
  const background = composite(theme.input!, 0.3, theme.card!);
  expect(contrast(theme.destructive!, background)).toBeGreaterThanOrEqual(4.5);
});
it("azul-marinho sobre turquesa institucional atende AA", () => {
  expect(contrast("#15335e", "#6de0e4")).toBeGreaterThanOrEqual(4.5);
});
