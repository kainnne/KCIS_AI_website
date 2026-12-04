# 教師專區 `/teachers/`

不公開的頁面：首頁與任何選單都沒有連結，頁面帶 `noindex`。流程是「科目字卡 → 老師字卡 → 四位數安全碼 → 該老師的檔案（開啟／下載）」。

- 前端：`src/app/teachers/page.tsx`、`src/components/TeachersPortal.tsx`、`TeachersPortal.module.css`
- 建置腳本：`scripts/build-teachers.mjs`（只用 Node 內建模組）
- 產出：`public/teachers-data/`（只有密文，這個資料夾要 commit，GitHub Actions 建置時沒有明文檔）

**明文檔與安全碼不進這個公開 repo。** 設定檔 `teachers.json` 和檔案放在 repo 外（維護者電腦上的私人資料夾）。

## 產生加密檔

```bash
cd web
node scripts/build-teachers.mjs "/path/to/發布/teachers.json"
# 選項：--out <資料夾>（預設 public/teachers-data）、--iterations <次數>（預設 600000）
npm run build
```

腳本先檢查每個檔案都存在、安全碼是四位數字、id 不重複，有錯就停下，不動輸出資料夾。通過後清掉舊的 `index.json` 和 `*.bin` 再重寫。每次重新產生，鹽值、檔名和密文都會換掉，所以 git diff 會整批變動，這是正常的。

輸出內容：

- `index.json`：科目、老師 id 與名字，以及每位老師的鹽值、一小段加密的驗證值、加密包的隨機檔名。沒有安全碼，也沒有檔名或檔案標題。
- `<32 位隨機十六進位>.bin`：每位老師一個加密包，裡面是檔案清單（標題、原始檔名、類型）和檔案內容。金鑰由安全碼以 PBKDF2-SHA256（600,000 次）導出，AES-256-GCM 加密。

## teachers.json 格式

```json
{ "subjects": [
  { "id": "chinese", "name": "國文科", "nameEn": "Chinese", "teachers": [
    { "id": "teacher-a", "name": "王老師", "nameEn": "Teacher Wang", "code": "<四位數>", "dir": "王老師",
      "files": [
        { "file": "報告.pdf", "title": "AI 協助建議（2026/12/04）", "titleEn": "AI Support Suggestions (2026/12/04)", "kind": "pdf" },
        { "file": "工具_改良版.html", "title": "工具 改良版", "kind": "html" } ] } ] },
  { "id": "english", "name": "英文科", "teachers": [] } ] }
```

- 英文（都可省略）：科目 `nameEn` 沒給時，`chinese`／`english`／`math`／`science`／`social`／`foreign` 會自動用 Chinese、English、Mathematics、Science、Social Studies、Foreign Teachers，其他 id 顯示中文；老師 `nameEn`、檔案 `titleEn` 沒給時顯示中文。
- 科目和老師依檔案裡的順序顯示。科目卡的線條 icon 依科目 id 決定（`TeachersPortal.tsx` 的 `ICONS`），新科目沒有對應 icon 時用通用的四格 icon。`teachers` 是空陣列時，該科目顯示「目前沒有資料」。
- 老師 `id` 只能用小寫英文、數字、連字號，會出現在網址（`/teachers/#/chinese/liu-sheng-de`），不要用可辨識學生的字。
- 檔案放在 `teachers.json` 同層的 `<dir>/`（沒寫 `dir` 就用老師名字）。`title` 是頁面上顯示的名稱，`file` 是下載時的檔名。
- 支援 PDF 與 HTML；HTML 要是單一檔案（圖片、CSS、JS 都內嵌），因為開啟時是從記憶體開，讀不到旁邊的檔案。

## 常見操作

- **新增老師：** 在科目的 `teachers` 加一筆（id、name、code、dir、files），建資料夾放檔案，重新產生、build、commit `public/teachers-data/`。
- **新增科目：** 在 `subjects` 加 `{ "id": "...", "name": "...", "teachers": [] }`，重新產生。
- **改安全碼：** 改該老師的 `code`，重新產生。舊碼立刻失效（舊加密包被刪掉）；已經在分頁裡解鎖的人，關掉分頁後也要用新碼。
- **更新檔案：** 換掉資料夾裡的檔案（或改 `files`），重新產生。
- **移除老師：** 刪掉那一筆，重新產生。

## 前端行為

- 中英文跟全站同一個切換：`?lang=en|zh` 優先，其次是 localStorage 的 `kcis-ui-locale`；頁首右上有中文／EN 切換。
- 字卡沿用 AI Tools 首頁的功能字卡（`globals.css` 的 `.kc-feature-*`），背景是校園手繪本（`SketchbookBackground`），進到科目後淡到 30%。

- 用 Web Crypto 在瀏覽器解密；錯碼顯示「安全碼不正確，請再試一次。」。
- 解開後把金鑰存在 `sessionStorage`（關掉分頁就失效），不存 `localStorage`。頁面底部「重新上鎖」可以立刻清掉。
- 「開啟」用新分頁開啟（PDF 用瀏覽器內建檢視器，HTML 直接顯示）；「下載」用原始檔名存檔。

## 限制

- **四位數只有一萬種組合。** 加密檔是公開的，有心人可以下載後離線暴力嘗試；600,000 次 PBKDF2 讓每次嘗試變慢，但一般電腦幾小時內仍試得完。這只能擋一般人隨手點開，不是真正的權限控管。
- **不要放學生個資**（姓名、學號、成績、聯絡方式、照片）。要給的檔案若含學生資料，先去識別化，或改用學校帳號登入的系統。
- 老師名字和科目是明文，任何人都看得到。
- 刪掉的舊版本仍留在 git 歷史裡（密文），換碼不會讓舊密文失效；真的外洩的檔案要另外處理。
