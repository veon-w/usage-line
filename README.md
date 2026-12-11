# usage-line

A Claude Code mod that shows the current model and effort, plus your plan's 5-hour and weekly usage, in a rounded frame above the prompt. Its text is in Traditional Chinese.

在 Claude Code 打字框上方的圓角框裡，顯示目前的模型、effort，以及訂閱方案的 5 小時與每週用量。

```
╭───────────────────────────────────────────────────────────────────────────╮
│ Opus 5.5 · max │ 5h ████▍░░░░░ 44%  ↻ 2h13m    7d █▊░░░░░░░░ 18%  ↻ 3d04h │
╰───────────────────────────────────────────────────────────────────────────╯
```

## 顯示內容

- **模型 · effort**：effort 在 xhigh 時是黃色，max 是紅色，其餘維持白色。用 `/effort`、`/model` 切換後會立刻更新。
- **用量**：`5h` 與 `7d` 各一條柱狀圖加百分比。未滿 70% 是綠色，70% 起黃色，90% 起紅色；未滿 100% 時最後一格不會填滿。終端機太窄時柱狀圖會縮短或隱藏，數字照常顯示。`↻` 後面是距離重置的時間。沒有 5 小時限制的方案只會顯示週用量。
- **與其他 mod 並存**：其他 mod 在打字框上方畫的內容會接在這一列下方，不會被蓋掉。
- **資料年齡**：數字超過 1 小時沒更新時，最後會用黃字顯示「N小時前更新」，閒置很久的 session 就不會誤導人。

## 用量怎麼更新

- 每次 API 回應附帶的用量會直接拿來用，不用另外發請求。
- 使用中的 session 每 5 分鐘用你的 claude.ai 登入讀一次用量；超過 15 分鐘沒有對話就算閒置，不再連線，只在本機每 30 秒重畫倒數。
- 同時開著的多個 session 共用最新讀到的數字。

## 安裝與更新

以下指令都在終端機執行，最後回到 Claude Code 執行 `/reload-plugins`。

### 第一次安裝

```
claude plugin install usage-line --marketplace veon-w/usage-line
```

然後在 Claude Code 裡執行 `/reload-plugins`。

### 之前用過 quota-band

先移除舊版，再照「第一次安裝」做：

```
claude plugin uninstall quota-band
claude plugin marketplace remove quota-band
```

### 更新

```
claude plugin update usage-line@usage-line
```

然後在 Claude Code 裡執行 `/reload-plugins`。

## 需求與注意

- 需要用 claude.ai 的訂閱帳號登入 Claude Code。用 API key 登入時沒有方案用量可讀，只會顯示模型和 effort。
- 定時讀取用的是 claude.ai 的用量端點（`/usage` 用的同一個），它沒有公開文件，以後可能會變。萬一失效，仍會使用 API 回應附帶的數字。

## 調整

改 `hooks/register.tsx` 開頭的常數：

| 常數 | 用途 | 預設 |
| --- | --- | --- |
| `POLL_MS` | 使用中多久讀一次用量 | 5 分鐘 |
| `IDLE_MS` | 多久沒對話算閒置 | 15 分鐘 |
| `STALE_MS` | 資料多舊才顯示「N小時前更新」 | 1 小時 |
| `FRAME_COLOR` | 外框的顏色（Claude Code 主題色名） | `promptBorder` |

改 `hooks/format.ts` 開頭的常數：

| 常數 | 用途 | 預設 |
| --- | --- | --- |
| `YELLOW_FROM`、`RED_FROM` | 柱狀圖變黃、變紅的門檻 | 70%、90% |
| `EFFORT_XHIGH_COLOR`、`EFFORT_MAX_COLOR` | effort 的顏色（Claude Code 主題色名） | `warning`、`error` |
| `BAR_CELLS` | 柱狀圖最多幾格 | 10 |

## 開發

```
claude plugin validate .
claude plugin test .
```
