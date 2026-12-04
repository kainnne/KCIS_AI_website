import type { RankedTool, Tool, UserNeed } from "./types";
import {
  isSpecializedCreativeTask,
  normalizeTaskForScoring,
} from "./adaptive";

// One fit tier outweighs even a perfect profile and the strongest catalog signals.
const FIT_POINTS = 16;
const MIN_STRONG_FIT = 2;
const MAX_RESULTS = 6;
const OTHER_LIMIT = 4; // No specific task to distinguish a longer list.
const CATEGORY_LIMIT = 3; // Reserve room for other approaches in a six-tool list.
const WEAK_FILL_LIMIT = 2; // A partial match can supply a second option.
const MAX_LEADER_GAP = 9; // Losing both role (5) and level (4) uses the whole margin.
const MAX_STEP_GAP = 6; // Stop at a cliff larger than a role match plus ease of use.
const MAX_WEAK_GAP = FIT_POINTS + 2; // Allow one tier down with a comparable profile.
const MAX_PIN_GAP = 2; // A partnership can bridge a language bonus, not a role mismatch.

const CORE_TEACHING_TASKS = new Set([
  "lesson_plan", "worksheet", "quiz", "presentation", "research", "summary",
  "translate", "admin_draft", "tutoring", "feedback",
]);

// Legacy general-purpose assistants cover multiple kinds of text work.
const GENERAL_TASKS = new Set([
  "writing", "summary", "translate", "research", "brainstorm", "lesson_plan", "admin_draft",
]);

function taskFit(tool: Tool, raw: string | null): number {
  if (!raw) return 0;
  const fit = (task: string) => {
    if (!tool.taskFit) return tool.tasks.includes(task) ? 2 : 0;
    const value = tool.taskFit[task];
    return typeof value === "number" ? value : 0;
  };
  // A specific rating (e.g. procurement) takes precedence over its broader alias.
  const direct = fit(raw);
  if (direct) return direct;
  if (raw === "other") {
    if (tool.categories[0] !== "generative_text") return 0;
    const broadTasks = [...GENERAL_TASKS].filter((task) => fit(task) >= MIN_STRONG_FIT);
    return broadTasks.length >= 2 ? 2 : 0;
  }
  const normalized = normalizeTaskForScoring(raw);
  return normalized && normalized !== raw ? fit(normalized) : 0;
}

const STUDENT_AGES = {
  elementary: [6, 12], middle: [13, 15], high: [16, 18], university: [18, Infinity],
} as const;

export function scoreTool(tool: Tool, need: UserNeed) {
  const fit = taskFit(tool, need.task);
  const ages = need.role === "student" && need.level && need.level !== "kindergarten"
    ? STUDENT_AGES[need.level] : undefined;
  // Students and office staff only see tools tagged for them, whatever the score.
  const notForRole = (need.role === "student" || need.role === "admin") && !tool.roles.includes(need.role);
  const wrongLevel = need.role === "student" && !!need.level && tool.levels.length > 0
    && !tool.levels.includes(need.level);
  if (!fit || notForRole || wrongLevel || tool.status === "deprecated" || (need.freeOnly && tool.freeStatus === "paid")
      || (ages && tool.minAge != null && tool.minAge > ages[1])) {
    return { score: -Infinity, fit, reasons: [] as string[] };
  }

  let score = fit * FIT_POINTS;
  const reasons: string[] = [];
  if (ages && tool.minAge != null && tool.minAge > ages[0]) reasons.push("age_check");
  if (fit === 3) reasons.push("task_best");
  else if (need.task !== "other") reasons.push("task_match");

  // The existing catalog uses teacher tags for many school-office tools.
  if (need.role && (tool.roles.includes(need.role)
      || (need.role === "admin" && tool.roles.includes("teacher")))) {
    score += 5;
    reasons.push("role_match");
  }
  if (need.role !== "admin" && need.level && (tool.levels.includes(need.level)
      || (need.level === "kindergarten" && tool.levels.includes("elementary")))) {
    score += 4;
    reasons.push("level_match");
  }
  if (tool.languages.includes(need.locale)) {
    score += 2;
    reasons.push("language_match");
  }
  if (tool.freeStatus === "free" || tool.freeStatus === "freemium") {
    score += need.freeOnly ? 2 : 1;
    reasons.push("free_ok");
  } else if (need.freeOnly && tool.freeStatus === "unknown") {
    reasons.push("free_unknown");
  }
  score += (5 - tool.difficultyStars) / 4;

  const popularity = tool.popularity?.level;
  if (popularity != null) {
    score += (popularity - 3) / 8;
    if (popularity >= 4) reasons.push("popular");
  }
  const reviews = tool.reviews;
  if (reviews?.sentiment === "positive" && reviews.sources.length >= 2) {
    score += 0.25;
    reasons.push("well_reviewed");
  } else if (reviews?.sentiment === "negative" && reviews.sources.length > 0) {
    score -= 0.25;
  }
  return { score, fit, reasons };
}

