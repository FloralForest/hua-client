import type { ThemeName } from "../themeStore";

/** Canvas 不解析 CSS 变量，图表共同使用与工作区一致的主题色。 */
export function chartPalette(theme: ThemeName) {
  return theme === "dark"
    ? { panel: "#1b1e23", text: "#b1b8c4", line: "#2c3037", blue: "#70b0ff", green: "#62db95", yellow: "#f4d06f", red: "#ff818a" }
    : { panel: "#ffffff", text: "#536072", line: "#dfe3ea", blue: "#3157a7", green: "#1c7849", yellow: "#87630c", red: "#b3303c" };
}
