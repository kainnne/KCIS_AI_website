import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import type { Department, Level, Role, Tool, UserNeed } from "../src/lib/types";

// Test the production sources with Node's type stripping. Only the temporary
// module specifier changes, since Next resolves extensionless imports itself.
const lib = new URL("../src/lib/", import.meta.url);
const dir = mkdtempSync(join(tmpdir(), "navigator-scoring-"));
after(() => rmSync(dir, { recursive: true, force: true }));
copyFileSync(new URL("adaptive.ts", lib), join(dir, "adaptive.mts"));
writeFileSync(join(dir, "scoring.mts"), readFileSync(new URL("scoring.ts", lib), "utf8")
  .replace('from "./adaptive"', 'from "./adaptive.mts"'));
const { rankTools, scoreTool }: typeof import("../src/lib/scoring") =
  await import(pathToFileURL(join(dir, "scoring.mts")).href);
const adaptive: typeof import("../src/lib/adaptive") =
  await import(pathToFileURL(join(dir, "adaptive.mts")).href);
const readJson = (file: string) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const catalog: Tool[] = readJson("../src/data/tools.json").tools;
const need: UserNeed = {
  task: "video", role: "student", level: "middle", department: null,
  locale: "zh-TW", freeOnly: true, keywords: [], note: "",
};

function tool(id: string, changes: Partial<Tool> = {}): Tool {
  return {
    id, name: id, slug: id, categories: ["media_video"], tasks: ["video"],
    roles: ["student", "teacher", "admin"], levels: ["middle"], languages: ["zh-TW"],
    difficultyStars: 2, difficulty: "easy", freeStatus: "free", status: "active",
    shortDescription: { en: "", "zh-TW": "" }, privacyNotes: [], strengths: [],
    educationUrl: null, officialUrl: null, pageStatus: "draft", ...changes,
  };
}
function reviews(sentiment: NonNullable<Tool["reviews"]>["sentiment"], count: number) {
  return { sentiment, pros: [], cons: [], sources: Array.from({ length: count }, (_, i) => ({
    title: String(i), url: "https://example.org/" + i, kind: "review", date: null,
  })) };
}
function popularity(level: NonNullable<Tool["popularity"]>["level"]) {
  return { level, evidence: null, source: null };
}
const ids = (items: ReturnType<typeof rankTools>) => items.map((item) => item.id);

test("raw and normalized task ratings, legacy hits and explicit omissions", () => {
  const request = { ...need, task: "sound" };
  const fit = (changes: Partial<Tool>) => scoreTool(tool("t", changes), request).fit;
  assert.equal(fit({ tasks: ["sound"] }), 2);
  assert.equal(fit({ tasks: ["music"] }), 2);
  assert.equal(fit({ tasks: [], taskFit: { music: 3 } }), 3);
  assert.equal(fit({ taskFit: { sound: 1, music: 3 } }), 1);
  assert.equal(fit({ tasks: ["sound"], taskFit: {} }), 0);
  assert.deepEqual(rankTools([tool("t")], request), []);
  assert.deepEqual(rankTools([tool("t")], { ...need, task: null }), []);
  assert.deepEqual(rankTools([], need), []);
  assert.deepEqual(ids(rankTools([tool("only")], need)), ["only"]);
});

test("admin aliases resolve using adaptive, including direct department-specific ratings", () => {
  const groups = {
    admin_draft: ["procurement", "facility", "notice", "meeting_minutes", "schedule",
      "form_template", "onboarding_guide", "it_sop", "parent_comm"],
    research: ["data_report"], tutoring: ["account_faq"], summary: ["policy_summary"],
  };
  for (const [target, aliases] of Object.entries(groups)) {
    for (const task of aliases) {
      const result = rankTools([tool("alias", { tasks: [target] }), tool("irrelevant")],
        { ...need, role: "admin", level: null, task });
      assert.deepEqual(ids(result), ["alias"], task);
    }
  }
  assert.equal(scoreTool(tool("direct", { taskFit: { notice: 3 } }),
    { ...need, role: "admin", task: "notice" }).fit, 3);
});

