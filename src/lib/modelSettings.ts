import { requestOpenSettings } from "./shellActions";

/**
 * 打开「模型设置」：现在是「设置」对话框的「模型」页（App 持有对话框）。
 * 保留这个函数名，Ctrl K / 额度卡 / 欢迎页这些调用点不用改。
 */
export function openModelSettings(): void {
  requestOpenSettings("models");
}
