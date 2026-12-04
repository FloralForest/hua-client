import { useEffect, useRef } from "preact/hooks";
import { init, use, type ComposeOption, type EChartsType } from "echarts/core";
import { LineChart, PieChart, type LineSeriesOption, type PieSeriesOption } from "echarts/charts";
import { AriaComponent, GridComponent, TooltipComponent, type GridComponentOption, type TooltipComponentOption } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { ThemeName } from "../themeStore";

// 按需引入，并随监控页面懒加载；不把整套 ECharts 放进 SSH 首屏。
use([LineChart, PieChart, AriaComponent, GridComponent, TooltipComponent, CanvasRenderer]);
export type ChartOption = ComposeOption<LineSeriesOption | PieSeriesOption | GridComponentOption | TooltipComponentOption>;

export default function MetricChart({ option, theme, label }: { option: ChartOption; theme: ThemeName; label: string }) {
  const element = useRef<HTMLDivElement>(null);
  const instance = useRef<EChartsType>();
  const latest = useRef(option);
  latest.current = option;
  useEffect(() => {
    const node = element.current!;
    function resize() {
      if (!node.clientWidth || !node.clientHeight) return;
      if (!instance.current) {
        instance.current = init(node, undefined, { renderer: "canvas" });
        instance.current.setOption(latest.current);
      } else instance.current.resize();
      node.dataset.ready = "true";
    }
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    resize();
    return () => { observer.disconnect(); instance.current?.dispose(); instance.current = undefined; };
  }, []);
  useEffect(() => { instance.current?.setOption(option, { notMerge: true }); }, [option, theme]);
  return <div ref={element} class="metric-chart" role="img" aria-label={label} />;
}
