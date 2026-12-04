import catalog from "@/data/tools.json";
import type { Tool } from "./types";

export function getTools(): Tool[] {
  return (catalog.tools as unknown as Tool[]).filter((t) => t.status !== "deprecated");
}

export function getAllToolsIncludingDeprecated(): Tool[] {
  return catalog.tools as unknown as Tool[];
}

export function getToolBySlug(slug: string): Tool | undefined {
  return (catalog.tools as unknown as Tool[]).find((t) => t.slug === slug || t.id === slug);
}

/** Date the tool list was last checked; shown on the results page. */
export const TOOLS_CHECKED_AT: string = catalog.generatedAt;
