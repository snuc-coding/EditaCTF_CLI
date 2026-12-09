import { command, option, flag, positional, subcommands as cmdTsSubcommands } from 'cmd-ts';
import { string, optional as optionalString } from 'cmd-ts/dist/esm/types';
import { tokenize } from './tokenize';

type Command = typeof command extends (args: any) => any ? (args: any) => any : never;
type CommandFactory = (ctx: CliContext) => ReturnType<Command>;

// cmd-ts keeps the subcommand map to itself; keep a copy so completion and validation can read it.
type Sub = { name: string; handler: (...a: any[]) => any; register?: (o: any) => void; helpTopics?: () => any[] };
function subcommands(config: { name: string; description: string; cmds: Record<string, Sub> }) {
  return Object.assign(cmdTsSubcommands(config as any), { cmds: config.cmds });
}

export type CliContext = {
  doDate?: () => string;
  doTheme?: (name?: string) => string;
  doFetch?: () => string;
  doExit?: () => Promise<string>;
  doLs: (target?: string) => string;
  doChallenge?: (id?: string, opts?: { hint?: boolean; submit?: string; unlock?: boolean; connect?: boolean }) => Promise<string>;
  doChallenges?: (opts: { filter?: string; all?: boolean; json?: boolean }) => Promise<string>;
  doNews?: () => string;
  doClear?: () => string;
  doCd?: (target?: string) => string;
  doCat?: (target?: string, opts?: { refresh?: boolean }) => Promise<string>;
  doExport?: () => string;
  doPwd?: () => string;
  doWhoami?: () => string;
  doOpen?: (target?: string) => Promise<string>;
  doRules?: () => Promise<string>;
  doLeaderboard?: (format?: string) => Promise<string>;
  doTeams?: (format?: string) => Promise<string>;
  doReload?: () => Promise<string>;
  doTeam?: (action?: string, name?: string) => Promise<string>;
  doProfile?: (action?: string, ...rest: string[]) => Promise<string>;
  doAuth?: (action: string, a?: string, b?: string) => Promise<string>;
};

// Command Factories
const makeLsCommand: CommandFactory = function(ctx) {
  return command({
    name: 'ls',
    description: 'List directory contents',
    args: {
      path: positional({ type: optionalString(string), description: 'Path to list', displayName: 'path'}),
    },
    handler: function(args: { path?: string }) {
      return ctx.doLs(args.path);
    },
  });
};

const makeCdCommand: CommandFactory = function(ctx) {
  return command({
    name: 'cd',
    description: 'Change directory',
    args: {
      path: positional({ type: optionalString(string), description: 'Path to change to', displayName: 'path' }),
    },
    handler: function(args: { path?: string }) {
      if (!ctx.doCd) return 'cd: not implemented';
      return ctx.doCd(args.path);
    },
  });
};

const makeChallengeCommand: CommandFactory = function(ctx) {
  return command({
    name: 'challenge',
    description: 'Interact with challenges (get, submit, hint)',
    args: {
        hint: flag({ long: 'hint', short: 'i', description: 'Request a hint for the challenge' }),
        submit: option({ type: string, long: 'submit', short: 's', description: 'Submit a flag for the challenge' }),
        unlock: flag({ long: 'unlock', description: 'With --hint, spend points on locked hints' }),
        connect: flag({ long: 'connect', short: 'c', description: 'Open a session with the challenge container' }),
        id: positional({ type: string, description: 'Challenge ID', displayName: 'id' }),
    },
    handler: async function(args: { id: string; hint: boolean; submit?: string; unlock?: boolean; connect?: boolean }) {
      if (!ctx.doChallenge) return 'Challenge logic not implemented.';
      return await ctx.doChallenge(args.id, { hint: args.hint, submit: args.submit, unlock: args.unlock, connect: args.connect });
    },
  });
};

