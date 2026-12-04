import "./SharedHeader.css";

// Notice under the shared header: the site has moved to the school's Google Site. Both languages, because the home menu has no language switch.
// The Google Site build replaces SiteHeader, so this never shows there.
const GOOGLE_SITE = "https://sites.google.com/kcis.com.tw/xg-ai-tools";
export function MigrationNotice() {
  return (
    <aside className="kc-moved" aria-label="Site notice">
      <p>本網站目前已遷移至 <a href={GOOGLE_SITE} target="_blank" rel="noopener">秀岡校區 AI 工具站（Google Site）</a>，而這裡是建立在朱璽個人網站上的版本，所以請以 Google Site 為準。</p>
      <p lang="en">This site has moved to the <a href={GOOGLE_SITE} target="_blank" rel="noopener">Xiugang Campus AI Tools Site (Google Site)</a>. The version here is built on Kaine Zhu’s personal website, so please treat the Google Site as the official one.</p>
    </aside>
  );
}
