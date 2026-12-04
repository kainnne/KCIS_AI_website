"use client";
// /teachers/: subject cards → teacher cards → four-digit code → that teacher's files.
// Data is built by scripts/build-teachers.mjs (see scripts/TEACHERS.md); everything except
// subject and teacher names arrives encrypted and is opened here with Web Crypto.
// Language follows the site-wide switch (I18nProvider: ?lang=, localStorage kcis-ui-locale).
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { useI18n } from "@/lib/i18n";
import { SketchbookBackground } from "./SketchbookBackground";
import styles from "./TeachersPortal.module.css";

type TeacherEntry = { id: string; name: string; nameEn?: string; salt: string; check: string; pack: string };
type Subject = { id: string; name: string; nameEn?: string; teachers: TeacherEntry[] };
type Index = { v: number; kdf: { name: "PBKDF2"; hash: string; iterations: number }; subjects: Subject[] };
type FileMeta = { title: string; titleEn?: string; name: string; kind: string; type: string; size: number; offset: number };
type OpenFile = FileMeta & { url: string };

const BASE = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/teachers-data/`;
const CHECK = "kcis-teachers-v1";
const keyName = (id: string) => `kcis-teachers:${id}`;
// Same card variants as the AI Tools home (globals.css .kc-feature-*); dark glass appears at most twice.
const VARIANTS = ["light", "purple", "dark", "mint", "light", "purple"] as const;

const TEXT = {
  zh: {
    title: "教師專區", where: "位置", all: "全部科目", empty: "目前沒有資料", loading: "載入中…",
    codeLabel: "四位數安全碼", prompt: "請輸入四位數安全碼", busy: "確認中…",
    wrong: "安全碼不正確，請再試一次。", error: "檔案暫時打不開，請稍後再試。",
    confirm: "確認", open: "開啟", download: "下載", lock: "重新上鎖", pdf: "PDF", html: "網頁", lang: "語言",
  },
  en: {
    title: "For Teachers", where: "Location", all: "All subjects", empty: "Nothing here yet", loading: "Loading…",
    codeLabel: "Four-digit code", prompt: "Enter your four-digit code", busy: "Checking…",
    wrong: "That code isn’t right. Please try again.", error: "The files can’t be opened right now. Please try again later.",
    confirm: "Confirm", open: "Open", download: "Download", lock: "Lock again", pdf: "PDF", html: "Web page", lang: "Language",
  },
};
type Text = (typeof TEXT)["zh"];

// Line icons in the home page's stroke style, one per subject.
const ICONS: Record<string, ReactNode> = {
  chinese: <><path d="M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5Z" /><path d="M12 6.5v13" /></>,
  english: <><path d="M4 5.5h11a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H9l-4 3v-3H4A1.5 1.5 0 0 1 2.5 13V7A1.5 1.5 0 0 1 4 5.5Z" /><path d="M19 9h1a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 20 18h-1v2.5L15.5 18H12" /></>,
  math: <><path d="M5 8h6M8 5v6M14 8h6M5.5 15.5l5 5M10.5 15.5l-5 5M14 17h6M14 20h6" /></>,
  science: <><path d="M9.5 3.5h5M10.5 3.5v6L5 18.5A1.5 1.5 0 0 0 6.3 20.5h11.4a1.5 1.5 0 0 0 1.3-2L13.5 9.5v-6" /><path d="M7.5 14.5h9" /></>,
  social: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.5 5.2 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.2-3.5-8.5S9.6 5.9 12 3.5Z" /></>,
  foreign: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.6-3.6 3.2-6 6.5-6s5.9 2.4 6.5 6" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18.5 14.5c1.7.9 2.8 2.9 3 5.5" /></>,
};
const DEFAULT_ICON = <><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>;

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toB64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const decrypt = (key: CryptoKey, data: Uint8Array) =>
  crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12) }, key, data.slice(12));

async function deriveKey(code: string, t: TeacherEntry, kdf: Index["kdf"]) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: kdf.hash, salt: b64(t.salt), iterations: kdf.iterations },
    base,
    { name: "AES-GCM", length: 256 },
    true,
    ["decrypt"],
  );
}

async function checkKey(key: CryptoKey, t: TeacherEntry) {
  try {
    return new TextDecoder().decode(await decrypt(key, b64(t.check))) === CHECK;
  } catch {
    return false;
  }
}

async function openPack(key: CryptoKey, t: TeacherEntry): Promise<OpenFile[]> {
  const res = await fetch(BASE + t.pack, { cache: "no-cache" });
  if (!res.ok) throw new Error(`pack ${res.status}`);
  const plain = new Uint8Array(await decrypt(key, new Uint8Array(await res.arrayBuffer())));
  const len = new DataView(plain.buffer).getUint32(0);
  const { files } = JSON.parse(new TextDecoder().decode(plain.subarray(4, 4 + len))) as { files: FileMeta[] };
  const start = 4 + len;
  return files.map((f) => ({
    ...f,
    url: URL.createObjectURL(new Blob([plain.slice(start + f.offset, start + f.offset + f.size)], { type: f.type })),
  }));
}

function readRoute(): [string?, string?] {
  const [s, t] = decodeURIComponent(window.location.hash.replace(/^#\/?/, "")).split("/");
  return [s || undefined, t || undefined];
}
const go = (...parts: string[]) => {
  window.location.hash = parts.length ? "/" + parts.join("/") : "";
};

// Material reflection that follows the pointer (design rules: not a glow).
const track = (e: ReactPointerEvent<HTMLElement>) => {
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty("--mx", `${e.clientX - r.left}px`);
  e.currentTarget.style.setProperty("--my", `${e.clientY - r.top}px`);
};

const EASE = [0.16, 1, 0.3, 1] as const;

function Card({ label, lang, variant, icon, onClick, i }: { label: string; lang?: string; variant: string; icon?: ReactNode; onClick: () => void; i: number }) {
  const reduce = useReducedMotion();
  return (
    <motion.button
      type="button"
      lang={lang}
      className={`kc-feature-card kc-feature-${variant} ${styles.card} ${icon ? "" : styles.nameOnly}`}
      initial={reduce ? false : { opacity: 0, y: 36, rotateX: 9 }}
      animate={{ opacity: 1, y: 0, rotateX: 0 }}
      transition={{ duration: 1, ease: EASE, delay: i * 0.07 }}
      whileHover={reduce ? undefined : { y: -4 }}
      whileTap={reduce ? undefined : { scale: 0.985 }}
      onClick={onClick}
      onPointerMove={track}
    >
      <span className="kc-feature-spot" aria-hidden />
      {icon && (
        <span className={`kc-feature-monogram ${styles.icon}`} aria-hidden>
          <svg viewBox="0 0 24 24">{icon}</svg>
        </span>
      )}
      <strong className={styles.cardLabel}>{label}</strong>
      <span className={styles.arrow} aria-hidden>
        <svg viewBox="0 0 24 24"><path d="M7 17 17 7M9 7h8v8" /></svg>
      </span>
    </motion.button>
  );
}

function LanguageSwitch({ en, onToggle, label }: { en: boolean; onToggle: () => void; label: string }) {
  return (
    <button type="button" className={styles.langSwitch} data-en={en || undefined} onClick={onToggle} aria-label={label}>
      <span className={styles.langThumb} aria-hidden />
      <span className={en ? "" : styles.langOn}>中文</span>
      <span className={en ? styles.langOn : ""} lang="en">EN</span>
    </button>
  );
}

export function TeachersPortal() {
  const { locale, toggleLocale } = useI18n();
  const en = locale === "en";
  const tx = TEXT[en ? "en" : "zh"];
  const [index, setIndex] = useState<Index | null>(null);
  const [failed, setFailed] = useState(false);
  const [route, setRoute] = useState<[string?, string?]>([]);
  const [opened, setOpened] = useState<Record<string, OpenFile[]>>({});

  useEffect(() => {
    fetch(BASE + "index.json", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(setIndex)
      .catch(() => setFailed(true));
    const sync = () => setRoute(readRoute());
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  useEffect(() => {
    document.title = tx.title;
  }, [tx.title]);

  const subject = index?.subjects.find((s) => s.id === route[0]);
  const teacher = subject?.teachers.find((t) => t.id === route[1]);
  const named = (x: { name: string; nameEn?: string }) => (en && x.nameEn ? x.nameEn : x.name);
  const nameLang = (x: { nameEn?: string }) => (en && x.nameEn ? "en" : "zh-Hant");

  const unlocked = useCallback((id: string, files: OpenFile[]) => setOpened((o) => ({ ...o, [id]: files })), []);
  const lock = (id: string) => {
    sessionStorage.removeItem(keyName(id));
    opened[id]?.forEach((f) => URL.revokeObjectURL(f.url));
    setOpened((o) => {
      const rest = { ...o };
      delete rest[id];
      return rest;
    });
  };

  let view: ReactNode;
  if (failed) view = <p className={styles.empty}>{tx.empty}</p>;
  else if (!index) view = <p className={styles.empty} aria-busy="true">{tx.loading}</p>;
  else if (teacher && subject)
    view = opened[teacher.id] ? (
      <FileList label={named(teacher)} files={opened[teacher.id]} onLock={() => lock(teacher.id)} tx={tx} en={en} />
    ) : (
      <CodeGate teacher={teacher} label={named(teacher)} kdf={index.kdf} onOpen={unlocked} tx={tx} />
    );
  else if (subject)
    view = subject.teachers.length ? (
      <div className={`${styles.grid} ${styles.teacherGrid}`}>
        {subject.teachers.map((t, i) => (
          <Card key={t.id} i={i} label={named(t)} lang={nameLang(t)} variant={VARIANTS[i % VARIANTS.length]} onClick={() => go(subject.id, t.id)} />
        ))}
      </div>
    ) : (
      <p className={styles.empty}>{tx.empty}</p>
    );
  else
    view = (
      <div className={styles.grid}>
        {index.subjects.map((s, i) => (
          <Card key={s.id} i={i} label={named(s)} lang={nameLang(s)} icon={ICONS[s.id] ?? DEFAULT_ICON} variant={VARIANTS[i % VARIANTS.length]} onClick={() => go(s.id)} />
        ))}
      </div>
    );

  return (
    <div className="kc-shell">
      <SketchbookBackground quiet={Boolean(subject)} />
      <div className={styles.page}>
        <header className={styles.top}>
          <img className={styles.logo} src={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/brand/kangchiao-logo.png`} alt="KCIS" width={176} height={32} />
          <LanguageSwitch en={en} onToggle={toggleLocale} label={tx.lang} />
          {subject && (
            <nav className={styles.crumbs} aria-label={tx.where}>
              <button type="button" className={styles.crumb} onClick={() => go()}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
                {tx.all}
              </button>
              {teacher ? (
                <button type="button" className={styles.crumb} onClick={() => go(subject.id)}>{named(subject)}</button>
              ) : (
                <span className={`${styles.crumb} ${styles.here}`} aria-current="page">{named(subject)}</span>
              )}
              {teacher && <span className={`${styles.crumb} ${styles.here}`} aria-current="page">{named(teacher)}</span>}
            </nav>
          )}
        </header>
        <main className={styles.main} key={route.join("/")}>
          {view}
        </main>
      </div>
    </div>
  );
}

