import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Envelope encryption for long-lived credentials stored in Postgres (OAuth
 * refresh tokens, AI keys, the capture token). A database dump must not yield
 * live credentials, so values are AES-256-GCM encrypted under
 * SECRET_ENCRYPTION_KEY (32 bytes, base64 or hex).
 *
 * Wire format: "enc:v1.<iv b64>.<ciphertext b64>.<tag b64>"
 * Values without that prefix pass through untouched, so deployment can add
 * the key and encrypt lazily on the next write of each secret.
 */

const PREFIX = "enc:v1.";
let cachedKey: Buffer | null | undefined;
let warned = false;

function key(): Buffer | null {
  if (cachedKey !== undefined) return cachedKey;
  const raw = process.env["SECRET_ENCRYPTION_KEY"]?.trim();
  if (!raw) {
    cachedKey = null;
    return null;
  }
  const buf = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (buf.length !== 32) {
    throw new Error(
      "SECRET_ENCRYPTION_KEY must be 32 bytes (base64 or hex) — generate one with `openssl rand -base64 32`.",
    );
  }
  cachedKey = buf;
  return buf;
}

export function encryptionEnabled(): boolean {
  return key() !== null;
}

export function encryptSecret(plain: string): string {
  const k = key();
  if (!k) {
    if (!warned) {
      warned = true;
      console.warn(
        "SECRET_ENCRYPTION_KEY is not set — credentials are being stored unencrypted. Set it (openssl rand -base64 32) and re-save each credential.",
      );
    }
    return plain;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64")}.${ct.toString("base64")}.${tag.toString("base64")}`;
}

export function decryptSecret(stored: string | null | undefined): string {
  const value = stored ?? "";
  if (!value.startsWith(PREFIX)) return value; // legacy plaintext
  const k = key();
  if (!k) {
    console.error("Found an encrypted credential but SECRET_ENCRYPTION_KEY is not set.");
    return "";
  }
  try {
    const [ivB64, ctB64, tagB64] = value.slice(PREFIX.length).split(".");
    if (!ivB64 || !ctB64 || !tagB64) return "";
    const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(ctB64, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return ""; // wrong key or tampered value — never surface partial plaintext
  }
}

/* ------------------------------------------------ personal data at rest */

/**
 * Personal data at rest (DPDP Act s.8(5) "reasonable security safeguards").
 * Stored files and sensitive personal columns are AES-256-GCM encrypted under
 * sub-keys derived (HKDF-SHA256) from SECRET_ENCRYPTION_KEY, one per purpose,
 * so a file key can never decrypt a credential and vice versa. Data written
 * before the key was set (or before this change) has no marker and passes
 * through untouched; `scripts/encrypt-at-rest.ts` re-writes it encrypted.
 */
const subKeys = new Map<string, Buffer>();
function subKey(purpose: "object" | "field"): Buffer | null {
  const k = key();
  if (!k) return null;
  let sk = subKeys.get(purpose);
  if (!sk) {
    sk = Buffer.from(hkdfSync("sha256", k, Buffer.alloc(0), `atsagent/${purpose}/v1`, 32));
    subKeys.set(purpose, sk);
  }
  return sk;
}

let warnedData = false;
function warnUnencrypted(): void {
  if (warnedData) return;
  warnedData = true;
  console.warn(
    "SECRET_ENCRYPTION_KEY is not set — files and personal data are being stored unencrypted.",
  );
}

/** Marker at the start of every encrypted stored file. */
const OBJECT_MAGIC = Buffer.from("ATSENC1\0", "latin1");

export function isEncryptedObject(bytes: Uint8Array): boolean {
  return (
    bytes.length >= OBJECT_MAGIC.length + 28 &&
    Buffer.from(bytes.subarray(0, OBJECT_MAGIC.length)).equals(OBJECT_MAGIC)
  );
}

/**
 * Encrypt a file before it is stored. The storage key is bound in as
 * additional data, so a file copied to another candidate's path will not open.
 */
export function encryptObject(bytes: Uint8Array, storageKey: string): Uint8Array {
  const k = subKey("object");
  if (!k) {
    warnUnencrypted();
    return bytes;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  cipher.setAAD(Buffer.from(storageKey, "utf8"));
  const ct = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return new Uint8Array(Buffer.concat([OBJECT_MAGIC, iv, cipher.getAuthTag(), ct]));
}

/** Decrypt a stored file; files stored before encryption pass through. */
export function decryptObject(bytes: Uint8Array, storageKey: string): Uint8Array {
  if (!isEncryptedObject(bytes)) return bytes;
  const k = subKey("object");
  if (!k) throw new Error("Found an encrypted file but SECRET_ENCRYPTION_KEY is not set.");
  const buf = Buffer.from(bytes);
  const at = OBJECT_MAGIC.length;
  const decipher = createDecipheriv("aes-256-gcm", k, buf.subarray(at, at + 12));
  decipher.setAAD(Buffer.from(storageKey, "utf8"));
  decipher.setAuthTag(buf.subarray(at + 12, at + 28));
  return new Uint8Array(Buffer.concat([decipher.update(buf.subarray(at + 28)), decipher.final()]));
}

const FIELD_PREFIX = "enc:f1.";

export function isEncryptedField(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(FIELD_PREFIX);
}

/** Encrypt one sensitive column value (text, or JSON serialised by the caller). */
export function encryptField(plain: string): string {
  const k = subKey("field");
  if (!k) {
    warnUnencrypted();
    return plain;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${FIELD_PREFIX}${iv.toString("base64")}.${ct.toString("base64")}.${cipher.getAuthTag().toString("base64")}`;
}

/** Decrypt one column value; legacy plaintext passes through, a bad value reads as null. */
export function decryptField(stored: string): string | null {
  if (!isEncryptedField(stored)) return stored;
  const k = subKey("field");
  if (!k) {
    console.error("Found an encrypted field but SECRET_ENCRYPTION_KEY is not set.");
    return null;
  }
  try {
    const [ivB64, ctB64, tagB64] = stored.slice(FIELD_PREFIX.length).split(".");
    if (!ivB64 || !ctB64 || !tagB64) return null;
    const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(ctB64, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    console.error("An encrypted field could not be decrypted (wrong key or tampered).");
    return null;
  }
}
