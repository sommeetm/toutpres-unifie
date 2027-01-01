import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // Fond plus lumineux et moderne (remplace l'ancien beige #FFF8EE)
        sable: "#F7FAFC",
        surface: "#FFFFFF",
        line: "#E2E8F0",
        ink: { DEFAULT: "#0F172A", soft: "#64748B" },
        primary: { DEFAULT: "#0F4C5C", tint: "#E0F2FE" },
        amber: { DEFAULT: "#F59E0B", ink: "#92400E", tint: "#FEF3C7" },
        territoire: { DEFAULT: "#059669", tint: "#D1FAE5" },
        agenda: { DEFAULT: "#EA580C", tint: "#FFEDD5" },
        meteo: { DEFAULT: "#0284C7", tint: "#E0F2FE" },
        balades: { DEFAULT: "#7C3AED", tint: "#EDE9FE" },
        cat: {
          mairie: { DEFAULT: "#0F4C5C", tint: "#E0F2FE" },
          dechet: { DEFAULT: "#059669", tint: "#D1FAE5" },
          sante: { DEFAULT: "#DC2626", tint: "#FEE2E2" },
          poste: { DEFAULT: "#D97706", tint: "#FEF3C7" },
          ordre: { DEFAULT: "#0284C7", tint: "#E0F2FE" },
          services: { DEFAULT: "#7C3AED", tint: "#EDE9FE" },
          culture: { DEFAULT: "#EA580C", tint: "#FFEDD5" },
        },
        ok: "#059669",
        warn: "#D97706",
        danger: "#DC2626",
        nuit: {
          DEFAULT: "#0F172A",
          surface: "#1E293B",
          ink: "#F8FAFC",
          soft: "#94A3B8",
          accent: "#38BDF8",
        },
      },
      fontFamily: {
        display: ["var(--font-display)", "system-ui", "sans-serif"],
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
      },
      fontSize: {
        small: ["14px", "20px"],
        body: ["15px", "23px"],
        card: ["18px", "22px"],
        h2: ["20px", "26px"],
        h1: ["30px", "34px"],
      },
      borderRadius: { card: "24px", control: "16px" },
      boxShadow: {
        card: "0 8px 24px -6px rgba(15, 23, 42, 0.08), 0 2px 6px -1px rgba(15, 23, 42, 0.04)",
        nav: "0 12px 32px -4px rgba(15, 23, 42, 0.14)",
      },
    },
  },
  plugins: [],
};
export default config;