const makeChallengesCommand: CommandFactory = function(ctx) {
  return command({
    name: 'challenges',
    description: 'List challenges in table format. Filter by category/name/id.',
    args: {
      filter: option({ type: string, long: 'filter', short: 'f', description: 'Filter by category/id/name', defaultValue: () => '' }),
      all: flag({ long: 'all', description: 'List all challenges' }),
      json: flag({ long: 'json', description: 'Output as minified JSON' }),
    },
    handler: async function(args) {
      if (!ctx.doChallenges) return 'No challenges available.';
      return await ctx.doChallenges({
        filter: args.filter,
        all: args.all,
        json: args.json,
      });
    },
  });
};

const makeClearCommand: CommandFactory = function(ctx) {
  return command({
    name: 'clear',
    description: 'Clear the terminal history',
    args: {},
    handler: function() {
      if (ctx.doClear) return ctx.doClear();
      return '';
    },
  });
};

const makeCatCommand: CommandFactory = function(ctx) {
  return command({
    name: 'cat',
    description: 'Display file contents',
    args: {
      path: positional({ type: optionalString(string), description: 'File to display', displayName: 'path' }),
      refresh: flag({ long: 'refresh', description: 'Force refresh file content' }),
    },
    handler: async function(args: { path?: string; refresh: boolean }) {
      if (!ctx.doCat) return 'cat: not implemented';
      return await ctx.doCat(args.path, { refresh: args.refresh });
    },
  });
};

const makeHelpCommand: CommandFactory = function(ctx) {
  return command({
    name: 'help',
    description: 'Show general help or command-specific details',
    args: {
      command: positional({ type: optionalString(string), description: 'Command to show help for', displayName: 'command' }),
    },
    handler: function(args: { command?: string }) {
      const topic = args.command?.trim();
      if (topic && topic.length > 0) {
        const detailed = formatCommandDetail(topic, ctx);
        return detailed ?? `No detailed help available for '${topic}'. Try 'help' for all commands.`;
      }
      return formatCommandList(ctx);
    },
  });
};

const makeExportCommand: CommandFactory = function(ctx) {
  return command({
    name: 'export',
    description: 'Export data (e.g. state)',
    args: {
      target: positional({ type: optionalString(string), description: 'Target to export', displayName: 'target' }),
    },
    handler: function(args: { target?: string }) {
      if (!ctx.doExport) return 'export: not implemented';
      if (args.target === 'state' || !args.target) return ctx.doExport();
      return "export: unknown target. Use 'export state'.";
    },
  });
};

const makeDateCommand: CommandFactory = function(ctx) {
  return command({
    name: 'date',
    description: 'Show current date and time',
    args: {},
    handler: function() {
      if (!ctx.doDate) return 'date: not implemented';
      return ctx.doDate();
    },
  });
};

const makePwdCommand: CommandFactory = function(ctx) {
  return command({
    name: 'pwd',
    description: 'Print working directory',
    args: {},
    handler: function() {
      if (!ctx.doPwd) return 'pwd: not implemented';
      return ctx.doPwd();
    },
  });
};

const makeWhoamiCommand: CommandFactory = function(ctx) {
  return command({
    name: 'whoami',
    description: 'Display current user identity',
    args: {},
    handler: function() {
      if (!ctx.doWhoami) return 'whoami: not implemented';
      return ctx.doWhoami();
    },
  });
};

const makeOpenCommand: CommandFactory = function(ctx) {
  return command({
    name: 'open',
    description: 'Open and display file contents',
    args: {
      path: positional({ type: optionalString(string), description: 'File to open', displayName: 'path' }),
    },
    handler: async function(args: { path?: string }) {
      if (!ctx.doOpen) return 'open: not implemented';
      return await ctx.doOpen(args.path);
    },
  });
};

const makeRulesCommand: CommandFactory = function(ctx) {
  return command({
    name: 'rules',
    description: 'Display CTF rules',
    args: {},
    handler: async function() {
      if (!ctx.doRules) return 'rules: not implemented';
      return await ctx.doRules();
    },
  });
};

