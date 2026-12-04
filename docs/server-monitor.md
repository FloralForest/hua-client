# Server Monitor

## Scope

- Left activity rail: server monitoring. Does not replace or reconnect the SSH terminal, AI assistant, file browser or diagram workspace.
- Apache ECharts 6.1: CPU/memory history, root filesystem usage, per-interface network rates and per-device disk IO. Loaded only when the monitor is opened.
- Linux only. Uses the already-connected backend-managed SSH session, not desktop SSH. No agent installation, sudo, database changes or Redis.
- Restart the backend after updating Java classes. The frontend remains on the user's existing development server; tests do not occupy port 1420.

## Data Path

`GET /api/v1/ssh/metrics?connectionId=...`

The service validates connection ownership before opening an independent, non-PTY SSH exec channel. The command is fixed in backend source and accepts no client-supplied command, path or user ID. It reads system counters and `df -Pk /`; it never uses the interactive terminal or model tools.

Only chart metrics are returned: sampling time, hostname/kernel, core count, CPU percentage, memory/swap sizes, root filesystem sizes/percentage, three load averages, uptime and interface byte counters. No connection object, password, private key, environment or raw command output is returned.

The new endpoint retains the existing `dev` profile, localhost address/Host and local-origin restrictions. It does not make the application ready for unauthenticated public deployment.

## Sampling And Limits

- Default: wait 500 ms after a sample completes before starting the next. Options: 500ms, 3s, 5s or 15s. Collection/network time is additional; requests never overlap to force the selected rate. Manual refresh and pause are available.
- The top status remains "monitoring" during background requests, including the first request. Pending reads only disable duplicate refreshes; pause, failure and disconnection still have distinct visible states.
- CPU: differences between two `/proc/stat` reads about 200 ms apart. Guest counters are not counted twice; iowait is treated as idle.
- Memory: total minus available, including a fallback for older kernels. Reclaimable cache is not simply counted as used memory.
- Basic disk metric: root filesystem `/` only, not a summary of all mounted disks. Usage percentage follows `df` (reserved blocks can make it differ from used/total). The separate details table lists other mount points.
- Network: difference between counters on the same interface divided by remote uptime difference. Loopback is excluded; virtual interfaces are not added together. First sample, counter reset, restart or a gap over 120 seconds has no fabricated rate.
- Maximum 120 samples per host, 8 recent host keys per monitor instance. History is in browser memory only; reloading the page removes it.
- Hidden monitor, hidden browser tab, pause and disconnected targets stop new requests. Switching targets aborts the old client request and discards late results. An already-running server-side collection remains bounded by its deadline.
- Backend: at most 4 simultaneous samples globally. Basic and details each permit 1 request per connection, so slow details cannot hold the basic request's slot. Basic output: 64 KiB; details output: 512 KiB. Default 10-second deadline. Only that request's channel is closed on timeout.
- Missing optional data is displayed as unavailable, not zero. Read failures retain the last successful sample with an explicit failure state.

## Extended Disk And Process Metrics

`GET /api/v1/ssh/metrics/details?connectionId=...`

- Uses the same ownership check, local-only access guard and `Cache-Control: no-store`. Does not change account isolation or server deletion behavior. The existing default workbench identity is not a production authentication system.
- Separate polling loop: waits at least 5 seconds after completion (15 seconds when the user selects 15s). Basic 500ms / 3s / 5s / 15s behavior is unchanged. Manual refresh updates both; a pending details request is not duplicated. Pause, hidden workspace/tab and disconnection stop details requests too.
- Mount table: mount point, filesystem type, total/used/available capacity, usage percentage and inode usage. Search by mount point or filesystem. No grand total: bind mounts and layered devices can otherwise count the same storage twice.
- Reads only the mount-point/filesystem projection from `/proc/self/mountinfo`; mount options and sources are not exposed. `df -Pkl` / `df -Pil` avoid known network filesystems. Their mount entries remain visible with unavailable capacity, rather than a fabricated zero. Kernel pseudo filesystems are excluded; tmpfs/overlay are retained.
- Mount limits: examines up to 256 mount entries and returns up to 64 display entries, with an explicit truncation flag. Inaccessible data remains unavailable.
- IO: `/proc/diskstats` counters for whole devices present in `/sys/block`; excludes loop/ram/zram and partitions. User selects one device. Physical/device-mapper layers are not summed. At most 128 non-loop/ram/zram diskstat rows are examined, and 64 devices returned. Truncation produces a warning.
- Linux diskstats sector counters use 512 bytes, regardless of hardware sector size. Frontend calculates read/write bytes/s and read/write IOPS from counter differences divided by actual remote uptime differences. First sample, counter rollback, reboot and gaps over 120s have no invented rate. Browser history holds at most 60 IO samples per host and 8 recent host keys; reload clears it.
- Processes: two bounded `/proc/PID/stat` projections about 250ms apart. CPU ranking uses current tick differences, not lifetime average; PID and start tick must match to prevent PID reuse spikes. 100% means one logical core, so a multithreaded process may exceed 100%. RSS uses the remote `getconf PAGESIZE`, not a hardcoded page size.
- Returns separate CPU and memory Top 10. Only PID, comm name, CPU percentage and RSS bytes leave the backend. No cmdline, environment, username, credentials or full process stat. At most 1024 visible/readable process records are examined per snapshot; when limited, ranking is only within those records and the UI marks truncation.
- Permission/tool limitations may remove process rankings without discarding usable mount/IO data. Details errors have their own warning and retain the last good values; they do not change the basic monitoring status or stop its polling.

