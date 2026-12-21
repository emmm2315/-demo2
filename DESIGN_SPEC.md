# 答练 · 项目答辩审片与演练工作台 — V2 视觉与前端工程规范 (`DESIGN_SPEC.md`)

> **设计定位**：**Editorial Studio & Broadcast Booth**（编辑部审校台 × 暗色专业导播间）
> **参考气质**：Linear、Descript、Raycast、学术同行评议审稿单（Academic Peer-Review Sheet）
> **配套高保真交互原型**：`design/v2-design-preview.html`（支持 `?screen=import|home|prep|booth|review` 切换各核心界面；`?clean=1` 隐藏切换器）
> **落地状态**（2026-12-22）：本规范已在分支 `v2-redesign-tts` 全部实现。实现时与本文的差异：原型里的示例文案只是示意，界面沿用产品原有的真实文案；复盘页由 `.cinema-stage`（双监看器 + 时间轴）与 `.review-inspector`（目录 + 审校）两段组成，`#replay` 保留在前者上；神经语音在 `edge-tts` 不可用时自动退回浏览器语音，再退回仅显示文字。

---

## 1. 核心改造目标与视觉禁令（Anti-Patterns to Eliminate）

当前 V1 界面存在强烈的“AI 模板生成感”，本次重构必须在 DOM 与 CSS 层**彻底清除**以下元素：

1. **彻底退役两张 AI 插画素材**：
   - **禁止使用 `studio.png`**：移除 `app.js` 首次导入页 `<aside class="poster"><img src="studio.png" ...>`，并移除 `studio.css` 中 `.next-steps:after` 引用的 `url('/studio.png')`。
   - **禁止使用 `judge.png`**：移除 `live.mjs` 问答舞台中的 `<div class="judge-portrait"><img src="judge.png" ...></div>` 及 `studio.css` 中的圆形发光头像环。静态 AI 女性肖像曾占据问答页近 60% 面积并把用户主讲 PPT 挤压到狭小角落；新版必须将**主讲 PPT 舞台扩大至 64%–66% 宽度**，左侧配以紧凑专业的 **评委质询与神经语音声波台（Judge Interrogation Dock）**。
2. **彻底抛弃高饱和“AI SaaS 蓝紫模板风”**：
   - 移除高饱和皇家蓝 `#2a50e7`、冷紫灰背景 `#f6f8fd`、大圆角臃肿白卡片（`18px–24px`）、深蓝渐变横幅（`.next-steps`、`.judgment`、`.onair` 径向蓝光背景、`.device-box` 径向蓝光背景）以及泛滥的浅蓝胶囊标签。
   - **移除按钮末尾装饰性箭头**：去掉所有 CTA 文案末尾的 `　→` 或 `→`（如 `创建项目　→` 改为 `创建项目`，`结束汇报，进入问答　→` 改为 `结束汇报，进入问答`，`回答完毕　→` 改为 `回答完毕`，`开始自主研究　→` 改为 `开始自主研究`）。保留翻页按钮语义明确的方向图标即可。
3. **重构三大失衡空间结构**：
   - **分步准备 → 问答练习 (`prep / qa`)**：消除原先 `#tools` 三个浅蓝按钮孤立悬浮在 5 个筛选标签上方的割裂布局，将左侧**分类筛选分段器**（`.switch`）与右侧**题源与核验工具簇**（`#tools-host` 内的 `#research`、`#audit-entry`、`#observe`）整合进同一条上下 `1px` 细线界定的 `.qa-toolbar` 工具栏。
   - **现场答辩与评委问答 (`onair / scene-qa`)**：去除 `.scene-qa .stage-material` 原有的 `max-height: min(60vh, 33vw)` 限制；采用 **35% 评委质询台 + 65% 主讲幻灯片大屏**（放大模式下 **28% + 72%**），并在质询台内集成基于 Web Audio `AnalyserNode` 驱动的 **`POST /tts` 实时频谱声波可视化器**与**评委音色切换器**。
   - **答辩复盘室 (`review`)**：将原先“左窄目录 + 中间视频与幻灯片上下堆叠 + 右窄评估”的三列拥挤结构，重构为：
     1. 顶部克制的白底黑边**执行结论单**（`.judgment`）+ 3 列横向可点击优先问题卡（`.problems`）；
     2. 中部 **双监看器并排舞台**（左：现场录像 `#playback`，右：同步幻灯片 `#review-slide`），正下方紧接横跨全宽的**可视化多轨章节与标记时间轴**（`.timeline-bay`）；
     3. 底部 **章节问答目录（左 280px）+ 逐字发言与项目原文对照审校台（右自适应 `#assessment`）**。

---

## 2. 设计令牌系统（CSS Custom Properties）

在 `style.css` 与 `studio.css` 顶部统一声明以下 `:root` 变量（并同步覆盖 `research/research.css` 的 `#research-lab` 变量，将 `app.js` 中 `researchLab({ accent })` 改为 `'#18181B'`）：