const makeLeaderboardCommand: CommandFactory = function(ctx) {
  return command({
    name: 'leaderboard',
    description: 'Show leaderboard rankings',
    args: {
      json: flag({ long: 'json', description: 'Output as minified JSON' }),
    },
    handler: async function(args: { json: boolean }) {
      if (!ctx.doLeaderboard) return 'leaderboard: not implemented';
      return await ctx.doLeaderboard(args.json ? '--json' : undefined);
    },
  });
};

const makeTeamsCommand: CommandFactory = function(ctx) {
  return command({
    name: 'teams',
    description: 'List all teams',
    args: {
      json: flag({ long: 'json', description: 'Output as minified JSON' }),
    },
    handler: async function(args: { json: boolean }) {
      if (!ctx.doTeams) return 'teams: not implemented';
      return await ctx.doTeams(args.json ? '--json' : undefined);
    },
  });
};

const makeReloadCommand: CommandFactory = function(ctx) {
  return command({
    name: 'reload',
    description: 'Reload CTF data',
    args: {},
    handler: async function() {
      if (!ctx.doReload) return 'reload: not implemented';
      return await ctx.doReload();
    },
  });
};

const makeTeamCommand: CommandFactory = function(ctx) {
  const createCmd = command({
    name: 'create',
    description: 'Create and join a new team',
    args: {
      name: positional({ type: string, description: 'Team name', displayName: 'name' }),
    },
    handler: async function(args: { name: string }) {
      if (!ctx.doTeam) return 'team: not implemented';
      return await ctx.doTeam('create', args.name);
    },
  });

  const joinCmd = command({
    name: 'join',
    description: 'Join an existing team',
    args: {
      name: positional({ type: string, description: 'Team name', displayName: 'name' }),
    },
    handler: async function(args: { name: string }) {
      if (!ctx.doTeam) return 'team: not implemented';
      return await ctx.doTeam('join', args.name);
    },
  });

  const showCmd = command({
    name: 'show',
    description: 'Show current team info',
    args: {},
    handler: async function() {
      if (!ctx.doTeam) return 'team: not implemented';
      return await ctx.doTeam('show');
    },
  });

  return subcommands({
    name: 'team',
    description: 'Team management (create, join, show)',
    cmds: { create: createCmd, join: joinCmd, show: showCmd },
  });
};

const makeProfileCommand: CommandFactory = function(ctx) {
  const showCmd = command({
    name: 'show',
    description: 'Show profile information',
    args: {},
    handler: async function() {
      if (!ctx.doProfile) return 'profile: not implemented';
      return await ctx.doProfile('show');
    },
  });

  const nameCmd = command({
    name: 'name',
    description: 'Set display name',
    args: {
      displayName: positional({ type: string, description: 'Your display name', displayName: 'display_name' }),
    },
    handler: async function(args: { displayName: string }) {
      if (!ctx.doProfile) return 'profile: not implemented';
      return await ctx.doProfile('name', args.displayName);
    },
  });

  return subcommands({
    name: 'profile',
    description: 'Manage user profile (show, name)',
    cmds: { show: showCmd, name: nameCmd },
  });
};

const makeAuthCommand: CommandFactory = function(ctx) {
  const registerCmd = command({
    name: 'register',
    description: 'Register a new account',
    args: {
      name: positional({ type: string, description: 'Username (no spaces)', displayName: 'name' }),
      email: positional({ type: string, description: 'Email address', displayName: 'email' }),
    },
    handler: async function(args: { name: string; email: string }) {
      if (!ctx.doAuth) return 'auth: not implemented';
      return await ctx.doAuth('register', args.name, args.email);
    },
  });

  const loginCmd = command({
    name: 'login',
    description: 'Login to your account',
    args: {
      email: positional({ type: string, description: 'Username or email', displayName: 'name-or-email' }),
    },
    handler: async function(args: { email: string }) {
      if (!ctx.doAuth) return 'auth: not implemented';
      return await ctx.doAuth('login', args.email);
    },
  });

  const logoutCmd = command({
    name: 'logout',
    description: 'Logout from your account',
    args: {},
    handler: async function() {
      if (!ctx.doAuth) return 'auth: not implemented';
      return await ctx.doAuth('logout');
    },
  });

  const meCmd = command({
    name: 'me',
    description: 'Show current user info',
    args: {},
    handler: async function() {
      if (!ctx.doAuth) return 'auth: not implemented';
      return await ctx.doAuth('me');
    },
  });

  return subcommands({
    name: 'auth',
    description: 'Authentication (register, login, logout, me)',
    cmds: { register: registerCmd, login: loginCmd, logout: logoutCmd, me: meCmd },
  });
};

