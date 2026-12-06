// cmd-q: confirm before quitting Herdr desktop app.
import { View, div } from "gpui-kit";
import { agents, checking, closeOverlay, openOverlay, props, spaces, terminals } from "herdr";

export default class AskQuit extends View {
  init() {
    const own = props()?.overlay;
    if (own) closeOverlay(own);
    if (checking()) return;
    const spCount = spaces().length;
    const termCount = terminals().filter(t => t.state === "live").length;
    const busyCount = agents().filter(a => a.status === "working" || a.status === "blocked").length;
    const busyNote = busyCount > 0 ? `（含 ${busyCount} 个正在工作/等待确认的 Agent）` : "";
    openOverlay({
      mod: "confirm",
      kind: "dialog",
      width: 410,
      height: 158,
      props: {
        title: "退出 Herdr 窗口？",
        detail: `当前有 ${spCount} 个 Space、${termCount} 个终端${busyNote}。退出后它们会在 herdr-core 后台继续运行。\nEnter 确认退出，Esc 取消。`,
        command: { name: "app.quit", args: {} },
      },
    });
  }

  render() {
    return div();
  }
}