```css
:root {
  /* 1. Light Editorial Paper（日常工作台 / 备赛审校 / 审片复盘） */
  --paper: #F7F6F3;           /* 暖白档案纸画布背景 */
  --subtle: #EFECE6;          /* 凹陷托盘、分段器底槽、引文底色 */
  --surface: #FFFFFF;         /* 卡片、弹窗、主面板白底 */
  --hover: #F2F0EB;           /* 悬停浅暖灰 */

  --ink: #141413;             /* 主文字：深碳墨黑 */
  --ink-secondary: #575653;   /* 次级正文：石墨灰 */
  --muted: #85837D;           /* 辅助说明、时间戳标签 */

  --edge: #E4E3DF;            /* 1px 锐利分割细线 */
  --edge-strong: #CFCBC4;     /* 悬停边框、输入框激活前边框、虚线上传框 */

  /* 2. 克制交互色与信号色（禁止大面积铺底） */
  --primary: #18181B;         /* 主按钮：深曜石黑 */
  --primary-hover: #27272A;   /* 主按钮悬停 */
  --blue: #1D4ED8;            /* 仅用于焦点环、文本外链、关键图表高亮（兼容既有 var(--blue) 引用） */
  --soft: #F2F0EB;            /* 兼容既有 .soft 次级按钮底色，不再用浅蓝紫 */

  --signal-rec: #D93829;      /* 录制中朱红指示 */
  --signal-rec-bg: #FEF2F2;
  --signal-amber: #9A5B13;    /* 待补证 / 敏感性翻转预警 */
  --signal-amber-bg: #FEF7EC;
  --signal-amber-edge: #F2DEC0;
  --signal-emerald: #166534;  /* 已核验 / 已解释 / 设备在线 */
  --signal-emerald-bg: #F0FDF4;
  --signal-emerald-edge: #BBF7D0;

  /* 3. Dark Broadcast Booth（现场录制与评委质询舞台 #theater / .onair） */
  --booth-bg: #0C0D10;        /* 哑光深黑导播间背景（纯色，禁止蓝光径向渐变） */
  --booth-surface: #14161B;   /* 质询台、底栏、计时胶囊表面 */
  --booth-elevated: #1C1F26;  /* 暗色按钮、选择器、输入框悬停 */
  --booth-input: #0F1116;     /* 声波盒与作答输入框深底 */
  --booth-edge: #262932;      /* 1px 导播间结构边线 */
  --booth-edge-strong: #363A47;
  --booth-ink: #F4F4F6;
  --booth-secondary: #B4B8C4;
  --booth-muted: #7E8392;
  --booth-rec: #E5484D;       /* REC Tally 指示灯 */
  --booth-wave: #3B82F6;      /* 神经语音实时频谱柱颜色 */

  /* 4. 圆角、阴影与字体栈 */
  --radius-xs: 4px;           /* 徽章、时间轴分片块、分段按钮内芯 */
  --radius-sm: 6px;           /* 标准按钮、输入框、下拉框、小卡片 */
  --radius-md: 8px;           /* 内容面板 article、幻灯片视口 */
  --radius-lg: 10px;          /* 模态框 dialog、导播间质询台 */

  --shadow-card: 0 1px 2px rgba(20, 20, 19, 0.04);
  --shadow-modal: 0 18px 48px rgba(20, 20, 19, 0.14), 0 1px 3px rgba(20, 20, 19, 0.08);

  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
  /* 关键规则：Windows 下等宽字体栈末尾必须回退到雅黑/苹方无衬线，严禁直接落到 bare monospace，否则混排中文会退化为新宋体点阵锯齿！ */
  --font-mono: ui-monospace, "Cascadia Mono", "SFMono-Regular", Consolas, "PingFang SC", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
}
```

---

## 3. 排版尺度、数字对齐与基础组件规范

### 3.1 字体与等宽表格数字（Tabular Numerals）
- 全局 `body`：`14px/1.6 var(--font-sans)`，`background: var(--paper)`，`color: var(--ink)`。
- **强制启用等宽数字（`font-family: var(--font-mono); font-variant-numeric: tabular-nums;`）的场景**：
  - 所有计时器与时间戳（`#elapsed`、`#time-left`、`.record-state`、`.chapter small`、`.cue small`、`output`）；
  - 所有页码与版本号（`V1`、`V2`、`第 4 页 / 12`、`#page-status`）；
  - 实验数据核验面板（`#pairs`、`.numbers b`、`.sweep button`）与复盘统计指标（`.measurements b`、`.times-row b`）。
- 字号阶梯：
  - 页面主标题 `h1`：`clamp(20px, 1.8vw, 24px)`，`font-weight: 650`，`letter-spacing: -0.02em`，`line-height: 1.32`。
  - 导播间评委问题 `#question`：`clamp(17px, 1.45vw, 21px)`，`font-weight: 650`，`line-height: 1.5`，左对齐（摒弃原先居中悬浮排版）。
  - 卡片标题 `h2`：`15.5px–17px`，`font-weight: 650`，`line-height: 1.4`。
  - 题卡/条目主标题 `h3`：`14px–15px`，`font-weight: 650`，`line-height: 1.46`。
  - Kicker 眉题 `.kicker`：`11.5px`，`font-weight: 600`，`letter-spacing: 0.04em`，`text-transform: uppercase`，`color: var(--muted)`。

