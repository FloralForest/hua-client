let account = "signed-out";
export function setAccountScope(base: string, id?: string) { account = id ? `${base}|${id}` : "signed-out"; }
// 账号分区只防界面/缓存串用，真正权限仍由后端检查；不读取旧匿名命名空间。
export function accountKey(key: string) { return `${key}:account:${encodeURIComponent(account)}`; }
