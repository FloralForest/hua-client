import { Activity, CircleAlert, HardDrive, ListOrdered, Search } from "lucide-preact";
import { useMemo, useState } from "preact/hooks";
import type { ThemeName } from "../themeStore";
import MetricChart, { type ChartOption } from "./MetricChart";
import { type IoSample } from "./details";
import { bytes, percent, time } from "./metrics";
import { chartPalette } from "./palette";
import { useServerDetails } from "./useServerDetails";

type Props = { base: string; id: string; connected: boolean; visible: boolean; automatic: boolean; interval: number; revision: number; theme: ThemeName };
const level = (value?: number | null) => value != null && value >= 90 ? "error" : value != null && value >= 75 ? "waiting" : "normal";

function ioOption(history: IoSample[], name: string, mode: "bytes" | "iops", theme: ThemeName): ChartOption {
  const colors = chartPalette(theme);
  const pairs = [{ title: "读取", key: mode === "bytes" ? "read" : "readIops", color: colors.green },
    { title: "写入", key: mode === "bytes" ? "write" : "writeIops", color: colors.blue }] as const;
  const format = (value: number) => mode === "bytes" ? `${bytes(value)}/s` : `${value.toFixed(1)} 次/s`;
  return { animation: false, grid: { left: 69, right: 14, top: 18, bottom: 30 },
    tooltip: { trigger: "axis", renderMode: "richText", backgroundColor: colors.panel, borderColor: colors.line, textStyle: { color: colors.text },
      valueFormatter: (value) => typeof value === "number" ? format(value) : "—" },
    xAxis: { type: "category", boundaryGap: false, data: history.map((item) => time(item.sampledAt)), axisTick: { show: false },
      axisLine: { lineStyle: { color: colors.line } }, axisLabel: { color: colors.text, fontSize: 10, hideOverlap: true } },
    yAxis: { type: "value", min: 0, axisLabel: { color: colors.text, fontSize: 10, formatter: format }, splitLine: { lineStyle: { color: colors.line, type: "dashed" } } },
    series: pairs.map((item) => {
      const values = history.map((sample) => sample.rates[name]?.[item.key] ?? null);
      return { type: "line", name: item.title, data: values, connectNulls: false, smooth: false, symbol: "circle", symbolSize: 5,
        showSymbol: values.filter((value) => value !== null).length === 1, lineStyle: { color: item.color, width: 2 }, itemStyle: { color: item.color } };
    }) };
}