const makeThemeCommand: CommandFactory = function(ctx) {
  return command({
    name: 'theme',
    description: 'List or change colour themes',
    args: {
      name: positional({ type: optionalString(string), description: 'Theme to switch to', displayName: 'name' }),
    },
    handler: function(args: { name?: string }) {
      if (!ctx.doTheme) return 'theme: not implemented';
      return ctx.doTheme(args.name);
    },
  });
};

const makeFetchCommand: CommandFactory = function(ctx) {
  return command({
    name: 'fetch',
    description: 'Show the welcome banner again',
    args: {},
    handler: function() {
      if (!ctx.doFetch) return 'fetch: not implemented';
      return ctx.doFetch();
    },
  });
};

const makeExitCommand: CommandFactory = function(ctx) {
  return command({
    name: 'exit',
    description: 'Close the terminal',
    args: {},
    handler: async function() {
      if (!ctx.doExit) return 'exit: not implemented';
      return await ctx.doExit();
    },
  });
};

const makeNewsCommand: CommandFactory = function(ctx) {
  return command({
    name: 'news',
    description: 'Show announcements from the organisers',
    args: {},
    handler: function() {
      if (!ctx.doNews) return 'news: not implemented';
      return ctx.doNews();
    },
  });
};

// Command Map
const commandMap: Record<string, CommandFactory> = {
  date: makeDateCommand,
  help: makeHelpCommand,
  ls: makeLsCommand,
  cd: makeCdCommand,
  cat: makeCatCommand,
  export: makeExportCommand,
  challenge: makeChallengeCommand,
  challenges: makeChallengesCommand,
  clear: makeClearCommand,
  pwd: makePwdCommand,
  whoami: makeWhoamiCommand,
  open: makeOpenCommand,
  rules: makeRulesCommand,
  leaderboard: makeLeaderboardCommand,
  teams: makeTeamsCommand,
  reload: makeReloadCommand,
  team: makeTeamCommand,
  profile: makeProfileCommand,
  auth: makeAuthCommand,
  theme: makeThemeCommand,
  fetch: makeFetchCommand,
  exit: makeExitCommand,
  news: makeNewsCommand,
};

// Export list of available commands
export const COMMANDS = Object.keys(commandMap);

function formatCommandList(ctx: CliContext): string {
  const entries = Object.entries(commandMap).map(([name, factory]) => {
    const cmd = factory(ctx) as any;
    const description = typeof cmd?.description === 'string' ? stripAnsi(cmd.description) : '';
    return { name: cmd?.name ?? name, description };
  });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const widest = entries.reduce((len, entry) => Math.max(len, entry.name.length), 0);
  const lines: string[] = ['Available commands:', ''];
  for (const entry of entries) {
    const desc = entry.description || 'No description available.';
    lines.push(`  ${entry.name.padEnd(widest)}  ${desc}`);
  }
  lines.push('', "Use 'help <command>' for detailed info.", 'Quote arguments that contain spaces: team create "Null Pointers"', 'Passwords are asked for after you press Enter.');
  return lines.join('\n');
}

// What the command definitions say each command takes, read from the cmd-ts objects themselves.
// The stub context is enough: nothing here runs a handler.
const stubContext = {} as CliContext;
type Shape = { flags: string[]; positionals: number; required: number; subs: Record<string, Shape> };