### 3.2 按钮、表单与徽章（Buttons, Inputs & Tags）
- **基础按钮 `button`**：`border-radius: var(--radius-sm)`（`6px`），`padding: 7px 13px`，`font-size: 13px`，`font-weight: 500`，`border: 1px solid var(--edge)`，`background: var(--surface)`，`color: var(--ink)`。禁止 `transform: translateY` 大幅跳动与夸张彩色投影。
- **主操作按钮 `.primary`**：`background: var(--primary)`（`#18181B`），`border-color: var(--primary)`，`color: #FFFFFF`，`font-weight: 600`，`box-shadow: none`；`:hover:not(:disabled)` 为 `background: var(--primary-hover)`；`:disabled` 为 `background: var(--subtle); color: var(--muted); border-color: var(--edge)`。
- **次级按钮 `.soft`**：`background: var(--surface)`，`border: 1px solid var(--edge)`，`color: var(--ink)`；`:hover:not(:disabled)` 为 `background: var(--hover); border-color: var(--edge-strong)`。
- **文字/幽灵按钮 `.link` / `.icon-only`**：`border-color: transparent; background: transparent; color: var(--ink-secondary)`；`:hover:not(:disabled)` 为 `background: var(--hover); color: var(--ink)`。危险链接 `.link.red` 使用 `color: var(--signal-rec)`。
- **焦点环 `:focus-visible`**：`outline: 2px solid var(--blue); outline-offset: 2px`。
- **分段切换器 `.switch`**：`background: var(--subtle); padding: 3px; border-radius: var(--radius-sm); gap: 2px`。内部 `button` 默认透明，`12.5px`；`.selected` 为 `background: var(--surface); color: var(--ink); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,0.06)`。
- **标签徽章 `.tag`**：`border-radius: var(--radius-xs)`（`4px`），`padding: 2px 7px`，`font-size: 11.5px`，`font-weight: 500`，`border: 1px solid var(--edge)`，`background: var(--paper)`，`color: var(--ink-secondary)`。
  - `.tag.amber`：`background: var(--signal-amber-bg); border-color: var(--signal-amber-edge); color: var(--signal-amber)`。
  - `.tag.emerald`（新增，用于“已同步”、“已掌握”、“已解释”）：`background: var(--signal-emerald-bg); border-color: var(--signal-emerald-edge); color: var(--signal-emerald)`。
  - `.tag.ink`（新增，用于主版本 `V2`、首问锁定）：`background: var(--ink); border-color: var(--ink); color: #FFFFFF; font-family: var(--font-mono)`。
- **面板容器 `article, .lobby-options`**：`background: var(--surface); border: 1px solid var(--edge); border-radius: var(--radius-md)`（`8px`），`padding: 18px 20px`，`box-shadow: var(--shadow-card)`。
- **引文块 `.cite`**：`background: var(--paper); border: 1px solid var(--edge); border-left: 2px solid var(--edge-strong); border-radius: 0 var(--radius-xs) var(--radius-xs) 0; padding: 9px 12px; font-size: 12.5px; color: var(--ink-secondary)`。内部 `span` 使用 `font-family: var(--font-mono); font-size: 11.5px; color: var(--muted)`。

---

## 4. 各视图精确布局与交互结构

### 4.1 顶部全局栏（`index.html` / `#site`）
- 高度由 `74px` 收紧至 `56px`，容器宽度 `width: min(1320px, 94%)`。
- `.brand`：字号 `16px`，`letter-spacing: -0.01em`；图标容器 `.brand i` 改为 `26px × 26px`、`border-radius: 6px`、`background: var(--ink)`（深碳墨黑方块配白色声波线条 SVG）。
- `#navigation`：`.tab` 采用 `padding: 6px 12px; border-radius: 6px; font-size: 13.5px`；`.tab.selected` 为 `background: var(--subtle); color: var(--ink); font-weight: 600`（不再染蓝）。
- `#account`：模型状态按钮 `.status-button`（`[data-op="model"]`）改为带 `1px solid var(--edge)` 与浅绿在线圆点的状态胶囊，右侧紧跟 `#project-picker`（高 `32px`，圆角 `6px`）。

### 4.2 首次导入与新建立项（`newProject()` in `app.js`）
- 外框 `.first`：`max-width: 1060px`，`grid-template-columns: minmax(0, 1.32fr) minmax(0, 0.95fr)`，`border: 1px solid var(--edge)`，`border-radius: var(--radius-lg)`，`background: var(--surface)`，`padding: 0`，`gap: 0`，`overflow: hidden`。
- **左栏 `.new-project`**（`padding: clamp(22px, 3vw, 36px)`）：
  - 眉题 `.kicker`、标题 `h1`、简述 `p`；
  - `.switch`（`[data-op="entry"]` 上传文件 / 粘贴文字）；
  - `#drop`（`[data-op="new-file"]`）：`1px dashed var(--edge-strong)`，`background: var(--paper)`，`border-radius: var(--radius-md)`，悬停变 `border-color: var(--ink)`；上传图标框 `.upload-icon` 改为 `36px × 36px` 白底细边框方块；
  - `.pair`（`#project-name` + `#contest`）；
  - `#import-status`；
  - 底部提交按钮 `#create`（文案改为 `创建项目`，去掉箭头）。
- **右栏 `.studio-brief`（替代原 `<aside class="poster"><img src="studio.png">`）**：
  - 背景 `#F3F1EC`，左边框 `1px solid var(--edge)`，`padding: 32px`；
  - 顶部眉题 `REHEARSAL PROTOCOL · 演练规程` 与副标题 `把一次答辩完整练下来，留存可审阅的证据链`；
  - 4 条编号规程列表（`01 原文快照与跨文档口径比对`、`02 全屏导播计时汇报`、`03 自然语音评委深挖追问`、`04 双监看器时间轴复盘重练`），序号采用 `26px × 22px` 白底细边等宽数字块；
  - 底部白底细边隐私说明卡：`本机优先（LOCAL-FIRST）：源文件与音视频分片仅保存在当前浏览器与本机服务目录。`

### 4.3 项目首页工作台（`home()` in `app.js`）
- 顶部 `.title-row`：底部加 `1px solid var(--border-hairline)` 分割（`padding-bottom: 16px; margin-bottom: 20px`）。左侧眉题与 `h1`（含 `[data-op="rename"]`），右侧 `[data-op="nav"][data-key="prep"]` 与 `#direct`（`直接答辩`）。
- 主网格 `.overview`：`grid-template-columns: minmax(0, 1.62fr) minmax(0, 1fr)`，`gap: 20px`。
- **左栏 `.active-file`**：
  - 顶行显示 `本次主讲材料` + 版本徽章 `V${v.number}` + `[data-op="pick-deck"]`；
  - `#deck-preview`（`[data-op="preview-doc"]`）：`border-radius: 6px; border: 1px solid var(--edge)`；`.slide.plain` 取消右上角蓝色径向光斑，改为纯白 `#FFFFFF` 底 + 顶部/底部细灰线结构化排版；`.zoom` 角标改为深墨黑半透明 `rgba(20,20,19,0.82)`，`6px` 圆角；
  - 底栏 `.details-row`：文件名、等宽页数与上传时间，右侧 `[data-op="more-files"]`。
