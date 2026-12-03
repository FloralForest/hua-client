import { Download, FileUp, RefreshCw, Workflow } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { isRecord } from "../../api/request";
import type { ThemeName } from "../../themeStore";
import type { DiagramUpdate } from "../types/api";
import { extractDiagram } from "../utils/diagram";

const ORIGIN = "https://embed.diagrams.net";
const EMPTY = '<mxfile><diagram name="流程图"><mxGraphModel grid="1" page="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';
const editorUrl = (theme: ThemeName) => `${ORIGIN}/?${new URLSearchParams({ embed: "1", proto: "json", ui: "kennedy", lang: "zh",
  spin: "1", libraries: "1", noExitBtn: "1", saveAndExit: "0", dark: theme === "dark" ? "1" : "0" })}`;

function download(data: string, type: string, name: string) {
  const href = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = href; link.download = name;
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(href), 1000);
}

/** 官方 embed JSON 协议；画布用 draw.io 引擎，不将 XML 插入宿主页面 DOM。 */
export default function DrawioEditor({ diagram, theme, onDiagramApplied, toolbarActions }: {
  diagram: DiagramUpdate | null; theme: ThemeName; onDiagramApplied: (diagram: DiagramUpdate) => void; toolbarActions?: ComponentChildren;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const initialised = useRef(false);
  const latestXml = useRef(diagram?.xml ?? EMPTY);
  const loading = useRef<{ xml: string; diagram: DiagramUpdate | null }>();
  const callback = useRef(onDiagramApplied);
  callback.current = onDiagramApplied;
  const [attempt, setAttempt] = useState(0);
  const [loadRevision, setLoadRevision] = useState(0);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const exportTimer = useRef<number>();
  const exportFormat = useRef<"xml" | "xmlsvg">("xmlsvg");
  const exportPending = useRef(false);
  const mounted = useRef(true);
  const currentTheme = useRef(theme);
  currentTheme.current = theme;
  // src 只负责首次外观；改 src 会重启跨域编辑器并丢失尚未 autosave 的编辑和撤销栈。
  const initialUrl = useRef(editorUrl(theme));

  const post = (message: Record<string, unknown>) => frame.current?.contentWindow?.postMessage(JSON.stringify(message), ORIGIN);
  const applyTheme = () => post({ action: "invokeAction", actionName: currentTheme.current === "dark" ? "darkMode" : "lightMode" });
  function load(xml: string, update: DiagramUpdate | null) {
    loading.current = { xml, diagram: update };
    latestXml.current = xml;
    setLoadRevision((value) => value + 1);
    setPhase("loading"); setError("");
    if (initialised.current) post({ action: "load", xml, autosave: 1, dark: currentTheme.current === "dark" });
  }

  useEffect(() => {
    // 明确设置深/浅色，不用 toggle，快速连点或系统主题不同也不会反向。
    if (initialised.current) applyTheme();
  }, [theme]);

  useEffect(() => {
    // 即使两次回复 XML 一样，也发送新的 load，等待这次加载确认。
    load(diagram?.xml ?? EMPTY, diagram);
  }, [diagram]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPhase((current) => current === "loading" ? "error" : current);
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [attempt, loadRevision]);

  useEffect(() => {
    function receive(event: MessageEvent) {
      // 同域的另一个窗口也不可信：必须同时匹配精确 origin 和当前 iframe 的 WindowProxy。
      if (event.origin !== ORIGIN || event.source !== frame.current?.contentWindow || typeof event.data !== "string"
        || event.data.length > 12_000_000) return;
      let value: unknown;
      try { value = JSON.parse(event.data); } catch { return; }
      if (!isRecord(value)) return;
      if (value.event === "init") {
        initialised.current = true;
        post({ action: "load", xml: loading.current?.xml ?? latestXml.current, autosave: 1, dark: currentTheme.current === "dark" });
        applyTheme();
      } else if (value.event === "load") {
        const pending = loading.current;
        if (!pending) return;
        if (value.error) { setPhase("error"); setError("图表加载失败，原始结果尚未保存。"); return; }
        // 不接受旧图或错误 XML 的 load；autosave/save 也不能代替模型结果的渲染确认。
        if (value.xml !== pending.xml) return;
        loading.current = undefined;
        // load 排队期间可能已切换主题；用当前主题收尾，不能回到请求发出时的旧颜色。
        applyTheme();
        setPhase("ready"); setNotice("图表已加载"); setError("");
        if (pending.diagram) callback.current(pending.diagram);
      } else if (value.event === "autosave" || value.event === "save") {
        if (loading.current || typeof value.xml !== "string" || extractDiagram(value.xml).kind !== "diagram") return;
        latestXml.current = value.xml;
        if (value.event === "save") exportDiagram("xmlsvg", value.xml);
      } else if (value.event === "export") {
        if (!exportPending.current) return;
        exportPending.current = false;
        window.clearTimeout(exportTimer.current); setExporting(false);
        if (exportFormat.current === "xml") {
          const xml = typeof value.data === "string" && value.data.trim().startsWith("<") ? value.data : value.xml;
          if (typeof xml !== "string" || extractDiagram(xml).kind !== "diagram") { setError("未收到有效的 drawio 文件，请重新下载。"); return; }
          latestXml.current = xml;
          download(xml, "application/xml", "流程图.drawio"); setNotice("已下载 drawio"); setError(""); return;
        }
        if (typeof value.data !== "string" || !/^data:image\/svg\+xml(?:;[^,]*)?,/.test(value.data)) {
          setError("未收到有效的 SVG，请重新导出。"); return;
        }
        try {
          const comma = value.data.indexOf(",");
          const svg = value.data.slice(0, comma).includes(";base64")
            ? new TextDecoder().decode(Uint8Array.from(atob(value.data.slice(comma + 1)), (char) => char.charCodeAt(0)))
            : decodeURIComponent(value.data.slice(comma + 1));
          const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
          if (doc.querySelector("parsererror") || doc.documentElement.localName !== "svg") throw new Error();
          // 作为下载文件，不注入 HTML；保留 xmlsvg 中的可编辑图表数据。
          download(svg, "image/svg+xml", "流程图.drawio.svg"); setNotice("已导出 SVG"); setError("");
        } catch { setError("SVG 导出数据不完整，请重试。"); }
      }
    }
    window.addEventListener("message", receive);
    return () => { mounted.current = false; window.removeEventListener("message", receive); window.clearTimeout(exportTimer.current); };
  }, []);

  function exportDiagram(format: "xml" | "xmlsvg", xml?: string) {
    if (exportPending.current) return;
    exportPending.current = true;
    // 主动向编辑器取快照，不能仅依赖可能尚未到达的 autosave（尤其刚编辑完就点击下载）。
    exportFormat.current = format;
    setExporting(true); setError("");
    post({ action: "export", format, ...(xml ? { xml } : {}) });
    exportTimer.current = window.setTimeout(() => { exportPending.current = false; setExporting(false); setError("导出等待超时，请重试。"); }, 30_000);
  }

  return <section id="flow-editor" className="diagram-area" aria-label="流程画布">
    <header className="workspace-header">
      <div className="workspace-brand"><Workflow size={17} /><h1>流程图</h1></div>
      <div className="workspace-actions">
        <span className="workspace-status" data-phase={phase} role="status">{phase === "loading" ? "正在连接" : phase === "error" ? "未连接" : notice || "就绪"}</span>
        <button className="icon-button" type="button" title="导入流程图" aria-label="导入流程图" disabled={phase !== "ready"} onClick={() => upload.current?.click()}><FileUp size={16} /></button>
        <button className="icon-button" type="button" title="下载 drawio" aria-label="下载 drawio" disabled={phase !== "ready" || exporting}
          onClick={() => exportDiagram("xml")}><Download size={16} /></button>
        <button className="icon-button" type="button" title="导出 SVG" aria-label="导出 SVG" disabled={phase !== "ready" || exporting} onClick={() => exportDiagram("xmlsvg")}><Download size={16} /><small>SVG</small></button>
        {toolbarActions}
      </div>
    </header>
    <input ref={upload} type="file" accept=".drawio,.xml" hidden onChange={async (event) => {
      const file = event.currentTarget.files?.[0]; event.currentTarget.value = "";
      if (!file) return;
      if (file.size > 2_000_000) { setError("图表文件不能超过 2 MB。"); return; }
      try {
        const text = await file.text();
        if (!mounted.current) return;
        const parsed = extractDiagram(text);
        if (parsed.kind !== "diagram") { setError(parsed.kind === "invalid" ? parsed.message : "文件没有有效图表。"); return; }
        load(parsed.xml, null);
      } catch { if (mounted.current) setError("无法读取图表文件。"); }
    }} />
    {error && <p className="export-error" role="alert">{error}</p>}
    <section className="editor-host" aria-label="draw.io 流程图编辑器">
      <iframe key={attempt} ref={frame} src={initialUrl.current} title="draw.io 流程图编辑器" referrerPolicy="no-referrer" />
      {phase !== "ready" && <div className="editor-state" role="status"><Workflow size={28} />
        <h2>{phase === "loading" ? "正在加载画布" : "暂时无法连接编辑器"}</h2>
        {phase === "error" && <button className="compact-button" type="button" onClick={() => {
          initialised.current = false;
          loading.current ??= { xml: latestXml.current, diagram: null };
          setPhase("loading"); setError(""); setAttempt((value) => value + 1);
        }}><RefreshCw size={15} />重新连接</button>}
      </div>}
    </section>
  </section>;
}
