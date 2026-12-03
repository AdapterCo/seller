import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type Theme = "light" | "dark" | "system";
const KEY = "adapter-seller.tema";

const read = (): Theme => {
  const v = localStorage.getItem(KEY);
  return v === "light" || v === "dark" ? v : "system";
};

const isDark = (t: Theme) => t === "dark" || (t === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
const apply = (t: Theme) => document.documentElement.classList.toggle("dark", isDark(t));

/** Antes do primeiro render, para não piscar o tema errado. */
export const applyStoredTheme = () => void apply(read());

const ThemeContext = createContext<{ theme: Theme; setTheme(t: Theme): void } | null>(null);

/** Preferência só deste navegador, sem dados pessoais. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(read);
  useEffect(() => {
    const update = () => void apply(theme);
    update();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [theme]);
  const setTheme = (t: Theme) => {
    localStorage.setItem(KEY, t);
    setThemeState(t);
  };
  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme fora do ThemeProvider");
  return ctx;
}