function shapeOf(def: any): Shape {
  const names = { forceFlagLongNames: new Set<string>(), forceFlagShortNames: new Set<string>(), forceOptionLongNames: new Set<string>(), forceOptionShortNames: new Set<string>() };
  def.register?.(names);
  const topics: { category: string; defaults: string[] }[] = def.helpTopics?.() ?? [];
  const positionals = topics.filter((t) => t.category === 'arguments');
  const subs: Record<string, Shape> = {};
  for (const [name, sub] of Object.entries<any>(def.cmds ?? {})) subs[name] = shapeOf(sub);
  // A subcommand group registers all its members' flags; only the members' own flags belong to them
  const own = Object.keys(subs).length ? [] : [...names.forceFlagLongNames, ...names.forceOptionLongNames, ...names.forceFlagShortNames, ...names.forceOptionShortNames];
  return {
    flags: own.map((n) => (n.length === 1 ? `-${n}` : `--${n}`)),
    positionals: positionals.length,
    required: positionals.filter((t) => !t.defaults.includes('optional')).length,
    subs,
  };
}

let shapes: Record<string, Shape> | undefined;
function shape(name: string): Shape | undefined {
  shapes ??= Object.fromEntries(Object.entries(commandMap).map(([n, make]) => [n, shapeOf(make(stubContext))]));
  return Object.hasOwn(shapes, name) ? shapes[name] : undefined;
}

// Options Tab can complete, besides --help which every command takes. Long forms sort first.
export function commandFlags(name: string): string[] {
  const s = shape(name);
  if (!s) return [];
  const long = s.flags.filter((f) => f.startsWith('--')).sort();
  const short = s.flags.filter((f) => !f.startsWith('--')).sort();
  return [...short, ...long, '--help'];
}

// Subcommands of a command, in the order it declares them; empty if it has none.
export function commandSubcommands(name: string): string[] {
  return Object.keys(shape(name)?.subs ?? {});
}

// What each command accepts. cmd-ts cannot describe subcommands, so this is written out.
const USAGE: Record<string, [string, string][]> = {
  date: [['date', 'Show current date and time']],
  help: [['help [command]', 'List commands, or describe one']],
  ls: [['ls [path]', 'List a directory']],
  cd: [['cd [path]', 'Change directory; without a path, go to /']],
  cat: [['cat <file> [--refresh]', 'Show a file; --refresh fetches it again']],
  open: [['open <file>', 'Same as cat']],
  export: [['export [state]', 'Show your user, team and score']],
  challenge: [
    ['challenge <id>', 'Show a challenge'],
    ['challenge <id> -i [--unlock]', 'Show hints (--hint); --unlock spends points on locked ones'],
    ['challenge <id> -s <flag>', 'Submit a flag (--submit)'],
    ['challenge <id> -c', 'Talk to its container in this terminal (--connect); Shift-Enter sends bytes, Ctrl-C leaves'],
  ],
  challenges: [
    ['challenges [--all]', 'List challenges'],
    ['challenges -f <text>', 'Filter by category, id or name (--filter)'],
    ['challenges --json', 'Output as JSON'],
  ],
  clear: [['clear', 'Clear the terminal']],
  fetch: [['fetch', 'Show the welcome banner again']],
  news: [['news', 'Open the announcements panel; Esc closes it']],
  exit: [['exit', 'Close the terminal, after asking']],
  theme: [
    ['theme [list]', 'List colour themes'],
    ['theme <name>', 'Switch theme; remembered in this browser'],
  ],
  pwd: [['pwd', 'Print working directory']],
  whoami: [['whoami', 'Display current user']],
  rules: [['rules', 'Display CTF rules']],
  leaderboard: [['leaderboard [--json]', 'Show rankings']],
  teams: [['teams [--json]', 'List all teams']],
  reload: [['reload', 'Reload CTF data']],
  team: [
    ['team [show]', 'Show your team'],
    ['team create <name>', 'Create and join a team'],
    ['team join <name>', 'Join a team'],
  ],
  profile: [
    ['profile [show]', 'Show your profile'],
    ['profile name <display_name>', 'Change your display name'],
  ],
  auth: [
    ['auth register <name> <email>', 'Create an account'],
    ['auth login <name-or-email>', 'Log in'],
    ['auth logout', 'Log out'],
    ['auth me', 'Show the logged-in user'],
  ],
};