function CodeGate({ teacher, label, kdf, onOpen, tx }: { teacher: TeacherEntry; label: string; kdf: Index["kdf"]; onOpen: (id: string, f: OpenFile[]) => void; tx: Text }) {
  const [code, setCode] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "wrong" | "error">("idle");
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const finish = useCallback(
    async (key: CryptoKey) => {
      try {
        onOpen(teacher.id, await openPack(key, teacher));
      } catch {
        setState("error");
      }
    },
    [onOpen, teacher],
  );

  // Already unlocked in this tab: reuse the key until the tab is closed.
  useEffect(() => {
    const saved = sessionStorage.getItem(keyName(teacher.id));
    if (!saved) {
      input.current?.focus();
      return;
    }
    setState("busy");
    crypto.subtle
      .importKey("raw", b64(saved), "AES-GCM", false, ["decrypt"])
      .then(async (key) => ((await checkKey(key, teacher)) ? finish(key) : Promise.reject()))
      .catch(() => {
        sessionStorage.removeItem(keyName(teacher.id));
        setState("idle");
      });
  }, [teacher, finish]);

  // Keep the field ready for another try after a wrong code.
  useEffect(() => {
    if (state === "wrong") input.current?.focus();
  }, [state]);

  const submit = async (value: string) => {
    if (!/^\d{4}$/.test(value) || state === "busy") return;
    setState("busy");
    const key = await deriveKey(value, teacher, kdf);
    if (!(await checkKey(key, teacher))) {
      setState("wrong");
      setCode("");
      return;
    }
    sessionStorage.setItem(keyName(teacher.id), toB64(await crypto.subtle.exportKey("raw", key)));
    await finish(key);
  };

  const message = state === "busy" ? tx.busy : state === "wrong" ? tx.wrong : state === "error" ? tx.error : tx.prompt;

  return (
    <form
      className={styles.gate}
      onSubmit={(e) => {
        e.preventDefault();
        submit(code);
      }}
    >
      <p className={styles.gateName}>{label}</p>
      <label className={styles.slots} data-state={state}>
        <span className={styles.srOnly}>{tx.codeLabel}</span>
        <input
          ref={input}
          className={styles.codeInput}
          value={code}
          inputMode="numeric"
          autoComplete="off"
          pattern="\d{4}"
          maxLength={4}
          readOnly={state === "busy"}
          aria-describedby="code-status"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => {
            const v = e.target.value.replace(/\D/g, "").slice(0, 4);
            setCode(v);
            if (state === "wrong" || state === "error") setState("idle");
            if (v.length === 4) submit(v);
          }}
        />
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={styles.slot} data-filled={i < code.length || undefined} data-active={(focused && i === Math.min(code.length, 3)) || undefined}>
            {i < code.length ? "•" : ""}
          </span>
        ))}
      </label>
      <p id="code-status" className={styles.status} data-state={state} role="status" aria-live="polite">{message}</p>
      <button type="submit" className={styles.primary} disabled={code.length !== 4 || state === "busy"}>{tx.confirm}</button>
    </form>
  );
}

function FileList({ label, files, onLock, tx, en }: { label: string; files: OpenFile[]; onLock: () => void; tx: Text; en: boolean }) {
  return (
    <section className={styles.files} aria-label={label}>
      {files.length === 0 && <p className={styles.empty}>{tx.empty}</p>}
      {files.map((f, i) => (
        <article key={f.name} className={styles.file} style={{ animationDelay: `${i * 70}ms` }}>
          <span className={styles.kind} data-kind={f.kind}>{f.kind === "pdf" ? tx.pdf : tx.html}</span>
          <h2 className={styles.fileTitle} lang={en && f.titleEn ? "en" : "zh-Hant"}>{en && f.titleEn ? f.titleEn : f.title}</h2>
          <div className={styles.actions}>
            <a className={styles.primary} href={f.url} target="_blank" rel="noopener">{tx.open}</a>
            <a className={styles.secondary} href={f.url} download={f.name}>{tx.download}</a>
          </div>
        </article>
      ))}
      <button type="button" className={styles.lock} onClick={onLock}>{tx.lock}</button>
    </section>
  );
}
