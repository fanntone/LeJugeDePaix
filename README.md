# Le Juge de Paix · 法官平衡珠

一個單機網頁版的古董法國靈巧遊戲 **「Le Juge de Paix」**（公道法官）復刻。
原型是一個玻璃密封的銅盤：盤中有數顆鋼珠，玩家**傾斜整個盤面**，讓鋼珠滾進刻有點數的計分孔。

> 原理：珠子滾太快會直接滑過孔口，放慢才會掉進去；把一顆推進孔時常會撞飛旁邊的珠子——這正是它的難處。

## 玩法

| 平台 | 操作 |
|------|------|
| 桌機 | 方向鍵 / `WASD` 傾斜盤面，或用滑鼠在盤面上按住拖曳決定重力方向 |
| 手機 | 點「啟用手機傾斜」，實際傾斜手機讓鋼珠滾動（最貼近原版） |

- 7 顆鋼珠 ↔ 7 個計分孔：`1000 / 500 / 250 / 100 / 50 / 30 / 10`
- 全部入孔即滿分 **1940**
- 「搖一搖」會給所有自由珠一個隨機推力

## 孔位配置（六邊形 + 中心）

```
          1000
     250         500
          10
     30          50
          100
```

## 技術

純 HTML / CSS / Canvas + 原生 JavaScript，**無任何相依套件、無建置步驟**，適合直接放上 GitHub Pages。

```
index.html   介面與版面
style.css    樣式
game.js      物理引擎與繪圖（傾斜重力、牆面/珠間碰撞、進孔判定）
```

## 在本機執行

任何靜態伺服器即可，例如：

```bash
python -m http.server 8000
# 開啟 http://localhost:8000
```

## 部署到 GitHub Pages

1. 在 GitHub 建立一個新 repo（例如 `le-juge-de-paix`）。
2. 在本資料夾推上去：
   ```bash
   git init
   git add .
   git commit -m "feat: Le Juge de Paix tilt game"
   git branch -M main
   git remote add origin https://github.com/<你的帳號>/<repo>.git
   git push -u origin main
   ```
3. GitHub repo → **Settings → Pages** → Source 選 `Deploy from a branch`，
   Branch 選 `main` / `/ (root)`，存檔。
4. 約一分鐘後即可在 `https://<你的帳號>.github.io/<repo>/` 遊玩。

---

復刻參考：社群影片中展示的實體古董銅盤「LE JUGE DE PAIX · DÉPOSÉ」。
本專案僅重現其玩法與計分原理，圖形為程式重新繪製。