- **右栏 `.overview-side`**：
  - **`.next-steps` 演练规程卡（彻底移除深蓝底色与 `/studio.png` 伪元素）**：改为标准白底卡片 `background: var(--surface); color: var(--ink); border: 1px solid var(--edge)`；内部 `.route` 改为 `2 × 2` 浅暖灰（`background: var(--paper); border: 1px solid var(--edge); border-radius: 6px; padding: 10px 12px`）步骤格，编号 `STEP 01`–`STEP 04` 使用 `--font-mono`。
  - **`.last-record` 近期答辩记录卡**：条目 `.record-row` 使用 `32px × 32px` 白/纸底细边图标块 `.record-icon`（不再用浅蓝底）。

### 4.4 项目材料与答辩记录页（`files()` & `records()` in `app.js`）
- 沿用 `.title-row` 底部分割线与 `.overview` 双栏账本结构。
- 版本标签 `V${v.number}` 与 `主讲` 标签统一使用新 `.tag` 样式；列表项之间用 `1px solid var(--edge)` 分割，时间与页数统一使用 `--font-mono`。

### 4.5 分步准备与统一质询题库（`prep()` & `prepareQA()` in `app.js`）
- 布局 `.prep-grid`：`grid-template-columns: 208px minmax(0, 1fr)`，`gap: 22px`。
- **左侧导航轨 `.prep-nav`**：
  - 按钮 `padding: 9px 12px; border-radius: 6px; border: 1px solid transparent; font-size: 13.5px; gap: 10px`；序号 `01`–`04` 使用 `--font-mono`。
  - 激活态 `.prep-nav .chosen`：`background: var(--surface); border-color: var(--edge); color: var(--ink); font-weight: 600; box-shadow: var(--shadow-card)`（取代原先刺眼的浅蓝底蓝字）。
  - 底部提示 `<small>` 放入 `1px solid var(--edge)`、`background: #F2F0EB`、`border-radius: 6px`、`padding: 10px 12px` 的审校隔离说明框中。
- **问答练习 (`sub === 'qa'`) 工具栏整合（重点！）**：
  - 顶行标题 `问答练习`，右侧并排放置模型出题（`[data-op="model-bank"]`，连接外部模型时显示）、分工手册（`[data-op="export-qa"]`）与导入问答稿（`[data-op="import-qa"]`）。
  - **统一筛选与来源工具栏 `.qa-toolbar`**：
    - 上下各 `1px solid var(--edge)`，`padding: 10px 0; margin: 12px 0 14px; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap`。
    - 左侧放 `.switch` 分类筛选器（`全部` / `历史原题` / `预测` / `现场问答` / `复习`，均保持 `[data-op="filter"]`）。
    - 右侧直接放置 `<div id="tools-host"></div>`！当 `#tools` 被挂载进 `#tools-host` 时，`#tools` 设为 `display: inline-flex; gap: 6px; flex-wrap: wrap; border: 0; margin: 0; padding: 0`（注意保留 `[hidden] { display: none !important; }`，确保非 `qa` 页和录制期间 `#tools` 严格隐藏，通过 `smoke.py` 的 `assert not t.locator("#tools:visible").count()` 断言！）。
    - `#audit-entry.attached` 状态使用 `border-color: var(--ink); font-weight: 600` 突出显示已核验样本数与涨跌幅。
  - **实验数据敏感性内嵌摘要条**：当 `current().audit` 存在时，原先泛黄的 `.notice` 改为 `border: 1px solid var(--edge); border-left: 3px solid var(--ink); background: #FAFAF8; border-radius: 6px; padding: 11px 14px` 的结构化核验摘要条，右侧附带 `[data-op="open-audit"]`（`复算`）。
  - **双栏题卡网格 `.bank-list`**：
    - `grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px`。
    - `.bank-question`：`border-radius: 8px; padding: 14px 16px; border: 1px solid var(--edge); background: var(--surface)`。
    - `.bank-question.picked`（已设首问）：`border-color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink)`。

### 4.6 答辩前设备检查室（`drawPreview()` in `live.mjs`）
- 保持暖纸浅色主题（进入录制前属于准备阶段，点击 `#begin-take` 正式开录后切入暗色导播间）。
- `.device-box`：取消径向蓝光背景，改为纯正哑光监看器黑 `background: #12141A; border: 1px solid #262932; border-radius: 8px`。左上角 `.device-tag`（`#device-state`）改为 `4px` 圆角等宽状态签。
- 音量电平条 `.level-bar`：高 `5px`，底色 `var(--subtle)`，内部 `#level` 使用 `var(--signal-emerald)`。
- `.lobby-options` 右侧设置卡：
  - 保留全部既有控件 ID（`#talk-limit`、`#qa-limit`、`#people`、`#members`、`#read-q`、`#transcribe`、`#screening`、`#consent`、`#consent-label`、`#begin-take`、`#ready-label`）。
  - **新增评委播报音色选择器 `#judge-voice`**（当非章节重讲且 `capabilities.tts` 可用时，紧跟在 `#read-q` 勾选框下方或同行）：下拉选项读取 `capabilities.voices`（默认 `yunyang` 沉稳男声、`yunjian` 严肃专家、`xiaoxiao` 清晰女声），存入 `settings.voice` 并持久化到 `project.preferences.voice`。（注意：`#read-q` 必须保持独立 `<input type="checkbox" id="read-q">`，确保 `smoke.py` 中 `t.uncheck("#read-q")` 完全兼容！）

