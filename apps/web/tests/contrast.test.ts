import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
const css = readFileSync("src/app/globals.css", "utf8");
function tokens(selector: string) {
  const block = css.split(/}\s*/).find((block) => block.split("{")[0]?.replace(/\s+/g, " ").trim() === selector)!;
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6})/gi)].map((match) => [match[1], match[2]]),
  ) as Record<string, string>;
}
function luminance(hex: string) {
  const rgb = hex
    .slice(1)
    .match(/../g)!
    .map((channel) => {
      const value = parseInt(channel, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
  return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
}
function contrast(a: string, b: string) {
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
      ["info", "info-soft"],
    ])("texto %s / %s ≥ 4,5:1", (fg, bg) => {
      expect(contrast(theme[fg]!, theme[bg]!)).toBeGreaterThanOrEqual(4.5);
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
it("azul-marinho sobre turquesa institucional atende AA", () => {
  expect(contrast("#15335e", "#6de0e4")).toBeGreaterThanOrEqual(4.5);
});
