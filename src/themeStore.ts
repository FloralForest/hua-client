import type { ITheme } from "@xterm/xterm";
import { useState } from "preact/hooks";

const key = "huassh:theme:v1";

const themes = {
  dark: {
    scheme: "dark",
    // 黑色承载工作区，蓝色用于操作，绿/黄/红分别表示正常、等待和异常。
    colors: {
      text: "#e6e8ec", activity: "#090a0c", surface: "#131519", panel: "#1b1e23",
      line: "#2c3037", "control-line": "#434953", hover: "#252a31", muted: "#b1b8c4",
      subtle: "#8f99a8", blue: "#70b0ff", "blue-hover": "#9ac8ff", "blue-solid": "#2563eb",
      "blue-solid-hover": "#2d6ce0", "blue-soft": "#18263e", "blue-line": "#31517e",
      accent: "#62db95", "teal-soft": "#16291f", "teal-line": "#315b42",
      danger: "#ff818a", "danger-fill": "#bc2835", "danger-hover": "#cf3542",
      "danger-soft": "#301b20", "danger-line": "#72333e", warning: "#f4d06f",
      "warning-soft": "#2a2517", "warning-line": "#655329",
      "on-solid": "#ffffff", shadow: "#00000055", scrim: "#00000080",
    },
    terminal: {
      background: "#0b0c0e", foreground: "#e6e8ec", cursor: "#70b0ff", cursorAccent: "#0b0c0e",
      selectionBackground: "#254b7e", black: "#131519", red: "#ff818a", green: "#62db95",
      yellow: "#f4d06f", blue: "#70b0ff", magenta: "#d9a4db", cyan: "#8bcbd3", white: "#e6e8ec",
      brightBlack: "#8f99a8", brightRed: "#ffa2a9", brightGreen: "#8ce9b3", brightYellow: "#ffe49c",
      brightBlue: "#a4ccff", brightMagenta: "#eebcf0", brightCyan: "#abe0e6", brightWhite: "#ffffff",
    },
  },
  light: {
    scheme: "light",
    colors: {
      text: "#273141", activity: "#eef0f4", surface: "#f5f6f8", panel: "#ffffff",
      line: "#dfe3ea", "control-line": "#c9d0dc", hover: "#e8ecf2", muted: "#536072",
      subtle: "#606d80", blue: "#3157a7", "blue-hover": "#244380", "blue-solid": "#3157a7",
      "blue-solid-hover": "#254681", "blue-soft": "#e8effb", "blue-line": "#c1d1ed",
      accent: "#1c7849", "teal-soft": "#edf7f0", "teal-line": "#c7e5d0",
      danger: "#b3303c", "danger-fill": "#b3303c", "danger-hover": "#96232d",
      "danger-soft": "#fff1f2", "danger-line": "#edc9d0", warning: "#87630c",
      "warning-soft": "#fff7dc", "warning-line": "#faedc9",
      "on-solid": "#ffffff", shadow: "#27395926", scrim: "#28354f46",
    },
    terminal: {
      background: "#fcfcfd", foreground: "#273141", cursor: "#3157a7", cursorAccent: "#fcfcfd",
      selectionBackground: "#dce7fb", black: "#253044", red: "#b3303c", green: "#1c7849",
      yellow: "#87630c", blue: "#3157a7", magenta: "#854678", cyan: "#276d64", white: "#59677d",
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
