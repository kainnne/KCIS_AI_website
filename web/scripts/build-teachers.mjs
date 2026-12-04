#!/usr/bin/env node
// Build the encrypted data for the /teachers/ page.
//
//   node scripts/build-teachers.mjs <path/to/teachers.json> [--out <dir>] [--iterations <n>]
//
// teachers.json and the plain files stay outside this public repo. This script writes only
// ciphertext into web/public/teachers-data/ (or --out):
//   index.json      subjects, teacher ids and names (nameEn optional), and per teacher: salt, a small encrypted
//                   check value and the random name of the teacher's pack. No codes, no file names.
//   <random>.bin    one pack per teacher: the file list and file contents, AES-256-GCM encrypted
//                   with a key derived from the teacher's four-digit code (PBKDF2-SHA256).
// See scripts/TEACHERS.md. Node built-ins only.
import { createCipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const outDir = resolve(flag("--out") ?? join(here, "..", "public", "teachers-data"));
const iterations = Number(flag("--iterations") ?? 600000);
const configPath = args[0];

if (!configPath || args.includes("-h") || args.includes("--help")) {
  console.error("Usage: node scripts/build-teachers.mjs <teachers.json> [--out <dir>] [--iterations <n>]");
  process.exit(configPath ? 0 : 1);
}
if (!Number.isInteger(iterations) || iterations < 100000) fail("--iterations must be an integer of at least 100000");

const MIME = { ".pdf": "application/pdf", ".html": "text/html;charset=utf-8", ".htm": "text/html;charset=utf-8" };
const CHECK = "kcis-teachers-v1";
// English subject names when teachers.json gives no nameEn.
const SUBJECT_EN = {
  chinese: "Chinese",
  english: "English",
  math: "Mathematics",
  science: "Science",
  social: "Social Studies",
  foreign: "Foreign Teachers",
};

function fail(msg) {
  console.error(`build-teachers: ${msg}`);
  process.exit(1);
}

const encrypt = (key, plain) => {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  return Buffer.concat([iv, body]); // iv(12) | ciphertext | tag(16), as Web Crypto expects
};

const root = dirname(resolve(configPath));
let config;
try {
  config = JSON.parse(readFileSync(configPath, "utf8"));
} catch (e) {
  fail(`cannot read ${configPath}: ${e.message}`);
}
if (!Array.isArray(config.subjects)) fail("teachers.json needs a \"subjects\" array");

// Validate everything before touching the output folder.
const ids = new Set();
for (const s of config.subjects) {
  if (!s.id || !s.name) fail(`subject without id or name: ${JSON.stringify(s)}`);
  if (ids.has(`s:${s.id}`)) fail(`duplicate subject id ${s.id}`);
  ids.add(`s:${s.id}`);
  for (const t of s.teachers ?? []) {
    const where = `${s.name} / ${t.name ?? t.id}`;
    if (!t.id || !t.name) fail(`${where}: teacher needs id and name`);
    if (!/^[a-z0-9-]+$/.test(t.id)) fail(`${where}: id must be lowercase letters, digits and hyphens`);
    if (ids.has(`t:${t.id}`)) fail(`duplicate teacher id ${t.id}`);
    ids.add(`t:${t.id}`);
    if (!/^\d{4}$/.test(String(t.code ?? ""))) fail(`${where}: code must be four digits`);
    for (const f of t.files ?? []) {
      const p = join(root, t.dir ?? t.name, f.file);
      try {
        if (!statSync(p).isFile()) throw new Error("not a file");
      } catch {
        fail(`${where}: missing file ${p}`);
      }
    }
  }
}

mkdirSync(outDir, { recursive: true });
for (const name of readdirSync(outDir)) {
  if (name === "index.json" || name.endsWith(".bin")) rmSync(join(outDir, name));
}

const index = { v: 1, kdf: { name: "PBKDF2", hash: "SHA-256", iterations }, subjects: [] };
let teacherCount = 0;
let fileCount = 0;
for (const s of config.subjects) {
  const nameEn = s.nameEn || SUBJECT_EN[s.id];
  const subject = { id: s.id, name: s.name, ...(nameEn && { nameEn }), teachers: [] };
  for (const t of s.teachers ?? []) {
    const salt = randomBytes(16);
    const key = pbkdf2Sync(String(t.code), salt, iterations, 32, "sha256");
    const files = (t.files ?? []).map((f) => {
      const bytes = readFileSync(join(root, t.dir ?? t.name, f.file));
      const ext = extname(f.file).toLowerCase();
      return {
        meta: {
          title: f.title || basename(f.file, ext),
          ...(f.titleEn && { titleEn: f.titleEn }),
          name: basename(f.file),
          kind: f.kind || (ext === ".pdf" ? "pdf" : "html"),
          type: MIME[ext] ?? "application/octet-stream",
          size: bytes.length,
        },
        bytes,
      };
    });
    // Pack layout (before encryption): uint32 BE header length | header JSON | file bytes back to back.
    let offset = 0;
    const header = Buffer.from(
      JSON.stringify({ files: files.map(({ meta }) => ({ ...meta, offset: (offset += meta.size) - meta.size })) }),
    );
    const len = Buffer.alloc(4);
    len.writeUInt32BE(header.length);
    const pack = randomBytes(16).toString("hex") + ".bin";
    writeFileSync(join(outDir, pack), encrypt(key, Buffer.concat([len, header, ...files.map((f) => f.bytes)])));
    subject.teachers.push({
      id: t.id,
      name: t.name,
      ...(t.nameEn && { nameEn: t.nameEn }),
      salt: salt.toString("base64"),
      check: encrypt(key, Buffer.from(CHECK)).toString("base64"),
      pack,
    });
    teacherCount += 1;
    fileCount += files.length;
  }
  index.subjects.push(subject);
}
writeFileSync(join(outDir, "index.json"), JSON.stringify(index, null, 1) + "\n");
console.log(`build-teachers: ${index.subjects.length} subjects, ${teacherCount} teachers, ${fileCount} files -> ${outDir}`);
