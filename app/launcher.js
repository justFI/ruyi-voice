const fs = require("node:fs");
const workspaceMain = "/Users/yanghui/Developer/anyask/app/main.js";
if (fs.existsSync(workspaceMain)) {
  require(workspaceMain);
} else {
  require("./main.js");
}