## Regression

- Frontend: `npm test`, `npm run build`.
- `tests/monitor.test.mjs`: real ECharts canvas pixels and screenshots using local metric/SSH fixtures, desktop/mobile and both themes; races, pause, hidden tabs, counter reset, history bounds, data filtering and terminal preservation.
- Backend: 66 related tests passed: `LinuxServerDetailsTest`, `ServerMetricsPortTest`, `ServerMetricsServiceTest`, `ServerMetricsControllerTest`, plus existing SSH/SFTP contract tests. Includes real awk projection with parentheses in process names; PID reuse, actual page size, device filtering, partial failures, limits, ownership, HTTP guards, independent channels and their shared global budget.
- Frontend: 76 full regression tests passed, including details cadence, slow requests, manual retry, stale-target responses, mount filtering, safe process text, API field whitelists, invalid payloads and IO history/counter resets. TypeScript and production build passed. Vite reports a size warning for the lazy monitor chunk (about 543 kB minified / 184 kB gzip); this dependency is not loaded on the SSH first screen.
- These tests do not authenticate to or sample a user's real SSH server. Actual remote compatibility and production load still need deployment verification.
- Screenshots under `test-results/server-monitor-*.png`, `server-details-*.png` and `server-processes-*.png` use fixture metrics, not measurements of a real server.

## Files In This Extension

Only `hua-client` and `huassh-server` are changed for the three new monitoring sections. Previous monitoring files are listed separately below.

### hua-client

- Added: `src/api/serverDetails.ts`, `src/monitor/details.ts`, `src/monitor/useServerDetails.ts`, `src/monitor/ServerDetailsPanel.tsx`, `src/monitor/palette.ts`.
- Updated: `src/monitor/ServerMonitor.tsx`, `src/monitor/monitor.css`, `tests/monitor.test.mjs`, `docs/server-monitor.md`.

### huassh-server

- Added: `huassh-server-api/src/main/java/cn/bugstack/ai/api/dto/ServerDetailsResponseDTO.java`.
- Added: `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/ssh/model/entity/ServerDetailsEntity.java`.
- Added: `huassh-server-infrastructure/src/main/java/cn/bugstack/ai/infrastructure/adapter/port/LinuxServerDetails.java`.
- Added: `huassh-server-app/src/test/java/cn/bugstack/ai/infrastructure/adapter/port/LinuxServerDetailsTest.java`.
- Updated: `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/ssh/adapter/port/IServerMetricsPort.java`.
- Updated: `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/ssh/service/monitor/ServerMetricsService.java`.
- Updated: `huassh-server-infrastructure/src/main/java/cn/bugstack/ai/infrastructure/adapter/port/ServerMetricsPort.java`.
- Updated: `huassh-server-trigger/src/main/java/cn/bugstack/ai/trigger/http/ServerMetricsController.java`.
- Updated: `huassh-server-app/src/test/java/cn/bugstack/ai/test/api/ServerMetricsControllerTest.java`.
- Updated: `huassh-server-app/src/test/java/cn/bugstack/ai/test/domain/ssh/ServerMetricsServiceTest.java`.
- Updated: `huassh-server-app/src/test/java/cn/bugstack/ai/test/infrastructure/ServerMetricsPortTest.java`.

## Changed Files

### hua-client

- `package.json`
- `package-lock.json`
- `src/ActivityBar.tsx`
- `src/App.tsx`
- `src/api/serverMetrics.ts`
- `src/monitor/MetricChart.tsx`
- `src/monitor/ServerMonitor.tsx`
- `src/monitor/metrics.ts`
- `src/monitor/useServerMetrics.ts`
- `src/monitor/monitor.css`
- `tests/monitor.test.mjs`
- `tests/workbench.test.mjs`
- `docs/server-monitor.md`

### huassh-server

- `huassh-server-api/src/main/java/cn/bugstack/ai/api/dto/ServerMetricsResponseDTO.java`
- `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/ssh/model/entity/ServerMetricsEntity.java`
- `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/ssh/adapter/port/IServerMetricsPort.java`
- `huassh-server-domain/src/main/java/cn/bugstack/ai/domain/ssh/service/monitor/ServerMetricsService.java`
- `huassh-server-infrastructure/src/main/java/cn/bugstack/ai/infrastructure/adapter/port/ServerMetricsPort.java`
- `huassh-server-trigger/src/main/java/cn/bugstack/ai/trigger/http/ServerMetricsController.java`
- `huassh-server-app/src/test/java/cn/bugstack/ai/test/api/ServerMetricsControllerTest.java`
- `huassh-server-app/src/test/java/cn/bugstack/ai/test/domain/ssh/ServerMetricsServiceTest.java`
- `huassh-server-app/src/test/java/cn/bugstack/ai/test/infrastructure/ServerMetricsPortTest.java`

## References

- [Apache ECharts modular imports](https://echarts.apache.org/handbook/en/basics/import/)
- [ECharts chart lifecycle](https://echarts.apache.org/handbook/en/concepts/chart-size/)
- [Linux proc filesystem](https://docs.kernel.org/filesystems/proc.html)
- [Linux disk IO counters](https://docs.kernel.org/admin-guide/iostats.html)
- [Linux process stat](https://man7.org/linux/man-pages/man5/proc_pid_stat.5.html)
- [Linux mountinfo](https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html)
