import type { Config } from "tailwindcss";
const config: Config = {
  content: ["./app/**/*.{js,ts,jsx,tsx}"],
  theme: { extend: { colors: { ink: "#080d1b", panel: "#101a30", line: "#22314d", blue: "#4d8dff" } } },
  plugins: []
};
export default config;