### 4.7 现场答辩与评委质询舞台（`drawLive()` in `live.mjs` — Dark Broadcast Booth）
- 外层 `.onair`：
  - `background: var(--booth-bg)`（`#0C0D10` 纯正哑光深黑，无径向蓝光）；
  - `color: var(--booth-ink)`，`height: 100dvh; min-height: 580px; padding: 14px 24px 18px; gap: 12px`。
- **紧凑单行导播顶栏 `.live-top`**：
  - 将原先占两行的 `.live-top` 与 `.live-clock` 合并或紧凑排布在顶部（高度 `44px`，底边 `1px solid var(--booth-edge)`）：
    - 左侧：`.record-state`（录制态 `.record-state.recording` 采用红底描边 Tally 样式 `background: rgba(229,72,77,0.12); border: 1px solid rgba(229,72,77,0.34); color: #FCA5A5; border-radius: 4px`，内置红点与等宽 `#elapsed`）+ `.live-meta`（项目名 / 版本 / 主讲文件名）。
    - 中部：`.live-clock` 胶囊（`background: var(--booth-surface); border: 1px solid var(--booth-edge); border-radius: 6px; padding: 4px 14px`），内含环节标题、等宽大号倒计时 `<strong id="time-left">`（`20px`，超时 `.late` 变 `#FDBA74`）与 `<small id="time-note">`。
    - 右侧：`#conn-flag`、全屏按钮 `[data-op="fullscreen"]`、结束答辩按钮 `#end-defense`（`[data-op="end-defense"]`）。
- **场景 A：项目汇报（`.scene.scene-talk`）**：
  - 主讲幻灯片容器 `.stage-material` 居中占满舞台核心区（视口面积 75%–80%），外包 `#111318` 底、`1px solid var(--booth-edge)`、`10px` 圆角导播画框。
  - 摄像头自预览 `#self` 缩小为低调精细的画中画（`width: 160px; aspect-ratio: 16/10; border-radius: 6px; border: 1px solid var(--booth-edge-strong)`），停靠右下角不遮挡幻灯片正文。
- **场景 B：评委质询（`.scene.scene-qa` — 核心升级！）**：
  - **彻底删除 `<div class="judge-portrait"><img src="judge.png">`！**
  - 网格比例设为：`grid-template-columns: minmax(330px, 0.54fr) minmax(0, 1fr); gap: 18px`（左 **35% 评委质询台**，右 **65% 主讲幻灯片大屏**）。
  - 当点击 `[data-op="magnify"]` 切换 `.scene.scene-qa.magnified` 时，比例变为 `grid-template-columns: minmax(270px, 0.38fr) minmax(0, 1fr)`（右栏幻灯片进一步放大至 **72%**）。**务必删除旧版 `.scene-qa .stage-material { max-height: min(60vh, 33vw); }` 限高规则**，让幻灯片在质询全程清晰可读、方便团队翻页举证！
  - **左侧评委质询台 `.judge-stage`（`background: var(--booth-surface); border: 1px solid var(--booth-edge); border-radius: 10px; padding: 18px 20px; display: flex; flex-direction: column; justify-content: space-between; align-items: stretch; text-align: left`）**：
    1. **质询台顶栏 `.judge-head`**：左侧显示题号与追问深度徽章（如 `第 1 题` / `第 2 题 · 追问 1`）、**考察维度与提问来源徽章**（如 `current.item?.tag` `数据可比性` / `技术创新` 与 `current.by` `数据核验` / `材料预测`，呼应大赛计划书多维证据核查定位）及状态徽章（`正在播报提问` / `正在听取回答`）；右侧放置实时音色下拉框 `<select id="live-voice" aria-label="评委音色">`（选项同步 `settings.voice`：`沉稳男声（云扬）` / `严肃专家（云健）` / `清晰女声（晓晓）`）。
    2. **实时神经语音声波监视器 `.waveform-box`**：
       - 深底容器 `background: var(--booth-input); border: 1px solid var(--booth-edge); border-radius: 8px; padding: 10px 12px; margin-top: 12px`。
       - 顶部小字状态行：`NEURAL TTS AUDIO` + 当前语音状态（`正在合成…` / `语音播报中` / `待机监听`）。
       - `<canvas id="tts-wave" width="320" height="40"></canvas>`（样式 `width: 100%; height: 40px; display: block`）。
    3. **高对比度问题排版区 `.question-copy`**：
       - 取消 `text-align: center` 与 `max-height: 56%` 限制，改为左对齐；
       - `<h1 id="question">${esc(current.q)}</h1>`（字号 `19px–21px`，纯白 `#FFFFFF`，行高 `1.5`）；
       - 辅助提示细线标注：`右侧主讲材料保持联动，可翻页定位数据图表辅助作答。`
    4. **质询台底栏 `.judge-foot`**：放置 `#reread`（`[data-op="reread"]` 重播提问语音）与播报态下的 `[data-op="listen-answer"]`（跳过播报直接作答）。
- **底栏发言与多成员作答控制（`#typing` + `.live-bottom`）**：
  - `#manual-answer` 输入框采用深底 `background: var(--booth-input); border: 1px solid var(--booth-edge); border-radius: 6px; color: var(--booth-ink)`。
  - `.live-bottom` 中的主操作按钮（`#end-talk`、`#reply`）在暗色导播间内采用高对比度亮白实心按钮 `background: #F4F4F6; color: #0C0D10; border-color: #F4F4F6; font-weight: 650`（去掉文案末尾箭头）。

