import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo } from "preact/hooks";

export function MessageBody({ text }: { text: string }) {
  const html = useMemo(() => {
    // Markdown 只用于展示；模型输出的 HTML 仍需清洗，不能执行脚本或事件处理器。
    const safe = DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: true }));
    const document = new DOMParser().parseFromString(safe, "text/html");
    document.querySelectorAll("a").forEach((link) => {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    });
    return document.body.innerHTML;
  }, [text]);
  return <div class="message-text markdown-body" dangerouslySetInnerHTML={{ __html: html }} />;
}
