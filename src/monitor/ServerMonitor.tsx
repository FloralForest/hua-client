import { Activity, ArrowDownToLine, ArrowUpFromLine, CircleAlert, Cpu, HardDrive, LoaderCircle, MemoryStick, RefreshCw, Server } from "lucide-preact";
import { useMemo, useState } from "preact/hooks";
import { ConnectionStatus, sshStatusText, type ManagedProfile } from "../api/sshConnection";
import type { ThemeName } from "../themeStore";
import MetricChart, { type ChartOption } from "./MetricChart";
import { bytes, percent, time, uptime, type MetricsSample } from "./metrics";
import { useServerMetrics } from "./useServerMetrics";
import { chartPalette as palette } from "./palette";
import ServerDetailsPanel from "./ServerDetailsPanel";
import "./monitor.css";

type Props = {
  base: string; visible: boolean; theme: ThemeName; profiles: ManagedProfile[]; preferredId?: string;
  loading: boolean; error: string; onRefreshProfiles: () => void; onOpenServer: (id?: string) => void;
};

function lineOption(history: MetricsSample[], theme: ThemeName, network?: string): ChartOption {
  const color = palette(theme);
  const pairs = network ? [
    { name: "接收", color: color.green, values: history.map((sample) => sample.rates[network]?.received ?? null) },
    { name: "发送", color: color.blue, values: history.map((sample) => sample.rates[network]?.transmitted ?? null) },
  ] : [
    { name: "CPU", color: color.blue, values: history.map((sample) => sample.cpuUsage) },
    { name: "内存", color: color.green, values: history.map((sample) => sample.memory.usedBytes / sample.memory.totalBytes * 100) },
  ];
  return {
    animation: false,
    grid: { left: 58, right: 18, top: 18, bottom: 30 },
    tooltip: { trigger: "axis", renderMode: "richText", backgroundColor: color.panel, borderColor: color.line, textStyle: { color: color.text },
      valueFormatter: (value) => typeof value === "number" ? network ? `${bytes(value)}/s` : percent(value) : "采样中" },
    xAxis: { type: "category", boundaryGap: false, data: history.map((sample) => time(sample.sampledAt)),
      axisLine: { lineStyle: { color: color.line } }, axisTick: { show: false }, axisLabel: { color: color.text, hideOverlap: true, fontSize: 10 } },
    yAxis: { type: "value", min: 0, max: network ? undefined : 100,
      axisLabel: { color: color.text, fontSize: 10, formatter: (value: number) => network ? `${bytes(value)}/s` : `${value}%` },
      splitLine: { lineStyle: { color: color.line, type: "dashed" } } },
    series: pairs.map((item) => ({ name: item.name, type: "line", data: item.values, connectNulls: false,
      // 首次网速只有一个有效点，必须画出标记，不能让真实样本看起来像空图。
      symbol: "circle", symbolSize: 5, showSymbol: item.values.filter((value) => value !== null).length === 1, smooth: false,
      lineStyle: { color: item.color, width: 2 }, itemStyle: { color: item.color },
      areaStyle: { color: item.color, opacity: 0.04 } })),
  };
}

function diskOption(sample: MetricsSample, theme: ThemeName): ChartOption {
  const color = palette(theme), disk = sample.disk!;
  const used = disk.usagePercent;
  return { animation: false, tooltip: { trigger: "item", renderMode: "richText", backgroundColor: color.panel, borderColor: color.line,
    textStyle: { color: color.text }, valueFormatter: (value) => `${Number(value).toFixed(1)}%` },
    series: [{ type: "pie", radius: ["69%", "84%"], center: ["50%", "50%"], startAngle: 90,
      label: { show: false }, emphasis: { scale: false }, data: [
        { name: "已使用", value: used, itemStyle: { color: used >= 90 ? color.red : used >= 80 ? color.yellow : color.blue } },
        { name: "剩余比例", value: 100 - used, itemStyle: { color: color.line } },
      ] }] };
}