test("profile signals favor role, stage, language, free access and ease within a tier", () => {
  const base = scoreTool(tool("t"), need);
  const variants: [string, Partial<Tool>][] = [
    ["role_match", { roles: [] }], ["level_match", { levels: [] }],
    ["language_match", { languages: [] }], ["free_ok", { freeStatus: "unknown" }],
  ];
  for (const [reason, changes] of variants) {
    const result = scoreTool(tool("t", changes), need);
    assert.ok(base.reasons.includes(reason));
    assert.ok(!result.reasons.includes(reason));
    assert.ok(base.score > result.score);
  }
  assert.ok(base.score > scoreTool(tool("t", { difficultyStars: 5 }), need).score);
  assert.ok(scoreTool(tool("t", { freeStatus: "unknown" }), need).reasons.includes("free_unknown"));
});

test("popularity and sourced reviews have small effects and missing data is neutral", () => {
  const score = (changes: Partial<Tool>) => scoreTool(tool("t", changes), need);
  const neutral = score({});
  for (const level of [1, 2, 3, 4, 5, null] as const) {
    const item = score({ popularity: popularity(level) });
    assert.equal(item.reasons.includes("popular"), level !== null && level >= 4);
    assert.ok(Math.abs(item.score - neutral.score) < 1);
  }
  for (const sentiment of ["mixed", "positive", "negative", null] as const) {
    for (const count of [0, 1, 2]) {
      const item = score({ reviews: reviews(sentiment, count) });
      const positive = sentiment === "positive" && count >= 2;
      assert.equal(item.reasons.includes("well_reviewed"), positive);
      if (positive) assert.ok(item.score > neutral.score);
      else if (sentiment === "negative" && count > 0) assert.ok(item.score < neutral.score);
      else assert.equal(item.score, neutral.score);
    }
  }
  const popular = { popularity: popularity(5), reviews: reviews("positive", 2) };
  const best = tool("specialist", { taskFit: { video: 3 }, roles: [], levels: [], languages: [],
    difficultyStars: 5, freeStatus: "unknown", popularity: popularity(1), reviews: reviews("negative", 2) });
  const result = rankTools([tool("unrelated", { ...popular, tasks: [] }), tool("runner", popular), best], { ...need, role: "teacher" });
  assert.equal(result[0].id, "specialist");
  assert.ok(result[0].reasons.includes("task_best"));
  assert.ok(!ids(result).includes("unrelated"));
  assert.ok(!score({}).reasons.includes("task_best"));
});

test("tool identifiers confer no specialist or generalist score adjustment", () => {
  for (const task of ["music", "video", "image", "coding", "interest_explore", "other"]) {
    const request = { ...need, task };
    const rating = (id: string) => scoreTool(tool(id, { taskFit: { [task]: 2 } }), request);
    for (const id of ["suno", "runway", "recraft", "cursor", "padlet", "chatgpt", "kuse"]) {
      assert.deepEqual(rating(id), rating("new-tool"));
    }
  }
});

test("cutoffs stop at a sudden drop or a cumulative gap from the leader", () => {
  const top = tool("top");
  const far = tool("far", { roles: [], levels: [] });
  assert.deepEqual(ids(rankTools([far, top], { ...need, role: "teacher" })), ["top"]);
  const near = tool("near", { roles: [] });
  const distant = tool("distant", { roles: [], levels: [], languages: [], categories: ["other"] });
  assert.deepEqual(ids(rankTools([distant, near, far, top], { ...need, role: "teacher" })), ["top", "near", "far"]);
});