export default function ServerDetailsPanel({ base, id, connected, visible, automatic, interval, revision, theme }: Props) {
  const details = useServerDetails(base, id, connected, visible, automatic, interval, revision);
  const [deviceName, setDeviceName] = useState("");
  const [mode, setMode] = useState<"bytes" | "iops">("bytes");
  const [rank, setRank] = useState<"cpu" | "memory">("cpu");
  const [query, setQuery] = useState("");
  const latest = details.latest;
  const device = latest?.disks.find((item) => item.name === deviceName) ?? latest?.disks[0];
  const lastIo = details.history[details.history.length - 1];
  const rates = device ? lastIo?.rates[device.name] : undefined;
  const rows = latest ? rank === "cpu" ? latest.cpuProcesses : latest.memoryProcesses : [];
  const mounts = latest?.mounts.filter((item) => `${item.mountPoint} ${item.fileSystem}`.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const option = useMemo(() => device ? ioOption(details.history, device.name, mode, theme) : undefined, [details.history, device?.name, mode, theme]);
  // 最新计数重置只留下断点，仍保留此前有效的趋势，不让整张图消失。
  const ready = !!device && details.history.some((sample) => {
    const value = sample.rates[device.name];
    return value && [value.read, value.write, value.readIops, value.writeIops].some((item) => item !== null);
  });
  const empty = !connected ? "SSH 未连接" : details.error ? "暂无有效数据" : details.pending ? "正在读取扩展指标…" : "暂无数据";

  return <div class="server-details" data-samples={details.history.length} aria-label="磁盘和进程监控">
    <header class="details-heading"><h2><HardDrive size={16} />磁盘与进程</h2><small>{latest ? `扩展更新于 ${time(latest.sampledAt)}` : "尚无扩展数据"}</small></header>
    {details.error && <div class="monitor-alert details-alert" role="alert"><CircleAlert size={16} /><span>{details.error}{latest ? " 当前显示上次成功采样。" : ""}</span></div>}
    {!!latest?.warnings.length && <p class="details-warning" role="status"><CircleAlert size={14} />{latest.warnings.join(" ")}</p>}
    <section class="monitor-section mounts-section">
      <header><h2>磁盘挂载点</h2><small>{latest ? `${latest.mounts.length} 个${latest.mountsTruncated ? " · 已截断" : ""}` : "—"}</small>
        <label class="mount-filter"><Search size={13} /><input aria-label="筛选挂载点" placeholder="筛选挂载点" value={query} onInput={(event) => setQuery(event.currentTarget.value)} /></label></header>
      <div class="details-table-wrap" role="region" aria-label="挂载点容量与 inode" tabIndex={0}>
        <table class="details-table mounts-table"><thead><tr><th>挂载点</th><th>文件系统</th><th>容量</th><th>已使用</th><th>可用</th><th>使用率</th><th>inode 使用率</th></tr></thead>
          <tbody>{mounts.map((item) => <tr key={item.mountPoint}><td class="mount-name" title={item.mountPoint}>{item.mountPoint}</td><td>{item.fileSystem}</td>
            <td>{bytes(item.space?.totalBytes)}</td><td>{bytes(item.space?.usedBytes)}</td><td>{bytes(item.space?.availableBytes)}</td>
            <td data-level={level(item.space?.usagePercent)}><div class="mount-utilization"><progress max={100} value={item.space?.usagePercent ?? 0} hidden={!item.space} />{percent(item.space?.usagePercent)}</div></td>
            <td data-level={level(item.inodes?.usagePercent)} title={item.inodes ? `${item.inodes.used} / ${item.inodes.total}` : "暂不可用"}>{percent(item.inodes?.usagePercent)}</td></tr>)}</tbody>
        </table>
        {!mounts.length && <p class="details-empty">{latest && query ? "没有匹配的挂载点" : empty}</p>}
      </div>
    </section>
    <div class="details-grid">
      <section class="monitor-section io-section" data-samples={details.history.length}>
        <header><h2><Activity size={15} />磁盘 IO</h2><div class="details-segment" role="group" aria-label="磁盘 IO 指标">
          <button type="button" aria-pressed={mode === "bytes"} onClick={() => setMode("bytes")}>读写速率</button>
          <button type="button" aria-pressed={mode === "iops"} onClick={() => setMode("iops")}>IOPS</button></div>
          {device && <select aria-label="IO 设备" value={device.name} onChange={(event) => setDeviceName(event.currentTarget.value)}>
            {latest?.disks.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}</select>}</header>
        <div class="io-legend monitor-legend"><span class="legend-green">读取</span><span class="legend-blue">写入</span></div>
        {option && ready ? <MetricChart option={option} theme={theme} label={`${device!.name} 磁盘${mode === "bytes" ? "读写速率" : "IOPS"}趋势`} />
          : <div class="monitor-chart-empty"><HardDrive size={23} /><span>{device ? "等待连续 IO 样本" : latest ? "没有可读取的块设备" : empty}</span></div>}
        <dl class="io-values"><div><dt>读取</dt><dd>{rates?.read != null ? `${bytes(rates.read)}/s` : "—"}</dd></div><div><dt>写入</dt><dd>{rates?.write != null ? `${bytes(rates.write)}/s` : "—"}</dd></div>
          <div><dt>读 IOPS</dt><dd>{rates?.readIops?.toFixed(1) ?? "—"}</dd></div><div><dt>写 IOPS</dt><dd>{rates?.writeIops?.toFixed(1) ?? "—"}</dd></div></dl>
      </section>
      <section class="monitor-section processes-section"><header><h2><ListOrdered size={15} />进程 Top 10</h2><div class="details-segment" role="group" aria-label="进程排行依据">
        <button type="button" aria-pressed={rank === "cpu"} onClick={() => setRank("cpu")}>CPU</button><button type="button" aria-pressed={rank === "memory"} onClick={() => setRank("memory")}>内存</button></div>
        <small>{latest ? `可见 ${latest.visibleProcesses} 个进程${latest.processesTruncated ? " · 已截断" : ""}` : "—"}</small></header>
        <div class="details-table-wrap processes-wrap" role="region" aria-label="进程资源排行" tabIndex={0}>
          <table class="details-table processes-table"><thead><tr><th>PID</th><th>进程</th><th title="100% 表示占满一个逻辑核，多线程进程可超过 100%。">CPU / 单核</th><th>内存 RSS</th></tr></thead>
            <tbody>{rows.map((item) => <tr key={item.pid}><td>{item.pid}</td><td class="process-name" title={item.name}>{item.name}</td><td>{percent(item.cpuPercent)}</td><td>{bytes(item.memoryBytes)}</td></tr>)}</tbody>
          </table>{!rows.length && <p class="details-empty">{latest ? "暂无可比较的进程样本" : empty}</p>}
        </div>
      </section>
    </div>
  </div>;
}
