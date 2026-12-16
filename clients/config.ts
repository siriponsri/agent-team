import { fileURLToPath } from "node:url";
// Print only launch metadata. The deployment injects secrets separately.
const script = (file: string) =>
  fileURLToPath(new URL("./" + file + ".ts", import.meta.url));
const launch = (file: string) => ({
  command: process.execPath,
  args: [script(file)],
});
const acp = launch("acp");
console.log(
  JSON.stringify(
    {
      cli: { ...launch("cli"), args: [script("cli"), "jobs"] },
      t3LocalCommand: acp,
      openBotCustomCommand: acp,
      vsCodeAgentHost: {
        ...launch("ahp"),
        url: "ws://127.0.0.1:" + Number(process.env.TEAM_AHP_PORT ?? 4313),
        provider: "qml",
        authEnvironment: "TEAM_AHP_TOKEN",
      },
      antigravity: {
        mcpServers: {
          agentTeam: {
            serverUrl:
              "http://127.0.0.1:" +
              Number(process.env.TEAM_MCP_PORT ?? 4312) +
              "/mcp",
            headers: { Authorization: "Bearer <replace-in-private-settings>" },
          },
        },
      },
      requiredEnvironment: [
        "TEAM_TARGET",
        "TEAM_WORKSPACE",
        "TEAM_URL",
        "OWNER_TOKEN",
      ],
    },
    null,
    2,
  ),
);
