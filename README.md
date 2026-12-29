# BilingualStudio 离线 PWA 双语阅读器（空壳版）

本目录仅包含纯前端阅读器壳子，**不含任何电子书正文内容**，可安全部署到 GitHub Pages（免费 HTTPS）。

## iPad 使用步骤（一次配置，永久离线）

1. **部署空壳阅读器到 GitHub Pages**：
   - 在 GitHub 新建一个公开仓库（如 `bilingual-reader`）。
   - 将本 `reader/` 目录下的全部文件（`index.html`, `styles.css`, `app.js`, `db.js`, `sw.js`, `manifest.webmanifest`, `icon.svg`）上传到仓库根目录。
   - 打开仓库 `Settings -> Pages -> Source` 选择 `Deploy from a branch -> main / root` 并保存，等待约 1 分钟得到 `https://<你的用户名>.github.io/bilingual-reader/`。
2. **安装到 iPad 主屏幕**：
   - 在 iPad 上用 **Safari** 打开上述网址。
   - 点击右上角「分享」图标 → **「添加到主屏幕」**，桌面上会出现独立「双语精读」App 图标（全屏无地址栏、自动离线缓存）。
3. **导入你的双语书本**：
   - 把 `dist/neuromancer-ch01-mvp.bilingual.json`（或日后更新的完整版、新书）传到 iPad 的「文件」App（通过 iCloud / AirDrop / 数据线）。
   - 打开桌面上的「双语精读」→ 点 **「导入书本 JSON」** 选中该文件即可。
   - 书本数据 100% 存在 iPad 本地 IndexedDB，永不上传任何服务器，电脑关机离线照常阅读。
   - 后续每翻完新章节重新导入同一本书的 `.bilingual.json`，会自动覆盖更新内容且**保留原有阅读进度**。
