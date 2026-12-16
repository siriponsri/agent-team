/** JSON fragments only. The editor never needs deployment secrets or a workspace path. */
export function profiles(launch: string) {
  const command = process.execPath;
  const args = [launch, "mcp", "--stdio"];
  const stdio = { command, args };
  const typed = { type: "stdio", ...stdio };
  const acp = { command, args: [launch, "acp"] };
  return {
    t3: acp,
    openbot: acp,
    vscode: { servers: { agentTeam: typed } },
    copilot: { mcpServers: { agentTeam: typed } },
    cursor: { mcpServers: { agentTeam: stdio } },
    generic: { mcpServers: { agentTeam: stdio } },
    stdio,
    orca: {
      mcp: {
        agentTeam: {
          type: "local",
          command: [command, ...args],
          enabled: true,
        },
      },
    },
    terminal: { command, args: [launch, "cli", "jobs"] },
  };
}
