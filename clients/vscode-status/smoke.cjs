const vscode = require("vscode");
exports.run = async () => {
  const result = await vscode.commands.executeCommand("agentTeam.readStatus");
  if (!result?.request) throw Error("No QML response");
  console.log(
    "NATIVE_VSCODE_REPLY",
    vscode.version,
    result.message,
    result.request,
  );
};
