// cmd-w: confirm before closing the focused tab (or last tab's space).
import { View, div } from "gpui-kit";
import { checking, closeOverlay, focused, openOverlay, panes, props, spaces } from "herdr";

export default class AskCloseTab extends View {
  init() {
    const own = props()?.overlay;
    if (own) closeOverlay(own);
    if (checking()) return;
    const f = focused();
    if (!f?.tab) return;
    const s = spaces().find(x => x.id === f.space);
    const tab = s?.tabs?.find(t => t.id === f.tab);
    const tabPanes = panes().filter(p => p.tab === f.tab);
    const activeAgents = tabPanes
      .filter(p => p.program?.agent)
      .map(p => `${p.program.name}${p.status === "working" ? " (工作中)" : p.status === "blocked" ? " (等待中)" : ""}`);
    const agentHint = activeAgents.length ? ` · 含 ${activeAgents.join(", ")}` : "";

    if (s?.tabs?.length === 1) {
      const termCount = tabPanes.filter(p => p.terminal).length;
      openOverlay({
        mod: "confirm",
        kind: "dialog",
        width: 400,
        height: 162,
        props: {
          title: `关闭 Space「${s.name}」？`,
          detail: `这是当前 Space 的最后一个标签页（${termCount} 个终端${agentHint}）。关闭后可通过 ⌘⇧T 恢复会话。`,
          command: { name: "space.close", args: { id: s.id, confirmed: true } },
        },
      });
      return;
    }

    openOverlay({
      mod: "confirm",
      kind: "dialog",
      width: 400,
      height: 158,
      props: {
        title: `关闭标签页「${tab?.name ?? "Tab"}」？`,
        detail: `${tabPanes.length} 个分屏${agentHint}。Enter 确认关闭（⌘⇧T 可随时恢复），Esc 取消。`,
        command: { name: "tab.close", args: { id: f.tab } },
      },
    });
  }

  render() {
    return div();
  }
}
