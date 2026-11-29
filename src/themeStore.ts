import type { ITheme } from "@xterm/xterm";
import { useState } from "preact/hooks";

const key = "huassh:theme:v1";

const themes = {
  dark: {
    scheme: "dark",
    colors: {
      text: "#e2e6eb", activity: "#18191b", surface: "#212224", panel: "#292b2e",
      line: "#34363a", "control-line": "#45474d", hover: "#303237", muted: "#a8afb9",
      subtle: "#919aa6", blue: "#90bcff", "blue-hover": "#b1d0ff", "blue-solid": "#2762b3",
      "blue-solid-hover": "#3473c7", "blue-soft": "#202f46", "blue-line": "#394f6f",
      accent: "#88cab2", "teal-soft": "#20342f", "teal-line": "#38584e",
      danger: "#f0a49e", "danger-fill": "#973f39", "danger-hover": "#ac4942",
      "danger-soft": "#392527", "danger-line": "#734647", warning: "#e5b774",
      "on-solid": "#ffffff", shadow: "#00000055", scrim: "#00000080",
    },
    terminal: {
      background: "#1b1c1e", foreground: "#e2e6eb", cursor: "#90bcff", cursorAccent: "#1b1c1e",
      selectionBackground: "#34517c", black: "#191a1c", red: "#ed9189", green: "#88cab2",
      yellow: "#e5b774", blue: "#90bcff", magenta: "#d9a4db", cyan: "#8bcbd3", white: "#dce0e5",
      brightBlack: "#8c929b", brightRed: "#ffafa7", brightGreen: "#a3dfc5", brightYellow: "#f4ce91",
      brightBlue: "#b1d0ff", brightMagenta: "#eebcf0", brightCyan: "#abe0e6", brightWhite: "#f5f6f7",
    },
  },
  light: {
    scheme: "light",
    colors: {
      text: "#273141", activity: "#eef0f4", surface: "#f5f6f8", panel: "#ffffff",
      line: "#dfe3ea", "control-line": "#c9d0dc", hover: "#e8ecf2", muted: "#536072",
      subtle: "#606d80", blue: "#3157a7", "blue-hover": "#244380", "blue-solid": "#3157a7",
      "blue-solid-hover": "#254681", "blue-soft": "#e8effb", "blue-line": "#c1d1ed",
      accent: "#276d64", "teal-soft": "#eaf4f0", "teal-line": "#cbe3da",
      danger: "#a13936", "danger-fill": "#a13936", "danger-hover": "#882c2a",
      "danger-soft": "#fff2ef", "danger-line": "#edc9c4", warning: "#875d25",
      "on-solid": "#ffffff", shadow: "#27395926", scrim: "#28354f46",
    },
    terminal: {
      background: "#fcfcfd", foreground: "#273141", cursor: "#3157a7", cursorAccent: "#fcfcfd",
      selectionBackground: "#dce7fb", black: "#253044", red: "#a13936", green: "#28634d",
      yellow: "#8a5e1c", blue: "#3157a7", magenta: "#854678", cyan: "#276d64", white: "#59677d",
      brightBlack: "#657389", brightRed: "#b5443e", brightGreen: "#317757", brightYellow: "#926320",
      brightBlue: "#2f65ba", brightMagenta: "#944486", brightCyan: "#207482", brightWhite: "#47566b",
    },
  },
} satisfies Record<string, { scheme: string; colors: Record<string, string>; terminal: ITheme & { background: string } }>;

export type ThemeName = keyof typeof themes;

export function useThemeStore() {
  const [name, setName] = useState<ThemeName>(() => {
    try { return localStorage.getItem(key) === "light" ? "light" : "dark"; }
    catch { return "dark"; }
  });
  const { scheme, colors, terminal } = themes[name];
  const style = Object.fromEntries(Object.entries(colors).map(([token, value]) => [`--${token}`, value]));
  return {
    name, terminal, style: { ...style, "--scheme": scheme, "--terminal": terminal.background },
    toggle() {
      const next = name === "dark" ? "light" : "dark";
      setName(next);
      try { localStorage.setItem(key, next); } catch { /* Theme still applies for this window. */ }
    },
  };
}
