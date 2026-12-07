# 看山闻闻 · 真实度搜索（v2）

> 知乎黑客松 S3 · 湾区共创季 ｜ 赛道：AI × 知识与探索

在知乎搜一个经验型问题，刘看山把站内和全网翻一遍，**把“被多位互不相干的人讲过同一件事”的亲历回答排到最前面**，每一分都能点开溯源。

## 五条标准
**具体**（人时地事果）· **可核对**（口岸、机构、年份、价格）· **被印证**（独立作者讲过同样的事）· **不冲突**（与可靠来源对得上）· **非搬运**（不是抄来、洗过的）。

## 与传统 AI 检测的区别
传统检测看文本统计特征，改写即可绕过，且易误伤文风工整的真人；我们看**文本之外的独立来源**：同作者、转载、通稿、机构账号矩阵合并为一个来源，只有真正互不相干的人讲出同一细节才算印证。未印证 ≠ 假，只有冲突才标“存疑”。

## 架构
```
浏览器：app.js · shared/*（与服务端同一份公式）· embed.js（bge-small-zh 端侧语义，数据不出本机）· kanshan3d.js（手写 WebGL 低模刘看山）
Node（零依赖、无数据库）：server.js · lib/zhihuClient.js（串行队列/缓存/退避/预算）· lib/extras.js（OpenAlex 论文 / Wayback 快照，可选）· lib/votesStore.js
```
总分 `T = clamp(E + 15·Corr − 12·Contra − 10·Copy + L)`，模型贡献（端侧语义 + 类型化决策）合计 ≤ 20 分；全部常量见 `shared/score.js`，原理页实时展示。

## 运行
```bash
# Node >= 18，无第三方依赖
export ZHIHU_ACCESS_SECRET=...   # 或在本目录放 .zhihu-secret 文件（已 gitignore）；仅服务端使用
npm start                        # http://localhost:3000
npm test                         # 全部模块测试
node scripts/prewarm.js http://localhost:3000   # 生成 6 个示例的离线快照
```
无凭证或额度耗尽时自动切到 `public/snapshots/` 离线快照，示例仍可完整演示。

## 目录
```
server.js  lib/  shared/（claims · independence · corroborate · score）  public/（index.html · app.js · style.css · signals.js · embed.js · kanshan3d.js · votes.js · vendor/ · models/ · snapshots/）  scripts/prewarm.js  test/
```

## 致谢与许可
transformers.js（Apache-2.0）、onnxruntime-web（MIT）、bge-small-zh-v1.5（MIT，BAAI）；刘看山形象与素材版权归知乎，仅用于本次黑客松。内容版权归原作者，页面只展示开放平台返回的摘录并链接原文。

## 演示视频
`video/` 目录：`npm run setup` → 启动服务或指定线上地址 → `npm run make`，详见 video/README.md。

在线预览（离线快照版）：https://zero-zoe.github.io/demo/
