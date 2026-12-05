/**
 * Child processes with a hard kill timer. Users' Macs have no `timeout`
 * command, and `qlmanage` can hang for minutes (plan §6.13), so every spawn
 * carries its own deadline. Output is captured, never inherited: stdout is
 * the MCP wire.
 *
 * node:child_process, not `Bun.spawn`: VoiceOS 0.1.45 runs integrations on Electron's Node, which has no `Bun`
 * global, and there every `Bun.spawn` threw, so sips, osascript, ffmpeg, pbcopy and the Windows PowerShell jobs
 * all looked missing (QA, PR 47). node:child_process works the same on Bun and on Node.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:os";
import type { Clock, RunOptions, RunResult, Runner } from "./types.ts";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_OUTPUT = 8 * 1024 * 1024;
const UTF8 = /utf-?8/i;

/**
 * VoiceOS starts integrations with no LANG or LC_* at all (12 variables, checked on 0.1.40), and macOS tools
 * then read and print text as MacRoman: pbcopy turned "Café 🎉" into "Caf√© …", and osascript and `defaults`
 * garble non-ASCII names the same way. Every child gets a UTF-8 locale; a UTF-8 one the user has is kept.
 * Passed explicitly, so a child never sees more than this list.
 *
 * The integration's own settings never reach a child. VoiceOS injects them as environment variables
 * (src/config.ts loadConfig: COMPOSIO_API_KEY, COMPOSIO_USER_ID, COMPOSIO_CONNECTED_ACCOUNT_ID, MEDIA_RELAY_TOKEN),
 * and sips, osascript, ffmpeg and the rest need none of them; inherited, the API key and the relay token would be
 * readable by every tool we start. Matched by prefix and in any case, because Windows ignores the case of names.
 */
const PRIVATE_ENV = /^(?:COMPOSIO_|MEDIA_RELAY_)/i;

function childEnv(base: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (typeof v === "string" && !PRIVATE_ENV.test(k)) env[k] = v;
  if (!UTF8.test(env.LANG ?? "")) env.LANG = "en_US.UTF-8";
  if (!UTF8.test(env.LC_CTYPE ?? "")) env.LC_CTYPE = env.LANG;
  if (env.LC_ALL !== undefined && !UTF8.test(env.LC_ALL)) delete env.LC_ALL;
  return env;
}

const MAX_STDERR = 64 * 1024;

/** Output kept up to `max` bytes; the rest is read and dropped, so a chatty child never blocks on a full pipe. */
function collect(stream: NodeJS.ReadableStream | null, max: number): () => string {
  const chunks: Buffer[] = [];
  let kept = 0;
  stream?.on("data", (chunk: Buffer) => {
    if (kept >= max) return;
    const part = chunk.length > max - kept ? chunk.subarray(0, max - kept) : chunk;
    chunks.push(part);
    kept += part.length;
  });
  return () => Buffer.concat(chunks).toString("utf8");
}

export const run: Runner = (cmd: string[], opts: RunOptions = {}): Promise<RunResult> =>
  new Promise<RunResult>((resolve) => {
    let timedOut = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: RunResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(r);
    };
    let child: ChildProcess;
    try {
      child = spawn(cmd[0], cmd.slice(1), {
        cwd: opts.cwd,
        env: childEnv(process.env),
        stdio: [opts.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
      });
    } catch (error) {
      // A bad argument list: nothing ran.
      return finish({ code: 127, stdout: "", stderr: (error as Error).message, timedOut: false });
    }
    const stdout = collect(child.stdout, MAX_OUTPUT);
    const stderr = collect(child.stderr, MAX_STDERR);
    // ENOENT and friends arrive as an event: the tool doesn't exist on this machine.
    child.on("error", (error) => finish({ code: 127, stdout: "", stderr: error.message, timedOut: false }));
    child.on("close", (code, signal) => {
      const bySignal = signal ? 128 + (constants.signals[signal] ?? 0) : 1;
      finish({ code: timedOut ? 124 : (code ?? bySignal), stdout: stdout(), stderr: stderr(), timedOut });
    });
    // A killed child's own helpers (qlmanage's) can hold its pipes open: past the deadline, don't wait for them.
    child.on("exit", () => {
      if (timedOut) finish({ code: 124, stdout: stdout(), stderr: stderr(), timedOut });
    });
    if (opts.stdin !== undefined && child.stdin) {
      child.stdin.on("error", () => {}); // a child that exits without reading its input
      child.stdin.end(Buffer.from(opts.stdin, "utf8"));
    }
    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  });

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const t = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, Math.max(0, ms));
      const onAbort = () => {
        clearTimeout(t);
        reject(signal?.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
};

/** stderr-only logging. Callers pass slugs, durations, our codes and log_ids — never keys, ids, paths, captions or URLs. */
export const log = (line: string) => {
  try {
    console.error(`[tiktok] ${line}`);
  } catch {
    /* stderr closed */
  }
};
