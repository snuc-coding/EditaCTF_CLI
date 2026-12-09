import { command, option, flag, positional, restPositionals, parse, subcommands as cmdTsSubcommands } from 'cmd-ts';
import { string, optional as optionalString } from 'cmd-ts/dist/esm/types';
import { tokenize } from './tokenize';

type Command = typeof command extends (args: any) => any ? (args: any) => any : never;
type CommandFactory = (ctx: CliContext) => ReturnType<Command>;

// cmd-ts keeps the subcommand map to itself; keep a copy so completion, help and
// validation can read it. `fallback` is the subcommand used when none is typed.
type Sub = { name: string; handler: (...a: any[]) => any; register?: (o: any) => void; helpTopics?: () => any[] };
function subcommands(config: { name: string; description: string; cmds: Record<string, Sub>; fallback?: string }) {
  return Object.assign(cmdTsSubcommands(config as any), { cmds: config.cmds, fallback: config.fallback });
}

// A handler throws this when the line parsed but cannot be run; the usage is shown under it.
class UsageProblem extends Error {}

// An option's value. The option may be left out (it reads as empty), but not given without a value.
const flagValue = (name: string) => ({
  type: { ...string, displayName: name },
  defaultValue: () => '',
});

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
    description: 'Show a challenge, or work on it with the options',
    args: {
        id: positional({ type: string, description: 'Challenge ID', displayName: 'challenge id' }),
        hint: flag({ long: 'hint', short: 'i', description: 'Show hints' }),
        unlock: flag({ long: 'unlock', description: 'With --hint, spend points on locked hints' }),
        submit: option({ ...flagValue('flag'), long: 'submit', short: 's', description: 'Flag to submit' }),
        connect: flag({ long: 'connect', short: 'c', description: "Talk to its container in this terminal; Shift-Enter sends bytes, Ctrl-C leaves" }),
    },
    handler: async function(args: { id: string; hint: boolean; submit?: string; unlock?: boolean; connect?: boolean }) {
      if (!ctx.doChallenge) return 'Challenge logic not implemented.';
      return await ctx.doChallenge(args.id, { hint: args.hint, submit: args.submit || undefined, unlock: args.unlock, connect: args.connect });
    },
  });
};

