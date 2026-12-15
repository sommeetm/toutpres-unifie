import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        sable: "#FFF8EE",
        surface: "#FFFFFF",
        line: "#E8DFD0",
        ink: { DEFAULT: "#1B2A3A", soft: "#566273" },
        primary: { DEFAULT: "#0F4C5C", tint: "#E6F0F6" },
        amber: { DEFAULT: "#F59E0B", ink: "#8A4A00", tint: "#FDEBD3" },
        territoire: { DEFAULT: "#0B6B5D", tint: "#DDF1EC" },
        agenda: { DEFAULT: "#8A4A00", tint: "#FDEBD3" },
        meteo: { DEFAULT: "#1F5F94", tint: "#E1EEF8" },
        balades: { DEFAULT: "#6B4E9B", tint: "#EEE8F6" },
        cat: {
          mairie: { DEFAULT: "#0F4C5C", tint: "#E6F0F6" },
          dechet: { DEFAULT: "#0B6B5D", tint: "#DDF1EC" },
          sante: { DEFAULT: "#9B2C1F", tint: "#FDE8E4" },
          poste: { DEFAULT: "#8A5300", tint: "#FEF3C7" },
          ordre: { DEFAULT: "#1F5F94", tint: "#E1EEF8" },
          services: { DEFAULT: "#6B4E9B", tint: "#EEE8F6" },
          culture: { DEFAULT: "#8A4A00", tint: "#FDEBD3" },
        },
        ok: "#1E7A4F",
        warn: "#B45309",
        danger: "#9B2C1F",
        nuit: {
          DEFAULT: "#0F2236",
          surface: "#16324B",
          ink: "#F3F6FA",
          soft: "#B8C7D9",
          accent: "#8CC8F0",
        },
      },
      fontFamily: {
        display: ["var(--font-nunito)", "system-ui", "sans-serif"],
        sans: ["var(--font-inter)", "system-ui", "sans-serif"],
      },
      fontSize: {
        small: ["14px", "20px"],
        body: ["16px", "24px"],
        card: ["18px", "22px"],
        h2: ["20px", "26px"],
        h1: ["30px", "34px"],
      },
      borderRadius: { card: "24px", control: "16px" },
      boxShadow: {
        card: "0 4px 14px rgba(27,42,58,.08)",
        nav: "0 -4px 16px rgba(27,42,58,.10)",
      },
    },
  },
  plugins: [],
};
export default config;
