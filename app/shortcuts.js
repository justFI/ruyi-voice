// Each phrase maps to one action. Keep unrecognized clauses intact for the model.
const keys = {
  "new tab": "primary+t",
  "open a new tab": "primary+t",
  "open new tab": "primary+t",
  "next tab": "ctrl+tab",
  "previous tab": "ctrl+shift+tab",
  "last tab": "primary+9",
  "reopen closed tab": "primary+shift+t",
  "reopen the last tab": "primary+shift+t",
  "address bar": "primary+l",
  "select the address bar": "primary+l",
  "focus the address bar": "primary+l",
  "find on page": "primary+f",
  "find on this page": "primary+f",
  "zoom in": "primary+=",
  "zoom out": "primary+-",
  "reset zoom": "primary+0",
  "actual size": "primary+0",
  "page down": "pagedown",
  "page up": "pageup",
  "select all": "primary+a",
  "copy selection": "primary+c",
  "copy the selection": "primary+c",
  "copy selected text": "primary+c",
  "bold the selection": "primary+b",
  "bold selected text": "primary+b",
  "italicize the selection": "primary+i",
  "italicize selected text": "primary+i",
  "underline the selection": "primary+u",
  "underline selected text": "primary+u",
  新建标签页: "primary+t",
  新标签页: "primary+t",
  打开新标签页: "primary+t",
  关闭标签页: "primary+w",
  关掉标签页: "primary+w",
  下一个标签页: "ctrl+tab",
  切到下一个标签页: "ctrl+tab",
  上一个标签页: "ctrl+shift+tab",
  切到上一个标签页: "ctrl+shift+tab",
  恢复标签页: "primary+shift+t",
  重新打开标签页: "primary+shift+t",
  选中地址栏: "primary+l",
  地址栏: "primary+l",
  页面查找: "primary+f",
  查找: "primary+f",
  刷新: "primary+r",
  刷新页面: "primary+r",
  复制: "primary+c",
  粘贴: "primary+v",
  剪切: "primary+x",
  撤销: "primary+z",
  全选: "primary+a",
  保存: "primary+s",
  回车: "enter",
  按回车: "enter",
  放大: "primary+=",
  缩小: "primary+-",
  重置缩放: "primary+0",
  上一页: "pageup",
  下一页: "pagedown",
};
const navigation = {
  "go back": ["primary+[", "alt+left"],
  "go forward": ["primary+]", "alt+right"],
  "switch apps": ["primary+tab", "alt+tab"],
  "scroll to the top": ["primary+up", "ctrl+home"],
  "scroll to the bottom": ["primary+down", "ctrl+end"],
  "start of line": ["primary+left", "home"],
  "end of line": ["primary+right", "end"],
  "select to the start of the line": ["primary+shift+left", "shift+home"],
  "select to the end of the line": ["primary+shift+right", "shift+end"],
  "select previous word": ["alt+shift+left", "ctrl+shift+left"],
  "select next word": ["alt+shift+right", "ctrl+shift+right"],
  返回: ["primary+[", "alt+left"],
  后退: ["primary+[", "alt+left"],
  前进: ["primary+]", "alt+right"],
  切换应用: ["primary+tab", "alt+tab"],
  切换窗口: ["primary+tab", "alt+tab"],
  回到顶部: ["primary+up", "ctrl+home"],
  滚到顶部: ["primary+up", "ctrl+home"],
  滚到底部: ["primary+down", "ctrl+end"],
  到底部: ["primary+down", "ctrl+end"],
};
const press = (text) => ({ action: "press", text });
function shortcut(text, platform) {
  if (Object.hasOwn(navigation, text))
    return press(navigation[text][platform === "darwin" ? 0 : 1]);
  if (Object.hasOwn(keys, text)) return press(keys[text]);
  const tab = /^(?:go to |switch to )?tab ([1-9])$/.exec(text);
  if (tab) return press("primary+" + tab[1]);
  const arrow = /^press (?:the )?(left|right|up|down) arrow(?: key)?$/.exec(
    text,
  );
  if (arrow) return press(arrow[1]);
  const scroll =
    /^scroll (up|down)(?: (a little(?: more)?|a bit(?: more)?|more|again|\d+))?$/.exec(
      text,
    );
  if (scroll) {
    const [, direction, amount] = scroll;
    const dy = amount?.startsWith("a ")
      ? 200
      : !amount || amount === "more" || amount === "again"
        ? 600
        : Number(amount);
    return { action: "scroll", dy: direction === "up" ? -dy : dy };
  }
  if (/^(?:right|double)[ -]click$/.test(text))
    return {
      action: text.startsWith("right") ? "right_click" : "double_click",
    };
  if (/^(?:点一下|点击)$/.test(text)) return { action: "click" };
  if (text === "双击") return { action: "double_click" };
  if (/^(?:右键|右键点击)$/.test(text)) return { action: "right_click" };
  if (/^(?:向下滑一点|往下滑一点|往下滚一点)$/.test(text))
    return { action: "scroll", dy: 220 };
  if (/^(?:向上滑一点|往上滑一点|往上滚一点)$/.test(text))
    return { action: "scroll", dy: -220 };
  if (
    /^(?:take a |copy a )?screenshot$/.test(text) ||
    /^(?:截屏|截图)$/.test(text)
  )
    return { action: "copy_region", x: 0, y: 0, w: 1000, h: 1000 };
}
module.exports = { shortcut };
