import { Command, CommanderError, InvalidArgumentError } from "commander";
import { build } from "./commands/build";
import { doctor } from "./commands/doctor";
import { makeHash } from "./commands/hash";
import { monit } from "./commands/monit";
import { createApplication, DATABASES, FEATURES, PACKAGE_MANAGERS } from "./commands/new";
import { routeList } from "./commands/route-list";
import { serve } from "./commands/serve";
import { start } from "./commands/start";
import { selfUpdate } from "./commands/self-update";
import { CliError } from "./errors";
import { dbSeed, migrate, migrateRefresh, migrateReset, migrateRollback, migrateStatus } from "./commands/migrate";
import { messagingFailedAct, messagingFailedList } from "./commands/messaging";
import {
  makeConfig,
  makeController,
  makeDto,
  makeView,
  makeEvent,
  makeListener,
  makeMail,
  makeQueue,
  makeTask,
  makeAgent,
  makeWorker,
  makeMiddleware,
  makeMigration,
  makeMessaging,
  makeModel,
  makeResource,
  makeSeeder,
  makeFactory,
  syncModel,
  makeService,
  makeClass,
  makeTest,
} from "./generators/make";
import { listTemplates, makeFromTemplate, scaffoldDomain } from "./generators/scaffold";
import { AUTH_STRATEGIES, scaffoldAuth, ROLE_MODES, scaffoldRbac } from "./generators/auth";
import { parseFieldList } from "./templates/fields";
import { info } from "./utils/banner";
import { log } from "./utils/log";
import { cliVersion } from "./utils/stubs";
import { withReview } from "./utils/changes";
import { findProjectRoot } from "./utils/project";
import { makeAgents } from "./generators/agents";
import { INERTIA_FRAMEWORKS, makePage } from "./generators/inertia";
import { ADD_FEATURES, add } from "./generators/add";

export type RunOptions = {
  /** Working directory for the command. Defaults to `process.cwd()`. */
  cwd?: string;
  /** Override where commander writes help and errors (used by tests). */
  writeOut?: (s: string) => void;
  writeErr?: (s: string) => void;
  /**
   * Answer the "apply these changes?" question a command asks before changing
   * existing files (used by tests). Without it, the user is asked when running
   * in a terminal; otherwise the changes are kept.
   */
  confirm?: (message: string) => Promise<boolean>;
  /** Input for commands that read stdin, e.g. `make:hash`. Defaults to `process.stdin`. */
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean };
};

/**
 * Spellings commander cannot express directly: the multi-letter short flags
 * `-rt` (`--root`) and `-nt` (`--notest`), and second long names (`--rest`
 * for `--resource`, `--no-test` for `--notest`).
 */
const ARG_ALIASES: Record<string, string> = {
  "-rt": "--root",
  "--rest": "--resource",
  "-nt": "--notest",
  "--no-test": "--notest",
};

export function normalizeArgv(args: string[]): string[] {
  return args.map((a) => ARG_ALIASES[a] ?? a);
}

function parseInteger(value: string) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError("Expected a non-negative integer.");
  return n;
}