export default function ServerMonitor({ base, visible, theme, profiles, preferredId, loading, error, onRefreshProfiles, onOpenServer }: Props) {
  const [chosen, setChosen] = useState(preferredId ?? "");
  const [networkName, setNetworkName] = useState("");
  const [detailsRevision, setDetailsRevision] = useState(0);
  const profile = profiles.find((item) => item.id === chosen) ?? profiles.find((item) => item.id === preferredId) ?? profiles[0];
  const connected = profile?.status === ConnectionStatus.CONNECTED;
  const metrics = useServerMetrics(base, profile?.id ?? "", connected, visible);
  const latest = metrics.history[metrics.history.length - 1];
  const network = latest?.networks.find((item) => item.name === networkName)
    ?? latest?.networks.find((item) => /^(eth|en|wl)/.test(item.name)) ?? latest?.networks[0];
  const rate = network ? latest?.rates[network.name] : undefined;
  const memoryPercent = latest ? latest.memory.usedBytes / latest.memory.totalBytes * 100 : null;
  const resourceOption = useMemo(() => lineOption(metrics.history, theme), [metrics.history, theme]);
  const networkOption = useMemo(() => lineOption(metrics.history, theme, network?.name), [metrics.history, theme, network?.name]);
  const rootOption = useMemo(() => latest?.disk ? diskOption(latest, theme) : undefined, [latest, theme]);
  // 后台请求只控制防重和刷新按钮，不让高频采样反复切换顶部状态文案。
  const state = !connected ? "未连接" : metrics.error ? "采集失败" : metrics.paused ? "已暂停" : "监控中";
  const counts = profiles.reduce((result, item) => { result[item.status]++; return result; }, [0, 0, 0, 0]);
  const empty = !profile ? "暂无服务器" : !connected ? "SSH 未连接" : metrics.error ? "暂无有效样本" : "正在读取系统指标…";

  return <div class="server-monitor" data-state={state}>
    <header class="monitor-header">
      <h1><Activity size={18} />服务器监控</h1>
      <div class="monitor-controls">
        <label class="monitor-auto"><input type="checkbox" checked={metrics.automatic} onChange={(event) => metrics.setAutomatic(event.currentTarget.checked)} />自动更新</label>
        <select aria-label="采样间隔" value={metrics.interval} onChange={(event) => metrics.setInterval(Number(event.currentTarget.value))}>
          <option value={500}>500ms</option><option value={3000}>3s</option><option value={5000}>5s</option><option value={15000}>15s</option>
        </select>
        <button class="icon-button" type="button" title="刷新监控数据" aria-label="刷新监控数据" disabled={metrics.pending || !connected}
          onClick={() => { metrics.refresh(); setDetailsRevision((value) => value + 1); }}><RefreshCw size={16} class={metrics.pending ? "spin" : ""} /></button>
      </div>
    </header>
    <div class="monitor-body">
      <div class="monitor-target-row">
        <label class="monitor-target"><Server size={17} /><select aria-label="监控服务器" value={profile?.id ?? ""}
          disabled={!profiles.length || loading} onChange={(event) => setChosen(event.currentTarget.value)}>
          {!profiles.length && <option value="">暂无服务器</option>}
          {profiles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <span class="monitor-live" data-level={metrics.error ? "error" : !connected || metrics.paused ? "waiting" : "normal"} role="status">
          <span class="status-dot" />{state}
        </span>
        <div class="monitor-fleet" aria-label="服务器连接概览"><span>已连接 <b>{counts[1]}</b></span><span>未连接 <b>{counts[0]}</b></span>
          {(counts[2] > 0 || counts[3] > 0) && <span>连接中 / 失败 <b>{counts[2]} / {counts[3]}</b></span>}</div>
        <time class="monitor-updated">{latest ? `${!connected || metrics.error || metrics.paused ? "上次采样" : "更新于"} ${time(latest.sampledAt)}` : "尚未采样"}</time>
      </div>
      {error && <div class="monitor-alert" role="alert"><CircleAlert size={16} /><span>{error}</span>
        <button class="icon-button" type="button" title="重新加载服务器" aria-label="重新加载服务器" disabled={loading} onClick={onRefreshProfiles}><RefreshCw size={15} /></button></div>}
      {metrics.error && <div class="monitor-alert" role="alert"><CircleAlert size={16} /><span>{metrics.error}{latest ? " 当前显示上次成功采样。" : ""}</span></div>}
      {!connected && <div class="monitor-notice"><Server size={16} /><span>{loading ? "正在加载服务器…" : empty}</span>
        <button type="button" class="text-button" onClick={() => onOpenServer(profile?.id)}>前往服务器</button></div>}

      <div class="monitor-stat-strip">
        <div class="monitor-stat" data-metric="cpu"><Cpu size={17} /><span>CPU</span><strong data-level={latest?.cpuUsage != null && latest.cpuUsage >= 90 ? "error" : "normal"}>{percent(latest?.cpuUsage)}</strong><small>{latest ? `${latest.cpuCores} 核` : "等待采样"}</small></div>
        <div class="monitor-stat" data-metric="memory"><MemoryStick size={17} /><span>内存</span><strong>{percent(memoryPercent)}</strong><small>{latest ? `${bytes(latest.memory.usedBytes)} / ${bytes(latest.memory.totalBytes)}` : "等待采样"}</small></div>
        <div class="monitor-stat" data-metric="disk"><HardDrive size={17} /><span>根分区 /</span><strong data-level={latest?.disk && latest.disk.usagePercent >= 90 ? "error" : "normal"}>{percent(latest?.disk?.usagePercent)}</strong><small>{latest?.disk ? `${bytes(latest.disk.usedBytes)} / ${bytes(latest.disk.totalBytes)}` : latest ? "暂不可用" : "等待采样"}</small></div>
        <div class="monitor-stat" data-metric="network"><Activity size={17} /><span>网络 <small>{network?.name ?? ""}</small></span><strong class="network-rate"><ArrowDownToLine size={15} />{rate?.received != null ? `${bytes(rate.received)}/s` : latest ? "采样中" : "—"}</strong>
          <small><ArrowUpFromLine size={12} /> {rate?.transmitted != null ? `${bytes(rate.transmitted)}/s` : "等待下一个样本"}</small></div>
      </div>

      <div class="monitor-grid">
        <section class="monitor-section resources-section">
          <header><h2>资源趋势</h2><div class="monitor-legend"><span class="legend-blue">CPU</span><span class="legend-green">内存</span></div><small>{metrics.history.length} 个样本</small></header>
          {latest ? <MetricChart theme={theme} option={resourceOption} label="CPU 和内存使用率趋势" />
            : <div class="monitor-chart-empty">{metrics.pending && <LoaderCircle class="spin" size={20} />}<span>{empty}</span></div>}
        </section>
        <section class="monitor-section disk-section"><header><h2>根分区 /</h2><HardDrive size={15} /></header>
          {rootOption ? <div class="monitor-disk"><MetricChart theme={theme} option={rootOption} label="根分区磁盘使用率" />
            <div class="disk-center"><strong>{percent(latest.disk?.usagePercent)}</strong><span>已使用</span></div>
          </div> : <div class="monitor-chart-empty"><HardDrive size={25} /><span>{latest ? "磁盘指标暂不可用" : empty}</span></div>}
          <dl class="disk-space"><div><dt>已使用</dt><dd>{bytes(latest?.disk?.usedBytes)}</dd></div><div><dt>可用</dt><dd>{bytes(latest?.disk?.availableBytes)}</dd></div></dl>
        </section>
        <section class="monitor-section network-section"><header><h2>网络速率</h2><div class="monitor-legend"><span class="legend-green">接收</span><span class="legend-blue">发送</span></div>
          {network && <select aria-label="网络接口" value={network.name} onChange={(event) => setNetworkName(event.currentTarget.value)}>
            {latest.networks.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
          </select>}</header>
          {latest && network ? <MetricChart theme={theme} option={networkOption} label={`${network.name} 接收和发送速率趋势`} />
            : <div class="monitor-chart-empty"><Activity size={25} /><span>{latest ? "暂无网络接口" : empty}</span></div>}
          {latest && rate?.received == null && <p class="monitor-sampling" role="status">等待两个连续样本</p>}
        </section>
        <section class="monitor-section info-section"><header><h2>服务器信息</h2><Server size={15} /></header>
          <dl class="monitor-info">
            <div><dt>连接地址</dt><dd>{profile ? <code>{profile.host}:{profile.port}</code> : "—"}</dd></div>
            <div><dt>SSH 用户</dt><dd>{profile?.username ?? "—"}</dd></div>
            <div><dt>连接状态</dt><dd>{profile ? sshStatusText[profile.status] : "—"}</dd></div>
            <div><dt>主机名</dt><dd>{latest?.hostname ?? "—"}</dd></div>
            <div><dt>系统</dt><dd>{latest?.system ?? "—"}</dd></div>
            <div><dt>运行时间</dt><dd>{latest ? uptime(latest.uptimeSeconds) : "—"}</dd></div>
            <div><dt>负载 1 / 5 / 15 分钟</dt><dd>{latest?.loadAverage.map((value) => value.toFixed(2)).join(" / ") ?? "—"}</dd></div>
            <div><dt>Swap</dt><dd>{latest ? latest.swap.totalBytes ? `${bytes(latest.swap.usedBytes)} / ${bytes(latest.swap.totalBytes)}` : "未启用" : "—"}</dd></div>
          </dl>
        </section>
      </div>
      <ServerDetailsPanel key={base} base={base} id={profile?.id ?? ""} connected={connected} visible={visible}
        automatic={metrics.automatic} interval={metrics.interval} revision={detailsRevision} theme={theme} />
    </div>
  </div>;
}