test("partial matches can supply a second option without filling a long or distant tail", () => {
  const weak = (id: string) => tool(id, { taskFit: { video: 1 } });
  const partials = [weak("w1"), weak("w2"), weak("w3")];
  assert.deepEqual(ids(rankTools(partials, need)), ["w1", "w2"]);
  assert.deepEqual(ids(rankTools([weak("w1")], need)), ["w1"]);
  assert.deepEqual(ids(rankTools([tool("s1"), ...partials], need)), ["s1", "w1"]);
  assert.deepEqual(ids(rankTools([tool("s1"), ...partials, tool("s2")], need)), ["s1", "s2"]);
  assert.deepEqual(ids(rankTools([tool("best", { taskFit: { video: 3 } }), ...partials], need)), ["best"]);
});

test("student age eligibility uses the whole stage, including both boundaries", () => {
  for (const [level, min, max] of [
    ["elementary", 6, 12], ["middle", 13, 15], ["high", 16, 18],
  ] as const) {
    for (const minAge of [null, min, min + 1, max, max + 1]) {
      const result = rankTools([tool("t", { minAge, levels: [level] })], { ...need, level });
      assert.equal(result.length, minAge === max + 1 ? 0 : 1);
      if (result.length) assert.equal(result[0].reasons.includes("age_check"), minAge !== null && minAge > min);
    }
  }
  const restricted = tool("t", { minAge: 21, levels: ["middle", "university"] });
  assert.ok(rankTools([restricted], { ...need, level: "university" })[0].reasons.includes("age_check"));
  for (const role of ["teacher", "admin"] as const) {
    assert.ok(!rankTools([restricted], { ...need, role })[0].reasons.includes("age_check"));
  }
});

test("deprecated and paid-only exclusions apply before ranking and pinning", () => {
  const paid = tool("paid", { freeStatus: "paid", priorityCore: true });
  const dead = tool("dead", { status: "deprecated", priorityCore: true });
  for (const task of ["video", "lesson_plan", "other"]) {
    const candidates = [paid, dead].map((t) => ({ ...t, tasks: [task] }));
    assert.deepEqual(rankTools(candidates, { ...need, task }), []);
    assert.deepEqual(ids(rankTools(candidates, { ...need, task, freeOnly: false })), ["paid"]);
  }
});

test("partner pin requires teaching fit, compatible profile and a near-leading score", () => {
  const request: UserNeed = { ...need, task: "lesson_plan", role: "teacher" };
  function pair(changes: Partial<Tool> = {}, ask = request) {
    const base = { tasks: [ask.task!], roles: ["teacher", "admin"] as Tool["roles"], levels: ["middle"] as Level[] };
    return rankTools([tool("a", base), tool("z", { ...base, priorityCore: true, ...changes })], ask);
  }
  const pinned = pair({ languages: [] });
  assert.deepEqual(ids(pinned), ["z", "a"]);
  assert.equal(pinned[0].pinnedCore, true);
  assert.equal(pinned[0].reasons[0], "core_partner");
  assert.ok(pinned[0].score < pinned[1].score);
  for (const result of [
    pair({ roles: [] }), pair({ levels: [] }), pair({ taskFit: { lesson_plan: 1 } }),
    pair({ languages: [], freeStatus: "unknown" }),
    ...["video", "music", "coding", "simulation", "other", "poster"].map(task => pair({}, { ...request, task })),
  ]) {
    assert.deepEqual(ids(result), ["a", "z"]);
    assert.ok(result.every(item => !item.pinnedCore && !item.reasons.includes("core_partner")));
  }
  assert.ok(pair({ levels: ["elementary"] }, { ...request, level: "kindergarten" })[0].pinnedCore);
  assert.ok(pair({}, { ...request, role: "admin", level: null, task: "procurement" })[0].pinnedCore);
});

