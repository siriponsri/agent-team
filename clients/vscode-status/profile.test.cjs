const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const load = Module._load;
Module._load = function (name, ...rest) { return name === 'vscode' ? {} : load.call(this, name, ...rest); };
const { selectProfile } = require('./extension.cjs');
Module._load = load;
test('accepts generated and legacy MCP profiles and rejects unrelated commands', () => {
  const entry = { command: process.execPath, args: [path.resolve('agent-team.mjs'), 'mcp', '--stdio'] };
  assert.equal(selectProfile({ agentTeam: entry }), entry);
  const legacy = { command: 'node', args: [path.resolve('qml-client.mjs'), 'mcp'] };
  assert.equal(selectProfile({ agent_team_qml: legacy }), legacy);
  assert.throws(() => selectProfile({ agentTeam: { ...entry, args: [entry.args[0], 'acp'] } }));
  assert.throws(() => selectProfile({ agentTeam: { ...entry, command: 'other.exe' } }));
});
