import type { CommandSpec } from './command-form.js';
import { choices, operation, pickField, readOperation, textField } from './command-fields.js';

const vendor = pickField('vendor', 'Key provider', 'vendor', 'Choose a provider. Secret values are entered only on the masked card.');
const site = pickField('site', 'Site', 'site');
export const CONNECTION_FLOWS: readonly CommandSpec[] = [
  { name: '/relay', title: 'Phone connection', status: '/relay', operations: [readOperation('Open full setup instructions', '/relay')] },
  { name: '/linear', title: 'Linear connection', status: '/linear', operations: [
    operation('Connect account', 'Enter the key on the masked card. Then choose the team for this repo.', '/linear connect'),
    operation('Choose team', 'Issues labelled briefy in this team become work in this repo.', '/linear team {team}', { fields: [pickField('team', 'Team', 'team')] }),
    operation('Disconnect this repo', 'Stop taking issues here. Keep the account key for other repos.', '/linear off'),
    operation('Forget account key', 'Remove the saved key from this machine. Every repo stops using this Linear account.', '/linear forget'),
  ] },
  { name: '/slack', title: 'Slack connection', status: '/slack', operations: [
    operation('Connect Slack app', 'Follow the app setup link, then enter both tokens on masked cards. The result gives the pairing step.', '/slack connect'),
    operation('Disconnect and forget tokens', 'Remove the saved Slack tokens from this machine.', '/slack off'),
  ] },
  { name: '/browser', title: 'Browser connection', status: '/browser', operations: [
    readOperation('Pair extension', '/browser pair', 'Read the extension pairing step and current connection state.'),
    operation('Open browser', 'Open Briefy’s own Chrome window.', '/browser open'),
    operation('Close browser', 'Close the Chrome window opened by Briefy.', '/browser close'),
    operation('Choose preferred connection', 'Keep this connection for browser work, or ask each time.', '/browser always {door}', { fields: [textField('door', 'Connection', 'extension, browser debug door, own Chrome, or off to ask again.', { choices: choices('extension', 'door', 'own', 'off'), initial: 'off' })] }),
  ] },
  { name: '/login', title: 'Saved site logins', status: '/login', operations: [
    operation('Add site login', 'The next two cards ask for the username and masked password. Values stay sealed and are never sent to a model.', '/login {site}', { fields: [textField('site', 'Site address', 'The site’s full address, such as https://example.com.', { token: true })] }),
    operation('Forget login', 'Delete this saved site login from this machine.', '/login forget {site}', { fields: [site] }),
  ] },
  { name: '/key', title: 'Your API keys', status: '/key', operations: [
    operation('Add or replace key', 'Enter the secret on a masked card. Adding a key does not change your selected models; choose its route in /model.', '/key {vendor}', { fields: [vendor] }),
    operation('Enable provider key', 'Bring this provider’s saved API route back. API usage is billed by the provider.', '/key {vendor} on', { fields: [vendor] }),
    operation('Disable provider key', 'Move roles on this key back to your plan. Keep the saved key.', '/key {vendor} off', { fields: [vendor] }),
    operation('Forget provider key', 'Delete this provider’s saved key from this machine.', '/key {vendor} forget', { fields: [vendor] }),
    operation('Disable all API keys', 'Move every role using an API key back to your plan. Keep the keys saved.', '/key off'),
    operation('Enable all API keys', 'Restore all saved API routes. Each provider bills its API usage.', '/key on'),
  ] },
  { name: '/context', title: 'Code search servers', status: '/context', operations: [
    operation('Add server', 'Workers can use this MCP server to search your code. Enter an HTTP address or a local command with its arguments.', '/context add {name} {address}', { fields: [textField('name', 'Name', 'One name for this server.', { token: true }), textField('address', 'Address or command', 'https://server.example/mcp or a command and its arguments.')] }),
    operation('Remove server', 'Stop offering this server to new workers.', '/context drop {server}', { fields: [pickField('server', 'Server', 'server')] }),
  ] },
  { name: '/model add', title: 'Add model server', operations: [operation('Add server', 'Add an OpenAI-compatible endpoint. The key field takes an environment variable name, never a secret value.', '/model add {name} {url} {keyEnv}', { fields: [textField('name', 'Name', 'One word, without a colon.', { token: true }), textField('url', 'Server URL', 'The full http or https address.', { token: true }), textField('keyEnv', 'Key variable name', 'For example MY_SERVER_KEY. Leave empty if the server needs no key.', { optional: true, token: true })] })] },
  { name: '/chatgpt', title: 'ChatGPT account', status: '/chatgpt', operations: [operation('Sign in', 'Use the existing browser sign-in for your plan.', '/chatgpt sign in')] },
  { name: '/drive login', title: 'Agent sign-in', operations: [operation('Sign in to CLI', 'Use this CLI’s existing sign-in flow. What it signs in with stays sealed.', '/drive login {cli}', { fields: [pickField('cli', 'CLI', 'cli')] })] },
  { name: '/drive resume', title: 'Your own conversation, in an agent', operations: [operation('Open on a copy', 'The agent opens on a copy of your conversation, in its own checkout. Your own conversation stays as it is. Uncommitted edits are not in the copy.', '/drive {cli} resume {chat}', { fields: [pickField('cli', 'CLI', 'cli'), pickField('chat', 'Conversation', 'chat')], ...{ handoff: 'bring' } })] },
  { name: '/drive revoke', title: 'Revoke agent access', operations: [operation('Revoke task access', 'Cut the saved login placeholders available to this task.', '/drive revoke {task}', { fields: [pickField('task', 'Task', 'task')] }), operation('Revoke all agent access', 'Cut saved login placeholders for every worker and agent here.', '/drive revoke all')] },
  ...(['spec', 'race'] as const).map((kind): CommandSpec => ({ name: `/drive ${kind}`, title: kind === 'spec' ? 'Tests before agent work' : 'Compare two agents', operations: [operation(kind === 'spec' ? 'Prepare tests' : 'Start comparison', kind === 'spec' ? 'Another model writes tests for you to approve before the agent starts.' : 'Run the same prompt on two CLIs. Both use their selected sign-in and may spend usage. Checks and review choose the winner.', `/drive ${kind} {cli}${kind === 'race' ? ' {other}' : ''} {brief}`, { fields: [pickField('cli', 'CLI', 'cli'), ...(kind === 'race' ? [pickField('other', 'Second CLI', 'cli')] : []), textField('brief', 'Brief', 'Describe the work.')] })] })),
];