test("category and result caps, deduplication and the Navigator's optional limit", () => {
  const candidates = Array.from({ length: 9 }, (_, i) => tool(String(i), {
    categories: [i < 5 ? "video" : "studio", "shared"],
  }));
  const tools = [candidates[0], ...candidates];
  assert.deepEqual(ids(rankTools(tools, need, 99)), ["0", "1", "2", "5", "6", "7"]);
  assert.deepEqual(ids(rankTools(tools, need, 2)), ["0", "1"]);
  assert.deepEqual(ids(rankTools(tools.slice(0, 6), need)), ["0", "1", "2"]);
});

test("other uses general-purpose tools and caps the list at four", () => {
  const general = tool("legacy", { categories: ["generative_text"], tasks: ["writing", "summary"] });
  const candidates = [general, tool("chatgpt"), tool("narrow", { categories: ["generative_text"] }),
    ...Array.from({ length: 5 }, (_, i) => tool("explicit" + i, {
      taskFit: { other: 2 }, categories: ["general" + i],
    }))];
  const request = { ...need, task: "other" };
  assert.deepEqual(ids(rankTools([general, tool("specialist")], request)), ["legacy"]);
  const result = rankTools(candidates, request, 99);
  assert.equal(result.length, 4);
  assert.ok(!ids(result).includes("chatgpt") && !ids(result).includes("narrow"));
});

test("catalog matrix covers every navigator role, stage or office, and offered task", () => {
  const histogram = Array<number>(7).fill(0);
  const unmapped = new Set<string>();
  const extraCodes = ["task_best", "age_check", "popular", "well_reviewed"];
  const codes = ["zh-TW", "en"].map(locale =>
    new Set([...Object.keys(readJson("../src/locales/" + locale + ".json").reasonCodes), ...extraCodes]));
  function check(role: Role, level: Level | null, department: Department | null) {
    const tasks = adaptive.tasksForProfile(role, adaptive.getComplexity(role, level), department);
    for (const task of tasks) {
      const request = { ...need, role, level, department, task };
      const result = rankTools(catalog, request);
      const context = JSON.stringify(request);
      assert.ok(result.length <= (task === "other" ? 4 : 6), context);
      assert.equal(new Set(ids(result)).size, result.length, context);
      const normalized = adaptive.normalizeTaskForScoring(task);
      const fits = (t: Tool) => t.taskFit
        ? t.taskFit[task] ?? (normalized && t.taskFit[normalized])
        : t.tasks.includes(task) || (normalized && t.tasks.includes(normalized));
      if (task !== "other" && !catalog.some(fits)) unmapped.add(task);
      const counts = new Map<string, number>();
      for (const item of result) {
        assert.ok(task === "other" || fits(item.tool), context);
        assert.ok(item.tool.status !== "deprecated" && item.freeStatus !== "paid", context);
        assert.ok(item.reasons.every(code => codes.every(locale => locale.has(code))), context);
        assert.ok(!("lowRelevance" in item), context);
        const category = item.tool.categories[0];
        counts.set(category, (counts.get(category) ?? 0) + 1);
        assert.ok(counts.get(category)! <= 3, context);
      }
      histogram[result.length]++;
    }
  }
  for (const role of ["teacher", "student"] as const) {
    for (const level of adaptive.levelsForRole(role)) check(role, level, null);
  }
  for (const dept of adaptive.ADMIN_DEPARTMENTS) check("admin", null, dept);
  console.log("Catalog matrix (zh-TW, freeOnly), counts for 0–6 results:", histogram.join(", "));
  console.log("Cases:", histogram.reduce((a, b) => a + b), "Unmapped tasks:", [...unmapped].join(", ") || "none");
});

test("students never see tools outside their stage or not cleared for students", () => {
  assert.equal(rankTools([tool("t", { levels: ["high"] })], need).length, 0);
  assert.equal(rankTools([tool("t", { roles: ["teacher"] })], need).length, 0);
  assert.equal(rankTools([tool("t", { levels: ["high"] })], { ...need, role: "teacher" }).length, 1);
});