#### 4.7.1 神经语音 `POST /tts` 与 Web Audio 实时声波实现规范（`live.mjs`）
与后端新增的 `POST /tts` 及 `GET /capabilities` 接口精确对接：
1. **能力探测**：`GET /capabilities` 返回 `{ asr, vision, tts, voices: [{ id, label }, ...] }`。若未返回 `voices`，前端默认回退列表为 `[{id:'yunyang',label:'沉稳男声（云扬）'},{id:'yunjian',label:'严肃专家（云健）'},{id:'xiaoxiao',label:'清晰女声（晓晓）'}]`。
2. **播报流程 `speak(force = false)`**：
   - 递增 `const ticket = ++voiceTicket`，中止上一轮正在播放的 `<audio>`、进行中的 `fetch('/tts')` `AbortController`、`requestAnimationFrame` 循环以及 `window.speechSynthesis?.cancel()`。
   - 若 `!force && !voice`（用户在设备检查室取消勾选了 `#read-q`），直接调用 `readyAnswer()` 进入 `phase = 'answer'`（此分支保证 `smoke.py` 中 `t.uncheck("#read-q")` 时零延迟直接出现 `#question` 并可作答！）。
   - 否则设置 `phase = 'asking'; drawLive()`：
     - **优先走后端神经语音**（当 `capabilities.tts !== false`）：调用 `fetch('/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: String(current.q || '').slice(0, 600), voice: settings.voice || 'yunyang', rate: '-4%' }), signal: ttsAbort.signal })`（后端已内置 `TTS_CACHE_MAX = 48` 内存 LRU 缓存，点击 `#reread`“再听一遍”将在 ~1ms 内瞬时返回 `audio/mpeg`）。
     - 若返回 `200`（`audio/mpeg`）：取 `blob` 生成 `ObjectURL`，赋给复用的 `Audio` 实例播放；首次创建或恢复共享 `AudioContext`，通过 `createMediaElementSource(audioEl)` 连接到 `AnalyserNode`（`fftSize = 64; smoothingTimeConstant = 0.78`）再到 `ctx.destination`。
     - 在 `requestAnimationFrame` 循环中调用 `analyser.getByteFrequencyData(bins)`，在 `#tts-wave` Canvas 上绘制 28 根圆角频谱柱（颜色 `#3B82F6`，空闲基线高度 `3px`）。播放结束（`audioEl.onended`）且 `ticket === voiceTicket` 时释放 URL 并调用 `readyAnswer()`。
     - **无缝降级**：若 `/tts` 返回非 `200`、网络离线或浏览器阻止自动播放，自动降级至 `window.speechSynthesis`（播报期间 `#tts-wave` 以柔和确定性正弦包络动画驱动柱高，避免死寂），若 `speechSynthesis` 亦不可用则直接调用 `readyAnswer()`。
   - 在 `shutdown()`、`problem()`、`readyAnswer()`、`endDefense()` 中务必统一调用 `stopTtsPlayback()` 清理音频与动画帧，防止内存或声音泄漏。

### 4.8 时间轴审片复盘室（`report()` in `review.mjs`）
重构 `review.mjs` 的 `draw()` 与 `studio.css` 对应样式，打造专业非线性审片室：

1. **顶部页头 `.review-heading`**：左侧返回按钮 `[data-op="all-takes"]`、标题 `h1`、场次等宽元数据行；右侧 `[data-op="remove-take"]`、`[data-op="export-report"]`、`[data-op="full-retry"]`。
2. **克制的编辑部执行结论单 `.judgment`（彻底取代深蓝渐变横幅！）**：
   - 样式：`background: var(--surface); color: var(--ink); border: 1px solid var(--edge); border-left: 3px solid var(--ink); border-radius: var(--radius-md); padding: 16px 20px; margin-bottom: 16px`。
   - 顶行：`.kicker`（`AI 分析师` / `本地复盘` · `N 轮问答`）+ `#analysis-state` + `[data-op="analyze"]`。
   - 摘要正文 `h2`：字号 `15px–16px`，`line-height: 1.6`，`color: var(--ink)`。
   - 优先问题横向卡片列 `.problems`：`display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-top: 12px`。每张 `.problem`（`[data-op="locate-issue"]`）为 `background: var(--paper); border: 1px solid var(--edge); color: var(--ink); border-radius: 6px; padding: 10px 14px`（悬停变 `border-color: var(--ink); background: var(--surface)`；务必完整保留 `statusTitle(f.type)` 四类计划书核心判定术语：**`表达待改`**、**`材料待补`**、**`已解释`**、**`待核对`**，并使用 `.tag.amber` / `.tag.emerald` / 默认 `.tag` 区分语义，确保 `smoke.py` 的 `assert "材料待补" in t.inner_text(".judgment")` 通过！）。
