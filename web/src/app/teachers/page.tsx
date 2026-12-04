import type { Metadata } from "next";
import { TeachersPortal } from "@/components/TeachersPortal";

// Unlisted: no link from the home page or any menu, and kept out of search engines.
export const metadata: Metadata = {
  title: "教師專區",
  robots: { index: false, follow: false, nocache: true },
};

export default function TeachersPage() {
  return <TeachersPortal />;
}