const makeChallengesCommand: CommandFactory = function(ctx) {
  return command({
    name: 'challenges',
    description: 'List challenges',
    args: {
      text: positional({ type: optionalString(string), description: 'Filter by category, id or name', displayName: 'text' }),
      filter: option({ ...flagValue('text'), long: 'filter', short: 'f', description: 'Filter text' }),
      all: flag({ long: 'all', description: 'List all challenges' }),
      json: flag({ long: 'json', description: 'Output as JSON' }),
    },
    handler: async function(args: { text?: string; filter?: string; all: boolean; json: boolean }) {
      if (!ctx.doChallenges) return 'No challenges available.';
      return await ctx.doChallenges({
        filter: args.filter || args.text || '',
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
    description: 'Show a file; --refresh fetches it again',
    args: {
      path: positional({ type: string, description: 'File to display', displayName: 'file' }),
      refresh: flag({ long: 'refresh', description: 'Force refresh file content' }),
    },
    handler: async function(args: { path: string; refresh: boolean }) {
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
        const detailed = formatCommandDetail(topic);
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
    description: 'Same as cat',
    args: {
      path: positional({ type: string, description: 'File to open', displayName: 'file' }),
    },
    handler: async function(args: { path: string }) {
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
    description: 'Show, create or join a team',
    cmds: { create: createCmd, join: joinCmd, show: showCmd },
    fallback: 'show',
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
      displayName: restPositionals({ type: string, description: 'Your display name', displayName: 'display name' }),
    },
    handler: async function(args: { displayName: string[] }) {
      if (!ctx.doProfile) return 'profile: not implemented';
      const name = args.displayName.join(' ').trim();
      if (!name) throw new UsageProblem('profile name: missing display name');
      return await ctx.doProfile('name', name);
    },
  });

  return subcommands({
    name: 'profile',
    description: 'Show or change your profile',
    cmds: { show: showCmd, name: nameCmd },
    fallback: 'show',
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
    description: 'Register, log in or out',
    cmds: { register: registerCmd, login: loginCmd, logout: logoutCmd, me: meCmd },
  });
};

const makeThemeCommand: CommandFactory = function(ctx) {
  return command({
    name: 'theme',
    description: 'List colour themes, or switch to one (remembered in this browser)',
    args: {
      name: positional({ type: optionalString(string), description: 'Theme to switch to', displayName: 'theme' }),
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

// What the command definitions say each command takes, read from the cmd-ts objects
// themselves. The stub context is enough: nothing here runs a handler.
type Arg = { name: string; required: boolean; rest: boolean };
type Opt = { long: string; short?: string; value?: string; description: string };
type Shape = { description: string; args: Arg[]; opts: Opt[]; subs: Record<string, Shape>; fallback?: string };

function shapeOf(def: any): Shape {
  const args: Arg[] = [];
  const opts: Opt[] = [];
  for (const topic of (def.helpTopics?.() ?? []) as { category: string; usage: string; description: string }[]) {
    if (topic.category === 'arguments') {
      const m = /^([<[])(\.\.\.)?(.+)[>\]]$/.exec(topic.usage)!;
      args.push({ name: m[3], required: m[1] === '<', rest: !!m[2] });
    } else {
      const m = /^--([\w-]+)(?:, -(\w))?(?: <(.+)>)?$/.exec(topic.usage);
      if (m && m[1] !== 'help') opts.push({ long: m[1], short: m[2], value: m[3], description: topic.description });
    }
  }
  const subs: Record<string, Shape> = {};
  for (const [name, sub] of Object.entries<any>(def.cmds ?? {})) subs[name] = shapeOf(sub);
  return { description: stripAnsi(def.description ?? ''), args, opts, subs, fallback: def.fallback };
}

let shapes: Record<string, Shape> | undefined;
function shape(name: string): Shape | undefined {
  shapes ??= Object.fromEntries(Object.entries(commandMap).map(([n, make]) => [n, shapeOf(make({} as CliContext))]));
  return Object.hasOwn(shapes, name) ? shapes[name] : undefined;
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, '');
}

// The shape of `name`, or of its subcommand when the first word names one
function shapeFor(name: string, sub?: string): Shape | undefined {
  const s = shape(name);
  return s && sub !== undefined && Object.hasOwn(s.subs, sub) ? s.subs[sub] : s;
}

// Options Tab can complete, besides --help which every command takes. Short forms come first.
export function commandFlags(name: string, sub?: string): string[] {
  const s = shapeFor(name, sub);
  if (!s) return [];
  const opts = s.opts.slice().sort((a, b) => a.long.localeCompare(b.long));
  return [...opts.flatMap((o) => (o.short ? [`-${o.short}`] : [])).sort(), ...opts.map((o) => `--${o.long}`), '--help'];
}

// Subcommands of a command, in the order it declares them; empty if it has none.
export function commandSubcommands(name: string): string[] {
  return Object.keys(shape(name)?.subs ?? {});
}

// What the word being completed stands for, given the words typed before it after the command.
// Arguments are told apart by the name their definition gives them.
const COMPLETES: Record<string, 'path' | 'challenge' | 'command' | 'theme'> = {
  path: 'path',
  file: 'path',
  'challenge id': 'challenge',
  command: 'command',
  theme: 'theme',
};

export function completionKind(name: string, before: string[]): 'path' | 'challenge' | 'command' | 'theme' | undefined {
  let s = shape(name);
  if (!s) return undefined;
  if (Object.keys(s.subs).length) {
    if (!before.length || !Object.hasOwn(s.subs, before[0])) return undefined;
    s = s.subs[before[0]];
    before = before.slice(1);
  }
  let index = 0;
  for (let i = 0; i < before.length; i++) {
    const word = before[i];
    if (!word.startsWith('-')) {
      index++;
      continue;
    }
    const opt = s.opts.find((o) => word === `-${o.short}` || word === `--${o.long}`);
    if (opt?.value && ++i >= before.length) return undefined; // the word being completed is that option's value
  }
  const arg = s.args[index] ?? (s.args.at(-1)?.rest ? s.args.at(-1) : undefined);
  return arg && COMPLETES[arg.name];
}

// The usage lines of a command: the command with each of its options, or each of its subcommands
function usageLines(name: string, s: Shape): [string, string][] {
  const form = (path: string, of: Shape) =>
    path + of.args.map((a) => ' ' + (a.rest ? `[${a.name}...]` : a.required ? `<${a.name}>` : `[${a.name}]`)).join('');
  const lines = (path: string, of: Shape): [string, string][] => [
    [form(path, of), of.description],
    ...of.opts.map((o): [string, string] => [
      `${form(path, of)} ${o.short ? `-${o.short}, ` : ''}--${o.long}${o.value ? ` <${o.value}>` : ''}`,
      o.description,
    ]),
  ];
  const subs = Object.entries(s.subs);
  if (!subs.length) return lines(name, s);
  return subs.flatMap(([sub, of]) => lines(sub === s.fallback ? `${name} [${sub}]` : `${name} ${sub}`, of));
}

function formatCommandDetail(commandName: string): string | null {
  const name = commandName.toLowerCase();
  const s = shape(name);
  if (!s) return null;
  const usage = usageLines(name, s);
  const widest = Math.max(...usage.map(([form]) => form.length));
  return [`${name}: ${s.description}`, '', 'Usage:', ...usage.map(([form, description]) => `  ${form.padEnd(widest)}  ${description}`)].join('\n');
}

const lowerFirst = (text: string) => text.replace(/^./, (c) => c.toLowerCase());

// The complaint about a command line that did not parse, from what cmd-ts reported
function describeFailure(path: string, s: Shape, errors: { message: string; nodes: { raw?: string }[] }[]): string {
  const unknown = errors.find((e) => e.message === 'Unknown arguments');
  if (unknown) {
    const raw = unknown.nodes.map((n) => n.raw ?? '');
    const option = raw.find((r) => r.startsWith('-'));
    return option
      ? `${path}: unknown option '${option}'`
      : `${path}: too many arguments. Leave the password out (you will be asked for it) and quote names with spaces, like "two words".`;
  }
  const missing = errors.flatMap((e) => {
    const name = /^No value provided for (.+)$/.exec(e.message)?.[1];
    if (!name) return [];
    const opt = s.opts.find((o) => name === `-${o.short}` || name === `--${o.long}`);
    return [opt ? lowerFirst(opt.description) : name];
  });
  return missing.length ? `${path}: missing ${missing.join(' and ')}` : `${path}: ${errors[0]?.message ?? 'cannot run'}`;
}

// CLI Runner
export async function runCli(raw: string, ctx: CliContext): Promise<string> {
  const { tokens, unterminated } = tokenize(raw);
  if (unterminated) return 'syntax error: missing closing quote';
  const [cmdName = '', ...args] = tokens.map((t) => t.value);
  if (!cmdName) return '';
  // hasOwn: words like 'constructor' are not commands
  if (!Object.hasOwn(commandMap, cmdName)) return `${cmdName}: command not found. Type 'help' to see available commands.`;
  if (args.includes('--help') || args.includes('-h')) return formatCommandDetail(cmdName)!;
  const refuse = (problem: string) => `${problem}\n\n${formatCommandDetail(cmdName)}`;

  const def: any = commandMap[cmdName](ctx);
  const s = shape(cmdName)!;
  let argv = args;
  if (Object.keys(s.subs).length) {
    if (!argv.length && s.fallback) argv = [s.fallback];
    if (!argv.length) return refuse(`${cmdName}: missing subcommand`);
    if (!Object.hasOwn(s.subs, argv[0])) return refuse(`${cmdName}: unknown subcommand '${argv[0]}'`);
  }
  const here = shapeFor(cmdName, argv[0])!;
  const path = here === s ? cmdName : `${cmdName} ${argv[0]}`;

  // cmd-ts reads an option given without a value as left out when it has a default
  for (const [i, word] of argv.entries()) {
    const opt = here.opts.find((o) => o.value && (word === `-${o.short}` || word === `--${o.long}` || word === `--${o.long}=`));
    if (opt && (word.endsWith('=') || !argv[i + 1] || argv[i + 1].startsWith('-'))) return refuse(`${path}: missing ${lowerFirst(opt.description)}`);
  }

  const parsed: any = await parse(def, argv);
  if (parsed._tag !== 'ok') return refuse(describeFailure(path, here, parsed.error.errors));
  try {
    const result = await def.handler(parsed.value);
    return result ?? '';
  } catch (e) {
    if (e instanceof UsageProblem) return refuse(e.message);
    throw e;
  }
}
