// web/server/services/cli-command-prefix.mjs
//
// One rule, three doors. Text the server puts in front of a CLI session — typed into its PTY as keystrokes
// (a follow-up the dispatcher steers), sent by the standby coordinator into a work item's session, or armed
// as a scheduled task's text — must not START with a character the CLI reads as a command: "/" is a slash
// command, "!" a shell command run WITHOUT a permission prompt, "#" a memory write. Whoever holds the rule
// owns its own refusal sentence (the registry answers a reason code, the standby tools answer a sentence a
// model can act on, the config validator a field error); what none of them owns any more is the pattern —
// it lives here, so the doors cannot drift apart.
//
// Pure and dependency-free on purpose: generic infrastructure (the dispatch registry) and the standby
// service both import it, so it may import neither.

/** What a text handed to a CLI session may not start with (see the header). */
export const CLI_COMMAND_PREFIX_RE = /^[/!#]/;

/** Whether `text` starts with a CLI command prefix. Anything that is not a string does not. */
export const StartsWithCliCommandPrefix = (text) => typeof text === "string" && CLI_COMMAND_PREFIX_RE.test(text);