function formatCommandDetail(commandName: string, ctx: CliContext): string | null {
  const name = commandName.toLowerCase();
  if (!Object.hasOwn(commandMap, name)) return null;
  const usage = USAGE[name];
  const widest = Math.max(...usage.map(([form]) => form.length));
  return [
    `${name}: ${stripAnsi((commandMap[name](ctx) as any).description)}`,
    '',
    'Usage:',
    ...usage.map(([form, description]) => `  ${form.padEnd(widest)}  ${description}`),
  ].join('\n');
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, '');
}

// The complaint about a command line that cannot be run, or null if nothing is missing.
function usageError(cmd: string, args: string[]): string | null {
  const [first, second, third] = args;
  if (cmd === 'cat' || cmd === 'open') {
    return args.some((a) => !a.startsWith('-')) ? null : `${cmd}: missing file`;
  }
  if (cmd === 'challenge') {
    const options = ['-i', '-h', '--hint', '--unlock', '-s', '--submit', '-c', '--connect'];
    const submit = args.findIndex((a) => a === '-s' || a === '--submit');
    const value = args[submit + 1];
    if ((submit !== -1 && (!value || options.includes(value))) || args.includes('--submit=')) return 'challenge: missing flag to submit';
    return args.some((a, i) => !a.startsWith('-') && !(submit !== -1 && i === submit + 1)) ? null : 'challenge: missing challenge id';
  }
  if (cmd === 'challenges') {
    const filter = args.findIndex((a) => a === '-f' || a === '--filter');
    const missing = (filter !== -1 && (!args[filter + 1] || args[filter + 1].startsWith('-'))) || args.includes('--filter=');
    return missing ? 'challenges: missing filter text' : null;
  }
  const subs = commandSubcommands(cmd);
  if (subs.length) {
    // team and profile fall back to 'show'; auth has no default
    const fallback = cmd !== 'auth';
    if (!first) return fallback ? null : `${cmd}: missing subcommand`;
    if (!subs.includes(first)) return `${cmd}: unknown subcommand '${first}'`;
  }
  if (cmd === 'auth') {
    if (first === 'register' && !second) return 'auth register: missing name and email';
    if (first === 'register' && !third) return 'auth register: missing email';
    if (first === 'login' && !second) return 'auth login: missing name or email';
  }
  if (cmd === 'team' && (first === 'create' || first === 'join') && !second) return `team ${first}: missing team name`;
  if (cmd === 'profile' && first === 'name' && !args.slice(1).join(' ').trim()) return 'profile name: missing display name';
  return null;
}

