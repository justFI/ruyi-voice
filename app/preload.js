const { contextBridge, ipcRenderer: ipc } = require("electron");
contextBridge.exposeInMainWorld("sky", {
  on: (name, fn) => {
    if (["ui", "mark", "clear"].includes(name))
      ipc.on(name, (_, ...args) => fn(...args));
  },
  send: (name, ...args) => {
    if (
      [
        "resize",
        "stop",
        "settingsOpen",
        "hide",
        "result",
        "audio",
        "command",
        "warm",
      ].includes(name)
    )
      ipc.send(name, ...args);
  },
  invoke: (name, ...args) => {
    if (
      [
        "voice",
        "save",
        "settings",
        "licenses",
        "history",
        "clearHistory",
        "memories",
        "deleteMemory",
        "clearMemories",
        "clearConversation",
        "checkUpdates",
        "automaticUpdates",
        "pointerMode",
        "account",
        "routerModels",
        "gatewayModels",
        "deepseekModels",
        "customModels",
        "magpieModels",
        "localModels",
        "localGuide",
        "permissions",
        "testScreen",
        "getKey",
      ].includes(name)
    )
      return ipc.invoke(name, ...args);
  },
});