export function isCoreCapable(tool: Tool, need: UserNeed, reasons: string[]): boolean {
  const task = normalizeTaskForScoring(need.task);
  return !!tool.priorityCore && tool.status !== "deprecated"
    && !(need.freeOnly && tool.freeStatus === "paid")
    && reasons.includes("role_match")
    && (need.role === "admin" || reasons.includes("level_match"))
    && !!task && CORE_TEACHING_TASKS.has(task) && !isSpecializedCreativeTask(need.task)
    && taskFit(tool, need.task) >= MIN_STRONG_FIT;
}

export function rankTools(tools: Tool[], need: UserNeed, topK = MAX_RESULTS): RankedTool[] {
  const limit = Math.min(Math.floor(topK), need.task === "other" ? OTHER_LIMIT : MAX_RESULTS);
  if (!(limit > 0)) return [];
  const candidates = tools.map((tool) => ({ tool, ...scoreTool(tool, need) }))
    .filter((item) => Number.isFinite(item.score))
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
  if (!candidates.length) return [];

  const { score: best, fit: bestFit } = candidates[0];
  const core = candidates.find((item) => best - item.score <= MAX_PIN_GAP
    && isCoreCapable(item.tool, need, item.reasons));
  if (core) {
    candidates.splice(candidates.indexOf(core), 1);
    candidates.unshift(core);
  }

  const ranked: RankedTool[] = [];
  const seen = new Set<string>();
  const categoryCounts = new Map<string, number>();
  let previous = best;
  for (const { tool, fit, score, reasons } of candidates) {
    if (seen.has(tool.id)) continue;
    if (fit < MIN_STRONG_FIT && ranked.length >= WEAK_FILL_LIMIT) break;
    if (fit < MIN_STRONG_FIT && bestFit > fit) {
      if (best - score > MAX_WEAK_GAP) break;
    } else if (best - score > MAX_LEADER_GAP || previous - score > MAX_STEP_GAP) {
      break;
    }
    const category = tool.categories[0];
    if (category) {
      const count = categoryCounts.get(category) ?? 0;
      if (count >= CATEGORY_LIMIT) continue;
      categoryCounts.set(category, count + 1);
    }
    const pinnedCore = tool === core?.tool;
    ranked.push({
      id: tool.id, name: tool.name, tool, score, pinnedCore,
      reasons: pinnedCore ? ["core_partner", ...reasons] : reasons,
      difficultyStars: tool.difficultyStars, freeStatus: tool.freeStatus, officialUrl: tool.officialUrl,
    });
    seen.add(tool.id);
    previous = score;
    if (ranked.length >= limit) break;
  }
  return ranked;
}

export function difficultyLabel(stars: number, locale: "zh-TW" | "en"): string {
  if (locale === "zh-TW") {
    if (stars <= 1) return "很好學，幾乎一看就會";
    if (stars === 2) return "好學，稍看一下就會";
    if (stars === 3) return "普通，要花一點時間熟悉";
    if (stars === 4) return "要學一下，有學習曲線";
    return "比較進階，建議有人帶";
  }
  if (stars <= 1) return "Very easy to learn";
  if (stars === 2) return "Easy to pick up";
  if (stars === 3) return "Takes a little practice";
  if (stars === 4) return "Steeper learning curve";
  return "Advanced — better with guidance";
}

export function formatStars(stars: number): string {
  const n = Math.min(5, Math.max(1, Math.round(stars)));
  return "★".repeat(n) + "☆".repeat(5 - n);
}