3. **重练前后对比卡 `.compare-takes`**（仅当 `s.target && s.target.mode !== 'full'` 时渲染）：保持 `.pair` 左右并排对比 `#old-play` 与 `#new-play` 及 `[data-op="compare"]`。
4. **双监看器舞台 + 多轨可视化时间轴（`.cinema-stage` 包裹在 `#replay` 顶部）**：
   - **双监看器并排区 `.dual-monitors`**（`display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; align-items: start`）：
     - **左监看器（现场录制回放）**：顶栏显示“现场录制回放”与 `[data-op="play-segment"]`、`[data-op="save-video"]`；主体为 `#playback`（内含 `#player` 或 `.no-media`，视频背景 `#12141A`，圆角 `6px`）与 `#media-warning`。
     - **右监看器（同步主讲材料）**：顶栏 `.review-page` 显示 `<small id="page-status">`（保持格式 `本场 V${s.versionNumber}　/　${deck.pages[current].loc} · ${deck.pages.length} 页`，确保 `smoke.py` 对 `#page-status` 文本含 `V1` 与 `幻灯片 2` 的断言 100% 通过！）及翻页按钮 `[data-op="prev-page"]`、`[data-op="next-page"]`；主体为 `#review-slide`（与左侧播放器等高 `16:9` 对齐）。
   - **全宽可视化时间轴轨道 `.timeline-bay`**（紧贴双监看器下方，`margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--edge)`）：
     - 时间标尺 `.timeline-ruler`：首尾显示 `00:00`、问答分界时间 `clock(s.qaAt)`（若有）、总时长 `clock(s.duration)`。
     - **分段比例轨道 `.timeline-track`**：横排渲染 `clips()` 中的每个分段按钮：
       `<button type="button" class="tl-seg ${c.kind} ${i === index ? 'active' : ''}" data-op="locate" data-key="${i}" style="flex: ${Math.max(1, c.to - c.from)} 1 0%"><span>${esc(c.name)}</span></button>`
       > **⚠️ 极重要兼容性红线**：时间轴上的分段按钮类名**必须命名为 `.tl-seg`，绝对不能使用 `.chapter`**！因为 `smoke.py` 第 157、171、175 行通过 `document.querySelectorAll('.chapter').length` 严格断言章节数量（6 → 拆分后 7 → 合并后 6）。保留 `.chapter` 专属于下方章节目录列表即可保证测试零误差！
     - 事件标记与分段编辑栏 `.timeline-foot`：左侧汇总展示翻页次数（`s.pages.length`）、成员交接次数（`m.handoffs.length`）、较长停顿数（`m.pauses.length`），右侧放置 `[data-op="change-section"]`（`编辑分段`）。
5. **底部双栏审校检查器 `.review-inspector`**（`display: grid; grid-template-columns: 270px minmax(0, 1fr); gap: 16px; margin-top: 16px; align-items: start`）：
   - **左栏 `.catalog`**：章节与问答目录（`.catalog-list` 内渲染 `.chapter` 按钮，`data-op="locate"`，`.chapter.active` 使用 `background: var(--subtle); color: var(--ink); font-weight: 600`）。
   - **右栏 `#assessment`**：
     - 顶行显示当前片段类型、时间戳与 `[data-op="correct"]`（`校对`）；
     - 内部将**现场逐字发言 `.spoken`**（`.cue` 按钮，`data-op="seek"`）与**关联原文引文 `.cite` / 审校改进建议**采用清晰的双列或上下分区卡片对照呈现；
     - 底栏操作区保留 `[data-op="retry-piece"]`（`重讲这一章` / `重答这道题`）、`[data-op="retry-variant"]`（`换个问法`）、`[data-op="flag"]`（`标记误判` / `修改核对标记`）。
   - **同步高亮**：在 `detail()` 中同时切换 `.chapter` 和 `.tl-seg` 的 `.active` 类：`document.querySelectorAll('.tl-seg').forEach((el, i) => el.classList.toggle('active', i === index))`。
6. **时间与表达统计面板 `.stats`**：4 列等宽指标卡 `.measurements`（左边框改为 `2px solid var(--ink)`）、章节耗时条 `.times-row`（进度条改为 `var(--ink)`）、待回听停顿/口头语 `.cue` 按钮，以及包含 `.log-row` 的完整原始记录 `<details>`。

### 4.9 模态弹窗系统（`#panel`, `#audit`, `#watch`, `#origin`, `#research-lab`）
- 统一弹窗外框：`border: 1px solid var(--edge); border-radius: var(--radius-lg)`（`10px`），`background: var(--surface); box-shadow: var(--shadow-modal)`。
- `::backdrop`：`background: rgba(20, 20, 19, 0.42); backdrop-filter: blur(2px)`。
- `#audit`（实验数据核验，`style.css`）：
  - `#out` 改为 `background: var(--paper); border: 1px solid var(--edge); border-radius: 8px`。
  - `.numbers b` 第一项主口径使用 `var(--ink)`，等宽大字；`.sensitivity` 敏感性提示改为 `background: var(--signal-amber-bg); border: 1px solid var(--signal-amber-edge); color: var(--signal-amber); border-radius: 6px`。
  - `.sweep button` 影响度条形图：底槽 `#E5E3DD`，默认柱 `#575653`，选中态 `[aria-pressed="true"]` 底色 `var(--subtle)`、柱色 `var(--ink)`。
  - `#attach`（加入题库）使用深曜石黑 `background: var(--primary); color: #FFFFFF`。
- `#watch`（本地字幕）与 `#research-lab`（自主研究）：统一将主色按钮替换为 `var(--primary)`，边框替换为 `var(--edge)`，底色替换为 `var(--paper)` / `var(--surface)`，消除所有残留蓝紫渐变与大圆角。

---

## 5. 响应式防溢出规范（`360px` – `1440px` 零横向滚动条）

`smoke.py` 中的 `fit()` 函数会在 `(360, 390, 760, 980, 1366)` 五种视口宽度下严格断言：
`document.documentElement.scrollWidth <= innerWidth`

实现时**必须遵守**以下响应式收缩规则：
1. 所有 Grid 与 Flex 子项设置 `min-width: 0; max-width: 100%`；长文件名、URL 与引文统一保留 `overflow-wrap: anywhere`。
2. `.timeline-track` 设置 `overflow: hidden; max-width: 100%`，内部 `.tl-seg` 设置 `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap`，在 `<= 620px` 下隐藏 `.tl-seg span` 文字仅保留色块比例条，杜绝撑宽页面。
3. 断点降维规则：
   - `@media (max-width: 1024px)`：`.overview`、`.dual-monitors`、`.review-inspector` 调整紧凑间距；`.review-inspector` 改为上下单列（目录横向滚动或折叠，评估面板全宽）。
   - `@media (max-width: 860px)`：`.first`（隐藏或下置 `.studio-brief`）、`.overview`、`.lobby-grid`、`.prep-grid`、`.bank-list`、`.dual-monitors`、`.scene-qa` 全部降为 `grid-template-columns: minmax(0, 1fr)` 单列；`#site > div` 导航移至第二行并隐藏 `.brand-sub`。
   - `@media (max-width: 620px)`：顶栏动作区、`.qa-toolbar`、`.live-top`、`.live-bottom` 允许 `flex-wrap: wrap`，按钮字号收至 `12.5px–13px`，内边距收紧，确保 `360px` 宽度下绝无任何元素横向溢出。

