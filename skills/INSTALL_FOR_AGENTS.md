# Set up Briefy for an agent

Use this guide when the user asks to install or connect Briefy. Check the installed interface with
`briefy --help`; do not assume a command or integration option from old notes.

1. Run `briefy --version`. If unavailable, show the installation command from the current Briefy README
   and obtain any missing authorization before installing.
2. Run `briefy doctor --brief`. Explain any missing requirement and its reported remedy.
3. If starting or connecting to the daemon is authorized, run `briefy say "/status" --json` and inspect
   the actual reply. This is a status query; it need not create a task or edit the user's repository.
4. Load the relevant skill: `briefy-task` for authorized delegation, `briefy-browser` for browser work,
   or `briefy-phone` for device work. Use the plugin's existing MCP integration when present.
5. If manual MCP setup is needed, inspect the host agent's installed help and register `briefy mcp` using
   that host's supported configuration. Verify with its read-only `board` tool.

Do not create a sample coding task merely to prove installation. Use the user's actual authorized request
when they are ready to delegate, and follow `briefy-task` for stable request identity, bounded waiting and
continuation. A successful connection does not prove end-to-end task completion, review, merge or deployment.
