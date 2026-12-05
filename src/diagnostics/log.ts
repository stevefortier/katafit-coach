import { safeProvenance, type Provenance } from "./provenance.js";
import {
  appendFileSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import {
  safeBackendCall,
  type BackendCall,
} from "../katafit/backendReceipt.js";
import {
  hints,
  numericMetadata,
  safeError,
  type ErrorCode,
} from "../runtime/errors.js";

export const stages = [
  "backend-call",
  "studio-started",
  "skills-loaded",
  "skills-revision-saved",
  "operation-failed",
  "native-history-failed",
  "connecting",
  "claimed",
  "context-read",
  "reads-ready",
  "inference",
  "provider-payload",
  "provider-response",
  "provider-accounting",
  "provider-dispatch",
  "inference-provenance",
  "provider-budget-refused",
  "acquisition-result",
  "autonomy-usage",
  "headless-lifecycle",
  "headless-first-boundary",
  "tool-execution",
  "publishing",
  "verifying",
  "reply-persisted",
  "request-failed",
  "task-working",
  "task-result-stored",
  "task-publication-confirmed",
  "task-failure-reported",
  "task-failure-unverified",
  "task-failed",
  "task-output-correction",
  "task-reaction-inventory",
  "task-result-unknown",
  "task-timing",
  "task-span",
  "failure-reported",
  "failure-report-unverified",
  "cancelled",
  "idle",
  "stopped",
  "presence-stop-recovery",
  "greeting-provisioned",
  "greeting-skipped",
  "preview-started",
  "preview-completed",
  "memory-recalled",
  "memory-preparation",
  "memory-search-failed",
  "memory-unavailable",
  "memory-retained",
  "memory-retention-skipped",
  "autonomy-cycle",
  "autonomy-backoff",
  "autonomy-credential",
  "autonomy-completed",
  "autonomy-blocked",
  "autonomy-action",
  "autonomy-participation",
  "autonomy-started",
  "autonomy-stopped",
  "autonomy-outcome-unknown",
  "autonomy-outcome-settled",
] as const;
export type Stage = (typeof stages)[number];
export interface LogInput {
  source: "studio" | "worker" | "provider" | "backend";
  stage: Stage;
  level?: "verbose" | "info" | "warn" | "error";
  backendCall?: BackendCall;
  ref?: string;
  /** Originating poll/operation ref when `ref` names a nested physical unit. */
  parentRef?: string;
  error?: unknown;
  metadata?: Record<string, unknown>;
  rejection?: { kind: string; attempt: number; reason: string; text: string };
  provenance?: Provenance;
  preview?: string;
  shape?: ProviderShape;
  texts?: ModelText[];
  calls?: NativeCall[];
  receipt?: ToolReceipt;
}
export interface ModelText {
  role: "system" | "user" | "assistant" | "tool";
  text: string;
}
export interface NativeCall {
  name: string;
  argumentKeys: string[];
  arguments?: string;
}
export interface ToolReceipt {
  name: string;
  outcome: "ok" | "error" | "blocked";
  media: boolean;
  phase?: "arguments" | "backend" | "execution";
  code?: string;
}
export interface ProviderShape {
  toolChoice: "auto" | "none" | "required" | "default-auto";
  toolCount: number;
  toolNames: string[];
  messageCount: number;
  lastRole: "system" | "user" | "assistant" | "tool";
  lastContentShape: "text" | "text-parts" | "multimodal" | "other";
  previewSource: "last-message";
}
export interface Entry {
  time: string;
  source: LogInput["source"];
  stage: Stage;
  level: "verbose" | "info" | "warn" | "error";
  backendCall?: BackendCall;
  ref?: string;
  parentRef?: string;
  code?: ErrorCode;
  hint?: string;
  metadata: Record<string, number>;
  rejection?: { kind: string; attempt: number; reason: string; text: string };
  provenance?: Provenance;
  preview?: string;
  shape?: ProviderShape;
  texts?: ModelText[];
  calls?: NativeCall[];
  receipt?: ToolReceipt;
}
export const LOG_ENTRIES = 20000;
// Four times the former ordinary-receipt window; content-heavy logs hit the
// independent memory/disk byte bounds earlier.
export const LOG_MEMORY_BYTES = 16 * 1024 * 1024;
// Large existing provider/task excerpts remain subject to this byte bound.
export const LOG_FILE_BYTES = 16 * 1024 * 1024;
// Rotated files are kept for a month so an incident reported days later can
// still be read. The two live files hold about a day; older ones move to
// diagnostics-archive/, named by the time they were archived. The count bound
// only stops a runaway writer from filling the disk.
export const LOG_ARCHIVE_DIR = "diagnostics-archive";
export const LOG_ARCHIVE_DAYS = 30;
export const LOG_ARCHIVE_MAX_FILES = 512;
const ARCHIVE_NAME =
  /^diagnostics-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.jsonl$/;
const credentialPattern =
  /(?:(?:kcoach_|rgn_coach_)[a-z0-9_\-]+|Bearer\s+\S+|-----BEGIN[^-]*PRIVATE KEY|sk-[a-z0-9_-]{12,}|redacted:sk-)/i;
const toolNamePattern = /^(?:coach_|studio_operator_)[a-z_]{1,48}$/;
// Screen the entire text before taking a prefix; repeat at the persistence
// boundary and on restart, where even previously saved JSON is untrusted.
export function screenedModelText(
  value: unknown,
  secrets: string[] = [],
  maxBytes = 512,
): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  let text = value.replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
  for (const secret of secrets)
    if (secret && secret.length >= 4)
      text = text.split(secret).join("[redacted]");
  text = text
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gi,
      "[redacted key]",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      "[redacted token]",
    )
    .replace(
      /data:(?:image|application)\/[^\s"']*;base64,[A-Za-z0-9+/=]+/gi,
      "[redacted media]",
    )
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[redacted URL]")
    .replace(
      /(?:Bearer\s+|(?:kcoach_|rgn_coach_)[a-z0-9_-]*|sk-[a-z0-9_-]{12,})\S*/gi,
      "[redacted]",
    )
    .replace(
      /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|client[_-]?secret)\b["']?\s*[=:]\s*["']?[^\s,"'}]+["']?/gi,
      "[redacted]",
    )
    .replace(/\b[A-Za-z0-9+/]{128,}={0,2}\b/g, "[redacted binary]");
  const bytes = Buffer.from(text);
  return (
    bytes
      .subarray(0, maxBytes)
      .toString("utf8")
      .replace(/\uFFFD$/, "") + (bytes.length > maxBytes ? "…" : "")
  );
}
function safeTexts(value: unknown): ModelText[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const texts = value.slice(0, 10).flatMap((item): ModelText[] => {
    if (!item || !["system", "user", "assistant", "tool"].includes(item.role))
      return [];
    const text = screenedModelText(item.text);
    return text ? [{ role: item.role, text }] : [];
  });
  return texts.length ? texts : undefined;
}
export function screenedNativeArguments(
  value: unknown,
  secrets: string[] = [],
): string | undefined {
  try {
    const raw = typeof value === "string" ? value : JSON.stringify(value);
    if (!raw || Buffer.byteLength(raw) > 2048) return undefined;
    const parsed = JSON.parse(raw);
    const scrub = (item: any, depth = 0): any => {
      if (depth > 8) return "[omitted]";
      if (Array.isArray(item))
        return item.slice(0, 32).map((v) => scrub(v, depth + 1));
      if (item && typeof item === "object")
        return Object.fromEntries(
          Object.entries(item)
            .slice(0, 32)
            .map(([key, v]) =>
              /key|token|secret|password|authorization|credential|image|photo|base64|data|url/i.test(
                key,
              )
                ? ["[redacted field]", "[redacted]"]
                : [
                    screenedModelText(key, secrets, 2048) ?? "[redacted field]",
                    scrub(v, depth + 1),
                  ],
            ),
        );
      return typeof item === "string"
        ? screenedModelText(item, secrets, 2048)
        : item;
    };
    return screenedModelText(JSON.stringify(scrub(parsed)), secrets, 2048);
  } catch {
    return undefined;
  }
}
function safeCalls(value: unknown): NativeCall[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const calls = value.slice(0, 16).flatMap((call): NativeCall[] =>
    call && toolNamePattern.test(call.name) && Array.isArray(call.argumentKeys)
      ? [
          {
            name: call.name,
            argumentKeys: call.argumentKeys
              .slice(0, 16)
              .filter(
                (key: unknown) =>
                  typeof key === "string" &&
                  /^[a-zA-Z_][a-zA-Z_0-9]{0,48}$/.test(key),
              )
              .map((key: string) =>
                /key|token|secret|password|authorization/i.test(key)
                  ? "[redacted]"
                  : key,
              ),
            ...(screenedNativeArguments(call.arguments)
              ? { arguments: screenedNativeArguments(call.arguments) }
              : {}),
          },
        ]
      : [],
  );
  return calls.length ? calls : undefined;
}
function safeReceipt(value: unknown): ToolReceipt | undefined {
  if (!value || typeof value !== "object") return undefined;
  const r = value as Record<string, unknown>;
  return toolNamePattern.test(r.name as string) &&
    ["ok", "error", "blocked"].includes(r.outcome as string) &&
    typeof r.media === "boolean"
    ? {
        name: r.name as string,
        outcome: r.outcome as ToolReceipt["outcome"],
        media: r.media,
        ...(["arguments", "backend", "execution"].includes(r.phase as string)
          ? { phase: r.phase as ToolReceipt["phase"] }
          : {}),
        ...(typeof r.code === "string" &&
        /^(?:ARGUMENTS_REJECTED|READ_NOT_FOUND|READ_NOT_AUTHORIZED|READ_LIMIT|READ_UNAVAILABLE|BACKEND_TIMEOUT|TOOL_BUDGET_EXHAUSTED|RESULT_REJECTED|READ_REPEAT_BLOCKED)$/.test(
          r.code,
        )
          ? { code: r.code }
          : {}),
      }
    : undefined;
}
const operationalWords = new Set([
  "please",
  "list",
  "available",
  "tools",
  "tool",
  "read",
  "status",
  "show",
  "the",
  "current",
  "result",
  "results",
  "now",
  "and",
  "count",
]);
export function safeProviderPreview(text: unknown): text is string {
  return (
    typeof text === "string" &&
    text.length > 0 &&
    text.length <= 100 &&
    !credentialPattern.test(text) &&
    !/[\\<>/@_={}\[\]0-9]/.test(text) &&
    /^[A-Za-z .,?!:'"\n-]+$/.test(text) &&
    !!text.trim() &&
    !!text
      .match(/[A-Za-z]+/g)
      ?.every((word) => operationalWords.has(word.toLowerCase()))
  );
}
function safeProviderShape(value: unknown): value is ProviderShape {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return (
    ["auto", "none", "required", "default-auto"].includes(
      s.toolChoice as string,
    ) &&
    Number.isInteger(s.toolCount) &&
    (s.toolCount as number) >= 0 &&
    (s.toolCount as number) <= 64 &&
    Array.isArray(s.toolNames) &&
    s.toolNames.length === s.toolCount &&
    s.toolNames.every(
      (name: unknown) =>
        typeof name === "string" &&
        /^(?:coach_|studio_operator_)[a-z_]{1,48}$/.test(name),
    ) &&
    Number.isInteger(s.messageCount) &&
    (s.messageCount as number) > 0 &&
    (s.messageCount as number) <= 100 &&
    ["system", "user", "assistant", "tool"].includes(s.lastRole as string) &&
    ["text", "text-parts", "multimodal", "other"].includes(
      s.lastContentShape as string,
    ) &&
    s.previewSource === "last-message"
  );
}
function safeRejectionText(text: string, code: ErrorCode | undefined) {
  if (credentialPattern.test(text)) return false;
  if (code === "TASK_OUTPUT_JSON") return !/\\u[0-9a-f]{4}/i.test(text);
  try {
    return !credentialPattern.test(JSON.stringify(JSON.parse(text)));
  } catch {
    return false;
  }
}
// The sole content exception is a bounded, credential-screened typed-task
// rejection. Studio logs are owner-authenticated and stored mode 0600; copies
// and downloads can contain private meal/health data and must be treated as such.
function entry(input: LogInput, time = new Date().toISOString()): Entry {
  const error = input.error === undefined ? undefined : safeError(input.error);
  const rejection = input.rejection;
  const showRejection =
    input.stage === "task-output-correction" &&
    ["TASK_OUTPUT_JSON", "TASK_OUTPUT_SCHEMA", "TASK_OUTPUT_SEMANTIC"].includes(
      error?.code ?? "",
    ) &&
    rejection &&
    /^[a-z_]{1,40}$/.test(rejection.kind) &&
    [1, 2].includes(rejection.attempt) &&
    typeof rejection.reason === "string" &&
    Buffer.byteLength(rejection.reason) <= 24000 &&
    typeof rejection.text === "string" &&
    Buffer.byteLength(rejection.text) <= 24000 &&
    safeRejectionText(rejection.text, error?.code) &&
    !credentialPattern.test(rejection.reason);
  return {
    time,
    source: ["studio", "worker", "provider", "backend"].includes(input.source)
      ? input.source
      : "studio",
    stage: stages.includes(input.stage) ? input.stage : "operation-failed",
    level: error
      ? input.level === "warn"
        ? "warn"
        : "error"
      : input.level === "warn" ||
          input.level === "error" ||
          input.level === "verbose"
        ? input.level
        : "info",
    ...(typeof input.ref === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      input.ref,
    )
      ? { ref: input.ref }
      : {}),
    ...(typeof input.parentRef === "string" &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      input.parentRef,
    )
      ? { parentRef: input.parentRef }
      : {}),
    ...(error ? { code: error.code, hint: error.hint } : {}),
    metadata: numericMetadata({ ...error?.metadata, ...input.metadata }),
    ...(((input.source === "provider" && input.stage === "provider-dispatch") ||
      (input.source === "worker" && input.stage === "inference-provenance")) &&
    safeProvenance(input.provenance)
      ? { provenance: safeProvenance(input.provenance) }
      : {}),
    ...(input.source === "backend" &&
    input.stage === "backend-call" &&
    safeBackendCall(input.backendCall)
      ? { backendCall: safeBackendCall(input.backendCall) }
      : {}),
    ...(["provider-payload", "provider-response"].includes(input.stage) &&
    input.source === "provider" &&
    safeTexts(input.texts)
      ? { texts: safeTexts(input.texts) }
      : {}),
    ...(input.stage === "provider-response" &&
    input.source === "provider" &&
    safeCalls(input.calls)
      ? { calls: safeCalls(input.calls) }
      : {}),
    ...(input.stage === "tool-execution" &&
    input.source === "provider" &&
    safeReceipt(input.receipt)
      ? { receipt: safeReceipt(input.receipt) }
      : {}),
    ...(input.source === "provider" &&
    input.stage === "provider-payload" &&
    safeProviderShape(input.shape)
      ? {
          shape: {
            toolChoice: input.shape.toolChoice,
            toolCount: input.shape.toolCount,
            toolNames: [...input.shape.toolNames],
            messageCount: input.shape.messageCount,
            lastRole: input.shape.lastRole,
            lastContentShape: input.shape.lastContentShape,
            previewSource: input.shape.previewSource,
          },
          ...(safeProviderPreview(input.preview)
            ? { preview: input.preview }
            : {}),
        }
      : {}),
    ...(showRejection
      ? {
          rejection: {
            kind: rejection.kind,
            attempt: rejection.attempt,
            reason: rejection.reason,
            text: rejection.text,
          },
        }
      : {}),
  };
}
export class Diagnostics {
  private entries: Entry[] = [];
  private entryBytes = 0;
  private retainedError: Entry | null = null;
  persistence = true;
  private path: string;
  constructor(dir: string) {
    this.path = dir + "/diagnostics.jsonl";
    for (const path of [this.path + ".1", this.path]) {
      let fd: number | undefined;
      try {
        fd = openSync(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > LOG_FILE_BYTES)
          throw new Error("UNSAFE_LOG");
        const raw = readFileSync(fd, "utf8");
        for (const line of raw.split("\n")) {
          try {
            const e = JSON.parse(line);
            if (
              typeof e.time !== "string" ||
              !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(e.time) ||
              !Number.isFinite(Date.parse(e.time))
            )
              continue;
            this.addEntry(
              entry(
                {
                  ...e,
                  error:
                    typeof e.code === "string" && Object.hasOwn(hints, e.code)
                      ? new Error(e.code)
                      : undefined,
                },
                e.time,
              ),
            );
          } catch {}
        }
      } catch (e: any) {
        if (e.code !== "ENOENT") this.persistence = false;
      } finally {
        if (fd !== undefined) closeSync(fd);
      }
    }
    this.retainedError =
      [...this.entries].reverse().find((e) => e.level === "error" && e.code) ??
      null;
  }
  private addEntry(e: Entry) {
    this.entries.push(e);
    this.entryBytes += Buffer.byteLength(JSON.stringify(e)) + 1;
    while (
      this.entries.length > LOG_ENTRIES ||
      this.entryBytes > LOG_MEMORY_BYTES
    ) {
      const removed = this.entries.shift()!;
      this.entryBytes -= Buffer.byteLength(JSON.stringify(removed)) + 1;
    }
  }
  record(input: LogInput) {
    const e = entry(input);
    if (e.level === "error" && e.code) this.retainedError = e;
    this.addEntry(e);
    if (!this.persistence) return;
    let fd: number | undefined;
    try {
      const line = JSON.stringify(e) + "\n";
      fd = openSync(
        this.path,
        constants.O_CREAT |
          constants.O_APPEND |
          constants.O_WRONLY |
          constants.O_NOFOLLOW |
          constants.O_NONBLOCK,
        0o600,
      );
      fchmodSync(fd, 0o600);
      if (!fstatSync(fd).isFile()) throw new Error("UNSAFE_LOG");
      if (fstatSync(fd).size + Buffer.byteLength(line) > LOG_FILE_BYTES) {
        closeSync(fd);
        fd = undefined;
        this.archivePrevious();
        renameSync(this.path, this.path + ".1");
        fd = openSync(
          this.path,
          constants.O_CREAT |
            constants.O_EXCL |
            constants.O_WRONLY |
            constants.O_NOFOLLOW,
          0o600,
        );
      }
      appendFileSync(fd, line);
    } catch {
      this.persistence = false;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  /**
   * Moves the file about to be overwritten into the archive and drops archives
   * past their age. Best effort: a failure here never stops logging, it only
   * loses that one rotated file as before.
   */
  private archivePrevious(now = Date.now()) {
    try {
      const previous = this.path + ".1";
      const dir =
        this.path.slice(0, this.path.lastIndexOf("/") + 1) + LOG_ARCHIVE_DIR;
      let found;
      try {
        found = lstatSync(previous);
      } catch {
        return;
      }
      if (!found.isFile()) return;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!lstatSync(dir).isDirectory()) return;
      const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
      renameSync(previous, `${dir}/diagnostics-${stamp}.jsonl`);
      const names = readdirSync(dir)
        .filter((name) => ARCHIVE_NAME.test(name))
        .sort();
      const cutoff = now - LOG_ARCHIVE_DAYS * 86400000;
      names.forEach((name, index) => {
        const file = `${dir}/${name}`;
        try {
          const stat = lstatSync(file);
          if (!stat.isFile()) return;
          if (
            stat.mtimeMs < cutoff ||
            index < names.length - LOG_ARCHIVE_MAX_FILES
          )
            unlinkSync(file);
        } catch {
          /* Another file's failure does not stop the sweep. */
        }
      });
    } catch {
      /* Archiving is optional. */
    }
  }
  snapshot() {
    return {
      entries: structuredClone(this.entries),
      capacity: LOG_ENTRIES,
      fileByteLimit: LOG_FILE_BYTES,
      persistence: this.persistence,
    };
  }
  get lastError() {
    return structuredClone(this.retainedError);
  }
}