function parseList(value: string) {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function createProgram(run: RunOptions = {}): { program: Command; exitCode: () => number } {
  const cwd = () => run.cwd ?? process.cwd();
  let exitCode = 0;
  const program = new Command();

  program
    .name("megh")
    .description("Scaffold, run and build Megh applications.")
    .version(cliVersion(), "-v, --version", "Print the CLI version")
    .helpOption("-h, --help", "Show help")
    .helpCommand("help [command]", "Show help for a command")
    .showHelpAfterError("(run `megh --help` for usage)")
    .showSuggestionAfterError(true)
    .option("-i, --info", "Print the logo, CLI, Node.js and OS versions, and the project's Megh packages")
    .exitOverride();

  if (run.writeOut || run.writeErr) {
    program.configureOutput({
      ...(run.writeOut ? { writeOut: run.writeOut } : {}),
      ...(run.writeErr ? { writeErr: run.writeErr } : {}),
    });
  }

  const sub = (name: string, description: string) => {
    const cmd = program.command(name).description(description).helpOption("-h, --help", "Show help");
    cmd.exitOverride();
    if (run.writeOut || run.writeErr) cmd.configureOutput(program.configureOutput());
    return cmd;
  };

  /**
   * Run a command that writes files. If it changes files that already exist,
   * show the diff and what it can affect, and ask before keeping it.
   */
  const review = (o: { yes?: boolean; dryRun?: boolean }, command: () => unknown, quiet = true) =>
    withReview(command, {
      projectRoot: findProjectRoot(cwd()) ?? cwd(),
      yes: o.yes,
      dryRun: o.dryRun,
      confirm: run.confirm,
      quiet,
    });

  // ── Project ─────────────────────────────────────────────────────────────
  sub("new", "Create a new Megh application")
    .argument("<name>", "Project directory (created if missing); `.` for the current directory")
    .option("-m, --minimal", "Minimal app: a single functional route, no controllers, services or tests")
    .option("--mvc", "MVC app: server-rendered .megh.html views in views/, with HTML form support")
    .option(
      "--inertia [framework]",
      `Inertia.js app: ${INERTIA_FRAMEWORKS.join(", ")} pages in views/pages, built by Vite (default: vue)`,
    )
    .option("-f, --force", "Scaffold into a non-empty directory, overwriting generated files")
    .option("-y, --yes", "Skip prompts and use defaults (npm, openapi)")
    .option("--pm <manager>", `Package manager: ${PACKAGE_MANAGERS.join(", ")}`)
    .option("--features <list>", `Comma-separated features: ${FEATURES.join(", ")}`, parseList)
    .option(
      "--database <name>",
      `Set up MeghORM (the orm feature) for ${DATABASES.join(", ")}. Defaults to sqlite with orm`,
    )
    .option("--skip-install", "Do not install dependencies (or set MEGH_SKIP_INSTALL=1)")
    .option("--skip-git", "Do not run git init (or set MEGH_SKIP_GIT=1)")
    .action(async (name: string, o) => {
      await createApplication(name, { cwd: cwd(), ...o });
    });

  sub("add", "Add a layer to an existing project: views (.megh.html), vite (frontend/), inertia (pages)")
    .argument("<feature>", ADD_FEATURES.join(", "))
    .argument("[framework]", `For inertia: ${INERTIA_FRAMEWORKS.join(", ")} (default: vue)`)
    .option("-f, --force", "Replace files Megh generated even if you changed them (shows the changes first)")
    .option("-y, --yes", "Don't prompt: apply changes to existing files without asking")
    .option("--dry-run", "Show the changes without keeping them")
    .addHelpText(
      "after",
      "\nExamples:\n  megh add views\n  megh add vite\n  megh add inertia react\n\n" +
        "Each one edits src/app.ts and package.json, and keeps files you already have.",
    )
    .action(async (feature: string, framework: string | undefined, o) => {
      if (framework && feature !== "inertia") {
        throw new CliError(`Only \`megh add inertia\` takes a framework.`);
      }
      await review(o, () => add(feature, framework, { cwd: cwd(), force: o.force }), false);
    });

  sub("serve", "Start the dev server: compile src/ with SWC, run the app, reload on changes")
    .option("--entry <file>", "Entry file, overriding megh.entry / main in package.json")
    .option("--no-type-check", "Do not run `tsc --noEmit --watch` alongside the server")
    .option("--debounce <ms>", "Wait this long for more file changes before reloading", parseInteger, 200)
    .option("--no-vite", "Do not run Vite alongside the server when the project has a vite.config")
    .option("--no-hmr", "Run `vite build --watch` instead of Vite's dev server (no hot module replacement)")
    .action(async (o) => {
      await serve({
        cwd: cwd(),
        entry: o.entry,
        typeCheck: o.typeCheck,
        debounce: o.debounce,
        vite: o.vite,
        hmr: o.hmr,
      });
    });

  sub("build", "Compile with tsc (tsconfig.build.json, else tsconfig.json) and copy assets")
    .option("-p, --project <file>", "Use this tsconfig instead")
    .action(async (o) => {
      await build({ cwd: cwd(), project: o.project });
    });

  sub("start", "Run the compiled app in production (NODE_ENV=production unless set)")
    .option("--entry <file>", "Entry file, overriding megh.entry / main in package.json")
    .action(async (o) => {
      exitCode = await start({ cwd: cwd(), entry: o.entry });
    });

  sub("doctor", "Check Node.js, @meghjs/core, reflect-metadata and decorator settings")
    .action(async () => {
      exitCode = await doctor(cwd());
    });

  sub("upgrade", "Move the project to a new Megh version: bump the packages, run the codemods, list manual steps")
    .argument("[version]", "Version to upgrade to (default: the latest release)")
    .option("--tag <tag>", "npm dist-tag to upgrade to: latest or next")
    .option("--dry-run", "Show the changes and the install commands without keeping or running them")
    .option("-f, --force", "Run even with uncommitted changes (or outside git)")
    .option("--from <version>", "Run the codemods as if the project were on this version (to re-run them)")
    .option("-y, --yes", "Don't ask before starting")
    .addHelpText(
      "after",
      "\nExamples:\n  megh upgrade\n  megh upgrade 0.8.0 --dry-run\n  megh upgrade --tag next\n\n" +
        "Commit your work first: the upgrade refuses uncommitted changes, so you can review it as one diff.",
    )
    .action(async (version: string | undefined, o) => {
      // Loaded on demand: the codemods pull in ts-morph, which is large.
      const { upgrade } = await import("./commands/upgrade");
      exitCode = await upgrade({
        cwd: cwd(),
        version,
        tag: o.tag,
        from: o.from,
        dryRun: o.dryRun,
        force: o.force,
        yes: o.yes,
        confirm: run.confirm,
      });
    });

  sub("self-update", "Update the globally installed megh CLI")
    .option("--tag <tag>", "npm dist-tag: latest (default) or next")
    .action(async (o) => {
      exitCode = await selfUpdate({ tag: o.tag });
    });

  sub("make:agents", "Write AGENTS.md (and a CLAUDE.md that imports it) with this project's commands and Megh's rules for coding agents")
    .option("-f, --force", "Replace an existing AGENTS.md")
    .action((o) => {
      makeAgents({ cwd: cwd(), force: o.force });
    });

  sub("make:hash", "Print a value's hash (e.g. a password for a seeder), or check a value against a hash")
    .argument("[value]", "The value to hash; `-` or none to read it from stdin")
    .option("--scrypt", "Hash with scrypt")
    .option("--bcrypt", "Hash with bcrypt (needs bcrypt or bcryptjs)")
    .option("--argon2", "Hash with argon2id (needs argon2)")
    .option("--rounds <n>", "bcrypt cost (4-31), or argon2 iterations", parseInteger)
    .option("--verify <hash>", "Print `match` or `no match` (exit code 0 or 1) instead of hashing")
    .addHelpText(
      "after",
      [
        "",
        "Without a driver flag, uses the driver in src/config/hashing.config.ts or",
        "app.useHashing({ ... }) when it's written there as a literal, else scrypt. Hashing",
        "goes through the project's @meghjs/core, so the result is what the app would make;",
        "outside a project only scrypt is available.",
        "",
        "A value on the command line ends up in your shell history. Pipe it in instead:",
        "  megh make:hash < password.txt",
        "  megh make:hash --verify '$2b$12$...' < password.txt",
      ].join("\n"),
    )
    .action(async (value: string | undefined, o) => {
      exitCode = await makeHash({ cwd: cwd(), value, stdin: run.stdin, ...o });
    });

  sub("monit", "Open a live dashboard for a running app: metrics, logs, routes, services and health")
    .option("--url <url>", "The app's address (default: MEGH_MONITOR_URL, then http://localhost:$PORT or 4000)")
    .option("-p, --port <port>", "Port for the dashboard", parseInteger, 4545)
    .option("--host <host>", "Interface the dashboard listens on", "127.0.0.1")
    .option("--token <token>", "The app's monitor token (default: MEGH_MONITOR_TOKEN)")
    .option("--path <path>", "The app's monitor path", "/_megh/monitor")
    .option("-o, --open", "Open the dashboard in the browser")
    .addHelpText(
      "after",
      [
        "",
        "The app must call app.useMonitor(). Without a token it only answers requests",
        "from its own machine; set MEGH_MONITOR_TOKEN in both the app and here to watch",
        "a remote app. Runs until Ctrl+C.",
        "",
        "  megh monit --open",
        "  MEGH_MONITOR_TOKEN=... megh monit --url https://api.example.com",
      ].join("\n"),
    )
    .action(async (o) => {
      await monit({ url: o.url, port: o.port, host: o.host, token: o.token, path: o.path, open: o.open });
    });

  sub("route:list", "List the app's routes")
    .alias("routes")
    .option("--json", "Print JSON")
    .option(
      "--static",
      "Scan @Controller/@Get/@Post/... decorators in src/**/*.controller.ts instead of loading the code",
    )
    .addHelpText(
      "after",
      "\nBy default the sources are compiled with SWC to node_modules/.cache/megh and each\n" +
        "*.controller.ts is loaded in a child process to read Megh's route metadata, so\n" +
        "@meghjs/core must be installed. --static needs no dependencies but only understands\n" +
        "string-literal paths.",
    )
    .action((o) => {
      routeList({ cwd: cwd(), json: o.json, static: o.static });
    });

  // ── Database ────────────────────────────────────────────────────────────
  const db = (name: string, description: string) =>
    sub(name, description)
      .option("--compiled", "Run the built .js files from the tsconfig outDir instead of compiling src/")
      .addHelpText(
        "after",
        "\nConnects the way app.useMeghORM() does: from DATABASE_URL (or DB_DIALECT, DB_HOST,\n" +
          "DB_NAME, ...) in the environment or .env, with optional settings in megh.database in\n" +
          "package.json. Migrations live in src/database/migrations; set megh.migrations to\n" +
          "change it. Sources are compiled with SWC first; with --compiled (or when there is no\n" +
          "src/ folder, as in a production image) the output of megh build runs instead.",
      );

  db("migrate", "Run pending migrations")
    .option("--seed", "Run the seeders afterwards (see db:seed)")
    .option("--force", "With --seed: seed even when NODE_ENV is production")
    .action((o) => {
      migrate({ cwd: cwd(), seed: o.seed, force: o.force, compiled: o.compiled });
    });

  db("migrate:rollback", "Undo the last migration (or the last --step n)")
    .option("--step <n>", "Number of migrations to undo", parseInteger, 1)
    .action((o) => {
      migrateRollback({ cwd: cwd(), step: o.step, compiled: o.compiled });
    });

  db("migrate:reset", "Undo every migration").action((o) => {
    migrateReset({ cwd: cwd(), compiled: o.compiled });
  });

  db("migrate:refresh", "Undo every migration, then run them all again")
    .option("--seed", "Run the seeders afterwards (see db:seed)")
    .option("--force", "With --seed: seed even when NODE_ENV is production")
    .action((o) => {
      migrateRefresh({ cwd: cwd(), seed: o.seed, force: o.force, compiled: o.compiled });
    });

  db("db:seed", "Fill the database: run the database seeder, or every seeder in file order")
    .option("-s, --seeder <name>", "Run only this seeder, e.g. users for users.seeder.ts")
    .option("--force", "Seed even when NODE_ENV is production")
    .addHelpText(
      "after",
      "\nSeeders live in src/database/seeders (set megh.seeders to change it). Without\n" +
        "--seeder, database.seeder.ts runs and calls the others in its order; without it,\n" +
        "every seeder runs in file-name order. A run is one transaction: if a seeder\n" +
        "throws, nothing is saved.",
    )
    .action((o) => {
      dbSeed({ cwd: cwd(), seeder: o.seeder, force: o.force, compiled: o.compiled });
    });

  db("migrate:status", "Show which migrations have run")
    .option("--json", "Print JSON")
    .action((o) => {
      migrateStatus({ cwd: cwd(), json: o.json, compiled: o.compiled });
    });

  sub("make:migration", "Create a migration in src/database/migrations/<timestamp>_<name>.ts")
    .alias("m:mig")
    .argument("<name>", "e.g. create_users_table, add_role_to_users_table")
    .option("--create <table>", "Generate a create-table migration for <table>")
    .option("--table <table>", "Generate an alter-table migration for <table>")
    .option("-f, --force", "Overwrite the file if it exists")
    .option("-y, --yes", "Apply changes to existing files without asking")
    .action(async (name: string, o) => {
      await review(o, () => makeMigration(name, { cwd: cwd(), create: o.create, table: o.table, force: o.force }));
    });

  sub("make:messaging", "Create the migration for the messaging tables (outbox, scheduler locks, dedupe)")
    .option("-f, --force", "Write it even if one exists")
    .option("-y, --yes", "Apply changes to existing files without asking")
    .action(async (o) => {
      await review(o, () => makeMessaging({ cwd: cwd(), force: o.force }));
    });

  // ── Messaging ───────────────────────────────────────────────────────────
  sub("messaging:failed", "List messages that failed after their retries (dead letters), or retry / discard them")
    .argument("[action]", "list (default), retry or discard")
    .argument("[id]", "Dead letter ID, for retry and discard")
    .option("--all", "With retry or discard: every dead letter")
    .option("--limit <n>", "With list: show at most n", parseInteger, 100)
    .option("--json", "With list: print JSON")
    .addHelpText(
      "after",
      "\nConnects from MEGH_MESSAGING_TRANSPORT and MEGH_MESSAGING_URL in the environment or .env,\n" +
        "using the project's @meghjs/core. Retrying sends the message again to the one listener\n" +
        "group that failed; the others don't see it twice.",
    )
    .action((action: string | undefined, id: string | undefined, o) => {
      const act = action ?? "list";
      if (act === "list") {
        messagingFailedList({ cwd: cwd(), json: o.json, limit: o.limit });
      } else if (act === "retry" || act === "discard") {
        messagingFailedAct(act, id, { cwd: cwd(), all: o.all });
      } else {
        throw new CliError(`Unknown action "${act}": use list, retry or discard.`);
      }
    });

  sub("make:seeder", "Create a seeder in src/database/seeders/<name>.seeder.ts")
    .alias("m:sd")
    .argument("<name>", "e.g. users, or database for the entry seeder db:seed runs")
    .option("-f, --force", "Overwrite the file if it exists")
    .option("-y, --yes", "Apply changes to existing files without asking")
    .action(async (name: string, o) => {
      await review(o, () => makeSeeder(name, { cwd: cwd(), force: o.force }));
    });

  sub("make:factory", "Create a model factory in src/database/factories/<name>.factory.ts")
    .alias("m:f")
    .argument("<model>", "Model name, e.g. user for src/models/user.model.ts")
    .option("-f, --force", "Overwrite the file if it exists")
    .addHelpText(
      "after",
      "\nWrites UserFactory = defineFactory(User, ({ faker }) => ({ ... })) with a Faker value\n" +
        "for each column, picked from its name and type. A foreign key such as role_id uses\n" +
        "RoleFactory when src/database/factories/role.factory.ts exists. Needs @faker-js/faker.",
    )
    .option("-y, --yes", "Apply changes to existing files without asking")
    .action(async (name: string, o) => {
      await review(o, () => makeFactory(name, { cwd: cwd(), force: o.force }));
    });

  // ── Generators ──────────────────────────────────────────────────────────
  /** A generator. Unless `tests` is false it also writes a unit test, skipped with --notest. */
  const make = (name: string, aliases: string[], description: string, tests = true) => {
    const cmd = sub(name, description)
      .aliases(aliases)
      .argument("<name>", "Name, optionally nested (e.g. admin/User)")
      .option("-f, --force", "Overwrite the file if it exists (shows the changes and asks first)")
      .option("-y, --yes", "Don't prompt: apply changes to existing files without asking");
    if (tests) cmd.option("--notest", "Don't write a <name>.spec.ts unit test next to the file (also -nt)");
    return cmd;
  };

  make("make:model", ["m:m"], "Create a model in src/models/<name>.model.ts: a plain class, a Megh ORM model or a TypeORM entity", false)
    .option("-t, --table <table>", "Table name (default: plural snake_case name, e.g. blog_posts)")
    .option("--orm", "Generate a Megh ORM model, with columns read from its migrations")
    .option("--typeorm", "Generate a TypeORM entity")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .option("--template [ref]", "Create the table from a template, e.g. ecommerce/product (no value: pick one)")
    .option("--fields <list>", 'Columns to add or replace, e.g. "title,price:money,status:in(draft|live)"')
    .option("--factory", "With --template/--fields: also write a factory")
    .option("--no-deps", "With --template/--fields: don't create the tables foreign keys point to")
    .addHelpText(
      "after",
      "\nWithout --orm or --typeorm the model is a plain class, not mapped to a table.\n" +
        "With --orm its columns come from the migration that creates its table (placeholders\n" +
        "when there is none). --template and --fields always build a Megh ORM model.\n" +
        TEMPLATE_HELP,
    )
    .action(async (name: string, o) => {
      if (o.template !== undefined || o.fields !== undefined) {
        if (o.typeorm) throw new CliError("--template and --fields build Megh ORM models; leave out --typeorm.");
        await review(o, () => makeFromTemplate(name, { cwd: cwd(), mode: "model", ...templateOptions(o) }), false);
        return;
      }
      await review(o, () =>
        makeModel(name, { cwd: cwd(), force: o.force, table: o.table, orm: o.orm, typeorm: o.typeorm, root: o.root }),
      );
    });

  sub("sync:model", "Sync a model's columns with its migrations, keeping relations and methods")
    .aliases(["s:m", "update:model", "u:m"])
    .argument("<name>", "Model name, optionally nested (e.g. admin/User)")
    .option("-t, --table <table>", "Table to read (default: the model's @Table, else the plural snake_case name)")
    .option("--dto", "Also rewrite src/dtos/<name>.dto.ts from the updated columns")
    .option("--dry-run", "Show what would change without writing")
    .option("-y, --yes", "Apply the changes without asking")
    .option("--root <dir>", "Folder under src/ the model is in (also -rt)")
    .addHelpText(
      "after",
      "\nAfter an alter-table migration, e.g. schema.table(\"users\", t => { t.string(\"phone\"); t.dropColumn(\"age\") }):\n" +
        "new columns are added to the model, dropped ones removed, and fields still as make:model\n" +
        "wrote them get the current type and nullability. Fields you customized (a name: mapping,\n" +
        "a custom cast, extra options) are kept and reported.",
    )
    .action(async (name: string, o) => {
      await review(o, () => syncModel(name, { cwd: cwd(), table: o.table, dto: o.dto, root: o.root }));
    });

  make(
    "make:resource",
    ["m:r", "m:res"],
    "Create a REST resource for a model: its DTOs, a CRUD service and a controller",
  )
    .option("-t, --table <table>", "Table to read the columns from when the model is missing (default: plural snake_case name)")
    .addHelpText(
      "after",
      "\nThe model in src/models/<name>.model.ts is reused if it exists; otherwise it is\n" +
        "generated from the migration that creates its table (and the command fails if\n" +
        "there is none). Then src/dtos/<name>.dto.ts, src/services/<name>.service.ts and\n" +
        "src/controllers/<name>.controller.ts are written, e.g. for `make:resource user`:\n" +
        "  GET /users?page=&perPage=   POST /users   GET|PUT|DELETE /users/:id\n" +
        "The service and controller each get a .spec.ts testing every method, with the\n" +
        "model and service replaced by spies (no database needed). Skip them with --notest.",
    )
    .option("--template [ref]", "Create the table from a template, e.g. ecommerce/product (no value: pick one)")
    .option("--fields <list>", 'Columns to add or replace, e.g. "title,price:money,status:in(draft|live)"')
    .option("--factory", "With --template/--fields: also write a factory")
    .option("--no-deps", "With --template/--fields: don't create the tables foreign keys point to")
    .action(async (name: string, o) => {
      if (o.template !== undefined || o.fields !== undefined) {
        await review(o, () => makeFromTemplate(name, { cwd: cwd(), mode: "resource", ...templateOptions(o) }), false);
        return;
      }
      await review(o, () => makeResource(name, { cwd: cwd(), force: o.force, table: o.table, notest: o.notest }));
    });

  make("make:controller", ["m:c"], "Create a controller in src/controllers/<name>.controller.ts")
    .option("-r, --resource", "Generate a REST skeleton (also --rest)")
    .option("-m, --model <model>", "Back a REST controller with <model>: also creates its DTOs, service and model (from its migration) if missing")
    .option("--orm", "With -m, back the service with Megh ORM (the default)")
    .option("--typeorm", "With -m, back the service with a TypeORM repository and entity")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .option("--base-path", "Use @Controller without a path prefix")
    .action(async (name: string, o) => {
      await review(o, () => makeController(name, { cwd: cwd(), ...o }));
    });

  make("make:service", ["m:s"], "Create a service in src/services/<name>.service.ts")
    .option("-r, --resource", "Generate a resource (CRUD) service; requires -m (also --rest)")
    .option("-m, --model <model>", "Model for a resource service; creates the model from its migration if missing")
    .option("--orm", "With -m, back the service with Megh ORM (the default)")
    .option("--typeorm", "With -m, back the service with a TypeORM repository and entity")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action(async (name: string, o) => {
      await review(o, () => makeService(name, { cwd: cwd(), ...o }));
    });

  make("make:config", ["m:cnf", "m:cfg"], "Create an @AppConfig class in src/config/<name>.config.ts")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action(async (name: string, o) => {
      await review(o, () => makeConfig(name, { cwd: cwd(), ...o }));
    });

  make("make:middleware", ["m:mlwr", "m:mdlr"], "Create a middleware in src/middlewares/<name>.middleware.ts")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action(async (name: string, o) => {
      await review(o, () => makeMiddleware(name, { cwd: cwd(), ...o }));
    });

  make("make:mail", ["m:mail"], "Create a Mailable in src/mail/<name>.mail.ts")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action(async (name: string, o) => {
      await review(o, () => makeMail(name, { cwd: cwd(), ...o }));
    });

  make("make:event", ["m:ev"], "Create an event in src/events/<name>.event.ts")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action((name: string, o) => {
      makeEvent(name, { cwd: cwd(), ...o });
    });

  make("make:listener", ["m:lsn"], "Create an event listener in src/listeners/<name>.listener.ts")
    .option("-e, --event <event>", "The event it handles, e.g. UserCreated (created in src/events/ if missing)")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action((name: string, o) => {
      makeListener(name, { cwd: cwd(), ...o });
    });

  make("make:queue", ["m:q"], "Create a queue (jobs and their handlers) in src/queues/<name>.queue.ts")
    .option("-q, --queue <name>", "Queue name in Redis (default: kebab-case name)")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action((name: string, o) => {
      makeQueue(name, { cwd: cwd(), ...o });
    });

  make("make:worker", ["m:w"], "Create a worker for a queue filled elsewhere in src/workers/<name>.worker.ts")
    .option("-q, --queue <name>", "Queue it consumes (default: kebab-case name)")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action((name: string, o) => {
      makeWorker(name, { cwd: cwd(), ...o });
    });

  make("make:task", ["m:task", "make:scheduler"], "Create a scheduled task in src/tasks/<name>.task.ts")
    .option("--cron <expression>", 'Cron schedule, e.g. "0 3 * * *" (default: hourly)')
    .option("--interval <ms>", "Run every <ms> milliseconds instead of on a cron")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action((name: string, o) => {
      makeTask(name, { cwd: cwd(), ...o });
    });

  make("make:agent", ["m:agent"], "Create an @Agent (an LLM agent run on a queue) in src/agents/<name>.agent.ts")
    .option("-p, --provider <provider>", "Model provider: anthropic (default) or openai")
    .option("-m, --model <id>", "Model ID (default for anthropic: claude-sonnet-5-5)")
    .option("-q, --queue <name>", "Queue its steps run on (default: agents)")
    .option("-t, --tags <tags>", "Tags of the @Tool routes it may call, comma-separated (default: kebab-case name)")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action((name: string, o) => {
      makeAgent(name, { cwd: cwd(), ...o });
    });

  make("make:view", ["m:v"], "Create a view in views/<name>.megh.html (pages.about or pages/about)", false)
    .option("-l, --layout <layout>", "Layout the page extends, e.g. layouts.admin (default: layouts.app when it exists)")
    .option("--no-layout", "Write a standalone HTML page that extends no layout")
    .option("-c, --component", "Write an <x-name> component in views/components/ instead")
    .action(async (name: string, o) => {
      // With --no-layout defined, commander sets layout to true when neither flag is given.
      const layout = o.layout === true ? undefined : (o.layout as string | false);
      await review(o, () => makeView(name, { cwd: cwd(), force: o.force, layout, component: o.component }));
    });

  make("make:page", ["m:p"], "Create an Inertia page in views/pages/<Name> (e.g. Users/Show), for Vue, React or Svelte", false)
    .option("--framework <name>", `Override the framework found in package.json: ${INERTIA_FRAMEWORKS.join(", ")}`)
    .action(async (name: string, o) => {
      await review(o, () => makePage(name, { cwd: cwd(), force: o.force, framework: o.framework }));
    });

  make("make:dto", ["m:dto"], "Create a DTO in src/dtos/<name>.dto.ts")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action(async (name: string, o) => {
      await review(o, () => makeDto(name, { cwd: cwd(), ...o }));
    });

  make("make:class", ["m:cls"], "Create a plain class in src/classes/<name>.ts")
    .option("--root <dir>", "Folder under src/ to write to (also -rt)")
    .action(async (name: string, o) => {
      await review(o, () => makeClass(name, { cwd: cwd(), ...o }));
    });

  make("make:test", ["m:t", "m:test"], "Create a unit test (<name>.spec.ts) for an existing file", false)
    .option(
      "--type <kind>",
      "What to test: service, controller, config, middleware, mail, event, listener, queue, worker, task, dto, model or class (default: from the name)",
    )
    .option("--root <dir>", "Folder under src/ the file is in (also -rt)")
    .addHelpText(
      "after",
      [
        "",
        "The spec is written next to the file it tests, e.g. for src/services/user.service.ts:",
        "  megh make:test user.service     (or UserService, or --type service user)",
        "A resource service or controller (from make:resource) gets a test for each method;",
        "other files a test that creates the class, and a todo for each of its methods.",
        "A name that matches no file, e.g. `megh make:test checkout`, gets a starter spec in",
        "src/tests/. The other generators (except make:model and the database ones) write",
        "their test themselves; pass --notest (or -nt) to skip it.",
      ].join("\n"),
    )
    .action(async (name: string, o) => {
      await review(o, () => makeTest(name, { cwd: cwd(), force: o.force, type: o.type, root: o.root }));
    });

  // ── Templates ───────────────────────────────────────────────────────────
  sub("scaffold:domain", "Create the tables (and models or resources) of a domain's templates")
    .alias("sc:domain")
    .argument("[domain]", "e.g. ecommerce, pos, medical (no value: pick one)")
    .option("--only <list>", "Only these templates, e.g. product,order,order_item", parseList)
    .option("--all", "Every template of the domain, without the checklist")
    .option("--resource", "Generate REST resources (DTOs, service, controller), not just models")
    .option("--notest", "With --resource: don't write the service and controller tests (also -nt)")
    .option("--migrations-only", "Only write the migrations")
    .option("--factory", "Also write a factory for each model")
    .option("--no-deps", "Don't create the tables foreign keys point to")
    .option("-f, --force", "Overwrite the generated models' files")
    .option("-y, --yes", "Don't prompt: take every template (or --only) and their dependencies")
    .addHelpText("after", TEMPLATE_HELP)
    .action(async (domain: string | undefined, o) => {
      await scaffoldDomain(domain, {
        cwd: cwd(),
        only: o.only,
        all: o.all,
        mode: o.migrationsOnly ? "migration" : o.resource ? "resource" : "model",
        factory: o.factory,
        deps: o.deps,
        force: o.force,
        notest: o.notest,
        interactive: !o.yes,
      });
    });

  // ── Auth ────────────────────────────────────────────────────────────────
  sub("scaffold:auth", "Add sign-up and sign-in (JWT, API keys or both), optionally with roles and permissions")
    .alias("sc:auth")
    .option("--strategy <strategy>", `How clients sign in: ${AUTH_STRATEGIES.join(", ")} (default: asked, else jwt)`)
    .option("--roles <mode>", `Roles per user: ${ROLE_MODES.join(", ")} (default: asked, else none)`)
    .option("--permissions", "Roles grant permissions")
    .option("--no-permissions", "Roles without permissions")
    .option("-f, --force", "Overwrite the generated auth files")
    .option("-y, --yes", "Don't prompt: use the options given and the defaults")
    .addHelpText(
      "after",
      [
        "",
        "Writes the users table (and roles, user_roles or users.role_id, permissions, api_keys",
        "as chosen) as migrations and models; src/auth/ (JWT or API-key helpers, AppAuthentication,",
        "AppAuthorization, rbac.ts); an AuthService (passwords hashed with Hash from @meghjs/core),",
        "DTOs and an AuthController (POST /auth/register, POST /auth/login, GET /auth/me,",
        "/auth/api-keys); a roles seeder;",
        "and registers them in src/app.ts. An existing users table gets the missing columns.",
      ].join("\n"),
    )
    .action(async (o) => {
      await scaffoldAuth({
        cwd: cwd(),
        strategy: o.strategy,
        roles: o.roles,
        permissions: o.permissions,
        force: o.force,
        interactive: !o.yes,
      });
    });

  sub("scaffold:rbac", "Add roles (one or many per user) and permissions to an app's users")
    .alias("sc:rbac")
    .option("--roles <mode>", "Roles per user: single or multiple (default: asked, else multiple)")
    .option("--permissions", "Roles grant permissions")
    .option("--no-permissions", "Roles without permissions")
    .option("-f, --force", "Overwrite the generated files")
    .option("-y, --yes", "Don't prompt: use the options given and the defaults")
    .action(async (o) => {
      await scaffoldRbac({
        cwd: cwd(),
        roles: o.roles,
        permissions: o.permissions,
        force: o.force,
        interactive: !o.yes,
      });
    });

  sub("template:list", "List the model templates by domain")
    .alias("templates")
    .argument("[domain]", "Show one domain, with each template's columns")
    .option("--json", "Print JSON")
    .action((domain: string | undefined, o) => {
      listTemplates({ cwd: cwd(), domain, json: o.json });
    });

  return { program, exitCode: () => exitCode };
}

const TEMPLATE_HELP = [
  "",
  "Templates describe a table with fields from the fields library, e.g.",
  '  megh make:model Product --template ecommerce/product --fields "barcode?:string(64)"',
  '  megh make:model Ticket --fields "title,body,status:in(open|closed),user_id:cascade"',
  "A field is name[?][:type[(args)]][:modifier]...: a preset (title, slug, price, address, ...),",
  "or a type (string(n), text, integer, money, decimal(p,s), boolean, date, timestamp, json,",
  "foreign(table), ...) with modifiers nullable, unique, index, default(x), in(a|b), cascade,",
  "nullOnDelete, restrict. Columns ending in _id are foreign keys. Tables the foreign keys",
  "point to are created too when no migration creates them. List templates: megh template:list",
].join("\n");

/** The template options shared by make:model and make:resource. */
function templateOptions(o: Record<string, any>) {
  return {
    template: o.template,
    fields: o.fields !== undefined ? parseFieldList(o.fields) : undefined,
    table: o.table,
    force: o.force,
    factory: o.factory,
    deps: o.deps,
    notest: o.notest,
    interactive: !o.yes,
  };
}

/**
 * Parse and run a command line (without the `node` and script entries).
 * Resolves to the process exit code instead of exiting, so it can be tested.
 */
export async function runCli(args: string[], run: RunOptions = {}): Promise<number> {
  const { program, exitCode } = createProgram(run);
  const argv = normalizeArgv(args);
  // The logo is only shown by `megh -i` / `megh --info`. `-v` prints just the
  // version (through commander), so scripts can read it.
  if (argv.length === 1 && ["-i", "--info"].includes(argv[0])) {
    (run.writeOut ?? ((s: string) => process.stdout.write(s)))(`${info(run.cwd ?? process.cwd())}\n`);
    return 0;
  }
  if (argv.length === 0) {
    program.outputHelp();
    return 0;
  }
  try {
    await program.parseAsync(argv, { from: "user" });
    return exitCode();
  } catch (err) {
    if (err instanceof CommanderError) {
      // Help and version are reported as "errors" with exit code 0.
      return err.exitCode;
    }
    if (err instanceof CliError) {
      log.error(err.message);
      return err.exitCode;
    }
    log.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    return 1;
  }
}
