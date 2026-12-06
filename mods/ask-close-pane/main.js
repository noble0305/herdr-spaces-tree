// cmd-shift-w: confirm before closing the focused pane.
import { View, div } from "gpui-kit";
import { checking, closeOverlay, focused, openOverlay, panes, props, spaces } from "herdr";

export default class AskClosePane extends View {
  init() {
    const own = props()?.overlay;
    if (own) closeOverlay(own);
    if (checking()) return;
    const f = focused();
    if (!f?.pane) return;
    const p = panes().find(x => x.pane === f.pane);
    const s = spaces().find(x => x.id === f.space);
    const siblingCount = panes().filter(x => x.tab === f.tab).length;
    const name = p?.name || p?.program?.name || "Pane";
    const statusText = p?.status === "working" ? " · 正在运行中" : p?.status === "blocked" ? " · 等待确认中" : "";

    if (s?.tabs?.length === 1 && siblingCount <= 1) {
      openOverlay({
        mod: "confirm",
        kind: "dialog",
        width: 400,
        height: 162,
        props: {
          title: `关闭 Space「${s.name}」？`,
          detail: `当前 Pane（${name}${statusText}）是 Space 的最后一个终端。Enter 确认关闭，Esc 取消。`,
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
        title: `关闭 Pane「${name}」？`,
        detail: `${p?.cwd ? `目录: ${p.cwd}` : ""}${statusText}\nEnter 确认关闭，Esc 取消。`.trim(),
        command: { name: "pane.close", args: { pane: f.pane } },
      },
    });
  }

  render() {
    return div();
  }
}