// CLI Runner
export async function runCli(raw: string, ctx: CliContext): Promise<string> {
  const { tokens, unterminated } = tokenize(raw);
  if (unterminated) return 'syntax error: missing closing quote';
  const parts = tokens.map((t) => t.value);
  const cmdName = parts[0] ?? '';
  const args = parts.slice(1);
  if (!cmdName) return '';
  // hasOwn: words like 'constructor' are not commands
  if (!Object.hasOwn(commandMap, cmdName)) return `${cmdName}: command not found. Type 'help' to see available commands.`;
  if (args.includes('--help')) return formatCommandDetail(cmdName, ctx)!;
  const problem = usageError(cmdName, args);
  if (problem) return `${problem}\n\n${formatCommandDetail(cmdName, ctx)}`;
  const cmd = commandMap[cmdName](ctx);

  // Refuse extra words instead of silently dropping them: an unquoted name, or a
  // password typed on the command line.
  const maxArgs: Record<string, number> = { 'auth register': 3, 'auth login': 2, 'team create': 2, 'team join': 2 };
  const limit = maxArgs[`${cmdName} ${args[0]}`];
  if (limit !== undefined && args.length > limit) {
    return `${cmdName} ${args[0]}: too many arguments. Leave the password out (you will be asked for it) and quote names with spaces, like "two words".`;
  }

  let argObj: any = {};
  if (cmdName === 'ls') {
    argObj = { path: args[0] || undefined };
  } else if (cmdName === 'cd') {
    argObj = { path: args[0] || undefined };
  } else if (cmdName === 'cat') {
    argObj = {
      path: args.find((a) => !a.startsWith('-')),
      refresh: args.includes('--refresh'),
    };
  } else if (cmdName === 'theme') {
    argObj = { name: args[0] || undefined };
  } else if (cmdName === 'help') {
    argObj = { command: args[0] || undefined };
  } else if (cmdName === 'export') {
    argObj = { target: args[0] || undefined };
  } else if (cmdName === 'date') {
    argObj = {};
  } else if (cmdName === 'challenge') {
    // -s <flag> or --submit=<flag>; the challenge id is the first other non-option
    let submitValue: string | undefined;
    const submitIndex = args.findIndex((a) => a === '-s' || a === '--submit');
    if (submitIndex !== -1) {
      submitValue = args[submitIndex + 1];
    } else {
      submitValue = args.find((a) => a.startsWith('--submit='))?.slice('--submit='.length);
    }
    argObj = {
      id: args.find((a, i) => !a.startsWith('-') && !(submitIndex !== -1 && i === submitIndex + 1)),
      hint: ['--hint', '-i', '-h'].some((o) => args.some((a, i) => a === o && !(submitIndex !== -1 && i === submitIndex + 1))),
      submit: submitValue,
      unlock: args.includes('--unlock'),
      connect: args.includes('--connect') || args.includes('-c'),
    };
  } else if (cmdName === 'challenges') {
    const filterIndex = args.findIndex((a) => a === '-f' || a === '--filter');
    argObj = {
      filter:
        (filterIndex !== -1
          ? args[filterIndex + 1]
          : (args.find((a) => a.startsWith('--filter='))?.slice('--filter='.length) ?? args.find((a) => !a.startsWith('-')))) || '',
      all: args.includes('--all'),
      json: args.includes('--json'),
    };
  } else if (cmdName === 'pwd') {
    argObj = {};
  } else if (cmdName === 'whoami') {
    argObj = {};
  } else if (cmdName === 'open') {
    argObj = { path: args.find((a) => !a.startsWith('-')) };
  } else if (cmdName === 'rules') {
    argObj = {};
  } else if (cmdName === 'leaderboard') {
    argObj = {
      json: args.includes('--json'),
    };
  } else if (cmdName === 'teams') {
    argObj = {
      json: args.includes('--json'),
    };
  } else if (cmdName === 'reload') {
    argObj = {};
  } else if (cmdName === 'team') {
    // Subcommand: team <subcommand> [args]
    const subCmd = args[0];
    if (subCmd === 'create') {
      argObj = { command: 'create', args: { name: args[1] } };
    } else if (subCmd === 'join') {
      argObj = { command: 'join', args: { name: args[1] } };
    } else {
      argObj = { command: 'show', args: {} };
    }
  } else if (cmdName === 'profile') {
    // Subcommand: profile <subcommand> [args]
    const subCmd = args[0];
    if (subCmd === 'name') {
      // Join remaining args as display name (supports spaces)
      const displayName = args.slice(1).join(' ');
      argObj = { command: 'name', args: { displayName } };
    } else {
      argObj = { command: 'show', args: {} };
    }
  } else if (cmdName === 'auth') {
    // Subcommand: auth <subcommand> [args]
    const subCmd = args[0];
    if (subCmd === 'register') {
      argObj = { command: 'register', args: { name: args[1], email: args[2] } };
    } else if (subCmd === 'login') {
      argObj = { command: 'login', args: { email: args[1] } };
    } else if (subCmd === 'logout') {
      argObj = { command: 'logout', args: {} };
    } else {
      argObj = { command: 'me', args: {} };
    }
  }
  
  const result = await cmd.handler(argObj);
  // For subcommands, result might be { command, value }
  if (result && typeof result === 'object' && 'value' in result) {
    return (result as any).value ?? '';
  }
  return result ?? '';
}