---

## 6. `smoke.py` 自动化测试 DOM 兼容性必检清单（100% Must-Keep Contract）

前端重构完成后，以下所有 DOM ID、类名、`data-op` / `data-key` 属性及关键文本断言**必须原样兼容**，运行 `python -B smoke.py` 必须一次通过：

| 模块 | 必须保留的选择器 / 属性 | `smoke.py` 依赖行为与断言约束 |
| :--- | :--- | :--- |
| **全局与弹窗** | `#shell`, `#site`, `#navigation`, `#account`, `#main`, `#theater`, `#toast`, `#file` | `#theater` 激活时 `#shell` hidden；`#file` 接收文件上传 |
| **通用模态框** | `#panel`, `#dialog-form`, `#modal-submit`, `#modal-error`, `[data-op="closePanel"]` | 点击 `#modal-submit` 提交后 `#panel` 关闭变为 hidden |
| **首次导入** | `#create` (`[data-op="create"]`), `#drop` (`[data-op="new-file"]`), `#project-name`, `#contest`, `#source`, `[data-op="entry"]` | 初始 `#create` 为 `disabled`；选文件后可点击创建并弹出模型选择框 |
| **项目首页** | `#direct` (`[data-op="direct"]`), `.active-file`, `#deck-preview` (`[data-op="preview-doc"]`), `[data-op="more-files"]`, `[data-op="pick-deck"]` | `#deck-preview` 内渲染幻灯片提取文本；`.active-file` 内含版本号如 `V2` |
| **顶栏导航** | `#navigation [data-key="home\|files\|prep\|records"]`, `[data-op="model"]`, `#project-picker` | 点击对应 `data-key` 准确切换标签页 |
| **设备检查室** | `#talk-limit`, `#qa-limit`, `#people`, `#capture-mode`, `#test-device` (`[data-op="devices"]`), `#preview-feed`, `#read-q`, `#transcribe`, `#screening`, `#consent`, `#consent-label`, `#begin-take` (`[data-op="begin"]`) | 打开模型弹窗关闭后 `#talk-limit` 已填数值不可丢失；2 人时 `#consent-label` 含 `"全体成员"`；未勾 `#consent` 时 `#begin-take` 禁用 |
| **重练回看头** | `.prior`, `#prior-toggle` (`[data-op="previous"]`), `#prior-media`, `#previous-take` | 点击 `[data-op="previous"]` 加载上次片段音视频 `#previous-take` 与转写文本；切换 `#capture-mode` 为 `text` 时卸载 `#previous-take` |
| **现场录制台** | `.record-state.recording`, `#elapsed`, `#time-left`, `#end-talk` (`[data-op="end-talk"]`), `#end-defense` (`[data-op="end-defense"]`), `#manual-answer`, `#speaker`, `#self`, `[data-op="prev"]`, `[data-op="next"]` | 汇报阶段 `#end-talk` 可见、`#question` 不可见、**`.cite:visible` 数量必须为 0**、**`#tools:visible` 数量必须为 0** |
| **评委质询台** | `.scene-qa`, `.magnified`, `[data-op="magnify"]`, `#question`, `#reread` (`[data-op="reread"]`), `#reply` (`[data-op="reply"]`), `[data-op="skip"]`, `[data-op="listen-answer"]` | 点击 `[data-op="magnify"]` 为 `.scene-qa` 切换 `.magnified` 类；提交 `#reply` 后平滑刷新下一题 `#question` |
| **复盘审片室** | `.judgment`, `#replay`, `.chapter` (`[data-op="locate"]`), `#player`, `#page-status`, `#review-slide`, `#assessment`, `.spoken`, `.compare-takes`, `#sync-notice`, `.log-row`, `[data-op="change-section"]`, `#edit-type`, `[data-op="retry-piece"]`, `[data-op="correct"]`, `[data-op="all-takes"]`, `[data-op="remove-take"]` | **`.chapter` 仅用于章节列表项**（时间轴块用 `.tl-seg`），保证 `.chapter` 计数严格等于章节数；点击 `.chapter` 同步跳转 `#player.currentTime` 并更新 `#page-status`（含 `V1`、`幻灯片 2`）；校对表单文本框保持 `textarea[name="word0"]` |
| **分步准备与题库** | `[data-key="check\|outline\|time\|qa"]`, `#outline-form input`, `#outline-form button.primary`, `#time-form input[name="minutes"]`, `#time-form .primary`, `[data-op="filter"][data-key="all\|history\|predicted\|onsite\|focus"]`, `.bank-list`, `.bank-question`, `.bank-question.picked`, `[data-op="pick"]`, `[data-op="import-qa"]`, `[data-op="go-to-question"]` | 切到 `onsite` 时 `.bank-list` 隐藏并显示 `[data-op="go-to-question"]`；附加实验核验后绝不能静默覆盖用户已手动选定的首问 `.bank-question.picked` |
| **三大扩展工具** | `#tools` (`#research`, `#audit-entry`, `#observe`), `#research-lab` (`#research-goal`), `#watch` (`#load-cues`, `#clip-label`, `#cue-text`, `#parse`, `[data-choose]`), `#audit` (`#target`, `#pairs`, `#attach`) | `#research` 打开研究弹窗且按 `Escape` 可关闭；字幕解析选择与实验复算 `#attach` 正常写入题库 |
