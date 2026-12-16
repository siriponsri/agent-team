const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const readline = require("node:readline");
function selectProfile(servers) {
  const profile = servers?.agentTeam || servers?.agent_team_qml;
  if (!profile || !/^(node|node\.exe)$/i.test(path.basename(profile.command || "")) ||
      !Array.isArray(profile.args) || typeof profile.args[0] !== "string" ||
      !path.isAbsolute(profile.args[0]) ||
      !["qml-client.mjs", "agent-team.mjs"].includes(path.basename(profile.args[0])) ||
      profile.args[1] !== "mcp" ||
      (profile.args.length !== 2 && !(profile.args.length === 3 && profile.args[2] === "--stdio")))
    throw Error("Unsupported profile");
  return profile;
}
async function reply() {
  const file = path.join(process.env.APPDATA, "Code", "User", "mcp.json");
  const servers = JSON.parse(
    fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""),
  ).servers;
  const profile = selectProfile(servers);
  const child = cp.spawn(profile.command, profile.args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  try {
    return await new Promise((resolve, reject) => {
      const fail = () => reject(Error("No validated reply"));
      const timer = setTimeout(fail, 20000);
      child.once("exit", () => {
        clearTimeout(timer);
        fail();
      });
      child.once("error", fail);
      child.stdin.on("error", fail);
      const send = (method, params, id) =>
        child.stdin.write(
          JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n",
        );
      readline.createInterface({ input: child.stdout }).on("line", (line) => {
        try {
          const { id, result, error } = JSON.parse(line);
          if (error) return fail();
          if (id === 1 && result?.capabilities?.tools) {
            send("notifications/initialized", {});
            send("tools/call", { name: "list_jobs", arguments: {} }, 2);
          }
          if (id === 2 && !result.isError) {
            const data = JSON.parse(result.content[0].text);
            if (!Array.isArray(data.items) || !data.request_id) return fail();
            clearTimeout(timer);
            resolve({
              message:
                "Agent Team ตอบกลับแล้ว พบงานในหน้านี้ " +
                data.items.length +
                " งาน",
              request: data.request_id,
            });
          }
        } catch {
          fail();
        }
      });
      send(
        "initialize",
        {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "vscode-agent-team-status", version: "1.0.0" },
        },
        1,
      );
    });
  } finally {
    child.stdin.end();
    child.stdout.destroy();
  }
}
exports.activate = (context) =>
  context.subscriptions.push(
    vscode.commands.registerCommand("agentTeam.readStatus", async () => {
      try {
        const data = await reply();
        void vscode.window.showInformationMessage(data.message);
        return data;
      } catch {
        void vscode.window.showErrorMessage("ยังยืนยันการเชื่อมต่อ Agent Team ไม่ได้");
        return null;
      }
    }),
  );
exports.selectProfile = selectProfile;
