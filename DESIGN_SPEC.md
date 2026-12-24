# 答练 · V3 视觉与前端工程规范（`DESIGN_SPEC.md`）

> **设计定位**：**Clean Practice Workspace（明快、可信、低干扰的语音答辩工作台）**
> **设计参考**：GitHub Primer（功能色彩令牌分层、1px 边框层级、蓝色焦点环与克制的组件状态）与 Cal.com 开源 UI（浅色卡片、8–14px 圆角、单一蓝色主行动色、清晰的表单与列表节奏）。
> **落地状态**（2026-12-23）：V3 已全面替换 V2 的“暖纸 + 暗色导播间 + 黑色主按钮”方案。现场汇报与问答同样采用浅色专注模式。`design/v2-design-preview.html` 仅作为历史原型存档，不再代表当前界面。

---

## 1. 核心原则

1. **简洁明快、单一直觉主色**：全站（含现场 `.onair` 与复盘）使用明亮浅灰蓝画布 + 白色卡片。主行动按钮统一使用品牌蓝 `--primary: #2563eb`，不再使用黑底按钮或深黑导播间；红色仅用于录制指示与破坏性操作，琥珀色用于需要注意的提示，绿色用于已就绪/已核验状态。
2. **令牌分层**：组件只引用功能性令牌（`--surface`、`--ink`、`--ink-secondary`、`--muted`、`--edge`、`--primary` 等），不在业务组件里散落硬编码色值。
3. **减少装饰噪音**：不使用插画海报、AI 评委肖像、径向霓虹光晕或 CTA 末尾装饰箭头。图标统一使用 `ui.mjs` 中的 24×24 线性 SVG（`stroke-width: 1.85`），新增图标必须先登记到 `paths` 表。
4. **语音反馈可见**：语音问答必须让用户明确看到“麦克风是否在工作”和“系统听懂了什么”。问答区包含实时麦克风状态胶囊、音量电平条、实时转写卡片与字数统计，文字在回答过程中按句出现，不需要等整场结束。

---

## 2. 设计令牌（`studio.css`）

```css
:root {
  --paper: #f6f8fc;            /* 页面浅灰蓝画布 */
  --subtle: #eef2f8;           /* 分段器、次级底色 */
  --surface: #ffffff;          /* 卡片、顶栏、弹窗 */
  --hover: #f1f5fb;            /* 悬停底色 */
  --ink: #101828;              /* 主文字 */
  --ink-secondary: #344054;    /* 正文次级 */
  --muted: #667085;            /* 辅助说明 */
  --edge: #e4e7ec;             /* 卡片细边 */
  --edge-strong: #d0d5dd;      /* 输入框与次级按钮边框 */
  --primary: #2563eb;          /* 主行动色 */
  --primary-hover: #1d4ed8;
  --primary-soft: #eff6ff;     /* 选中标签、语音面板浅蓝底 */
  --primary-edge: #bfdbfe;
  --signal-rec: #dc2626;
  --signal-amber: #b54708;
  --signal-amber-bg: #fffaeb;
  --signal-amber-edge: #fedf89;
  --signal-emerald: #067647;
  --signal-emerald-bg: #ecfdf3;
  --signal-emerald-edge: #abefc6;
  --radius-xs: 6px; --radius-sm: 8px; --radius-md: 10px; --radius-lg: 14px; --radius-xl: 18px;
  --font-sans: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', ...;
  --font-mono: ui-monospace, 'SFMono-Regular', Consolas, ...;
}
```

`--booth-*` 变量保留为浅色别名以兼容既有引用，不再使用深色值。

---

## 3. 排版、按钮与组件

- 正文字号 `14px / 1.55`；`h1` 22–28px（字重 750）、`h2` 16.5px、`h3` 14.5px。数字计时、页码、时间戳使用 `--font-mono` 与 `tabular-nums`。
- `.primary`：蓝底白字，悬停 `--primary-hover`，禁用浅蓝灰底 `#dbe4f0`（不靠降低整体透明度表达禁用）。`.soft`：白底 `--edge-strong` 边框。`.link` 与 `.icon-only` 无边框透明底。
- 键盘 `:focus-visible` 使用 `2px` `--blue` 外轮廓 + `2px` 偏移；文本输入获得焦点时叠加 `3px` 浅蓝光晕。
- 徽章 `.tag` 使用圆角胶囊（999px）；`.tag.ink` 用于版本号；`.tag.emerald` / `.tag.amber` 用于状态。
- 弹窗 `<dialog>` 为白底 18px 圆角卡片，头部与底部操作栏 `position: sticky` 固定，保证长表单滚动时提交与取消始终可达。

---

## 4. 各视图结构

### 4.1 全局顶栏与导航
- 桌面：顶栏三列 `品牌 / 居中带图标标签页 (#navigation) / 右侧操作 (.actions)`。`.actions` 包含评委模型状态按钮（内含 `.status-text` 以支持省略号）、项目切换下拉框、手机连接图标按钮与使用说明图标按钮。
- 手机（`≤880px`）：顶栏改为**纯不透明白底**（禁止 `backdrop-filter`，否则它会成为 `position: fixed` 后代的包含块，把底部导航吸进顶栏）。`#navigation` 固定在视口底部形成四格底部标签栏（图标 + 短标签，考虑 `env(safe-area-inset-bottom)`），`main` 预留至少 `104px` 底部内边距。`≤620px` 时模型状态与项目下拉框放到顶栏第二行，不互相挤压。

### 4.2 新建项目、首页与分步准备
- 新建项目：左右双栏卡片 `.first`，左侧上传/粘贴分段器与虚线拖拽框，右侧四步演练说明与本地隐私说明。
- 首页：左侧主讲材料预览 `.active-file`，右侧演练流程卡 `.next-steps`（四步路线 + 开始设备检查 + 用手机练）与最近记录 `.last-record`。
- 分步准备：桌面左侧粘性步骤导航，手机四等分网格 `.prep-nav`（四个标签在 320px 也完整显示、无需横向滚动）；问答练习的筛选分段器与工具簇收在 `.qa-toolbar`，题目为双列卡片 `.bank-question`，手机单列。

### 4.3 设备检查（`.lobby-v3`）
- 左栏采集预览卡：视频框（16:10 深底）、电平条、设备说明、采集模式选择、`#test-device`、设备下拉选择、迷你材料缩略图（标题最多两行）。
- 右栏设置卡：汇报/问答时长、同场人数、评委模型、播报与音色、本机语音转文字（未安装时提供 `#install-asr-btn` 一键安装与进度轮询）、知情同意、主按钮 `#begin-take`。
- 手机端：底部固定 `.lobby-mobile-bar`（状态摘要 + `#begin-take-mobile`），避免用户必须滚到表单底部才能开始。

### 4.4 现场汇报与语音问答（`.onair`）
- 浅色专注模式，桌面满屏单页布局：顶部状态与计时栏（录制红点胶囊 + `#elapsed`、阶段与 `#time-left`、手机/全屏/结束按钮），中部 `.scene`，底部 `.live-bottom` 操作栏。
- 问答桌面布局：左评委卡（标签、音色、声波、题目 `#question`、语音面板 `#voice-panel`、底部次要操作），右材料卡（翻页举证、放大材料 `.magnified`）。单题阶段 `#reply` 与“暂不回答”放在底栏右侧主位置。
- **语音面板 `#voice-panel`**：包含可点击恢复 AudioContext 的 `.mic-pill`（`#mic-state-text`）、`.live-meter` 电平条、`#live-transcript-text` 实时转写与字数统计。界面局部刷新转写文本时不重绘整棵 DOM，避免打断输入、视频预览或 TTS。
- **次要按钮归位**：“补充文字”与“重说本题”位于题目卡底部（与“重播提问”一起），让底部操作栏只保留当前阶段的主决策按钮。`talking` 或 `answering` 之外不渲染空底栏。
- 手机问答顺序：题目与实时转写优先显示在首屏上方，PPT 举证在下方（点“放大材料”可将材料提前）；底部粘性栏只保留大号“暂不回答 / 回答完毕”（主按钮最小高度 46px），输入框字号 `16px` 防止 iOS 自动缩放。

### 4.5 复盘（`.review-*`）
- 保持“结论摘要 `.judgment` → 双监看器回放与时间轴 `.cinema-stage` → 左章节目录 + 右逐字对照 `.review-inspector` → 时间与表达指标”的四段结构。目录在手机端变为横向卡片流，对照区变为单列。

### 4.6 弹窗与手机连接弹窗
- `≤620px` 时 `<dialog>` 变为底部抽屉（贴底、顶部 20px 圆角、底部安全区内边距）。
- 手机连接弹窗由 `ui.mjs` 的 `showMobileModal()` 统一渲染（首页/顶栏/现场均可打开），展示 `/lan-info` 返回的本地 SVG 二维码、地址复制框与 Wi-Fi/证书/浏览器工作区隔离说明。

---

## 5. 语音采集与识别工程契约

1. `AudioWorkletNode` 必须声明 `numberOfOutputs: 1` 并连接静音 `GainNode` 到 `context.destination`，保证音频图被持续拉取；不支持 `AudioWorklet` 时回退 `ScriptProcessorNode`。
2. 摄像头轨中断只触发画面提示与非致命处理，不得停止麦克风或清空 `stream`；麦克风轨中断才进入异常保护。`getUserMedia` 必须带超时（12 秒）与迟到流清理。
3. 客户端按句切分（650ms 静音切句、15 秒上限、前后滚动预读避免切掉起音），语句识别结果通过顺序 Promise 队列送入 `/studio/transcribe`，携带归属片段与代次（`asrGen` / `token`），过期或重说前的结果不写入新答案。
4. 服务端使用常驻 Whisper 子进程复用模型；默认 `language="zh"`、非 VAD 整句解码（客户端已切句并裁剪首尾非发声能量段）、保留温度回退阶梯 `[0, .2, ..., 1]` 与标准重复率阈值（禁止固定 `temperature=0` 引发无限重复幻觉）。
5. 单次转写失败只重试当前音频批次；“跳过本次继续”保留后续问题的语音识别开关，不得把整场 `settings.asr` 永久改成 `false`。

---

## 6. 无障碍、移动端与测试契约

- 尊重 `prefers-reduced-motion: reduce`；跳转链接 `.skip-link` 默认 `opacity: 0` 且不在现场模式显示，仅在键盘焦点时可见。
- 触控设备（`pointer: coarse`）按钮最小高度不小于 40px；所有弹窗、页面在 `320 / 360 / 390 / 414 / 768 / 980 / 1366 / 1440` 宽度下 `document.documentElement.scrollWidth <= innerWidth`。
- 浏览器验证注意：整页拼接截图会把 `position: fixed` 元素绘制在滚动偏移处，验证底部导航必须用普通视口截图并断言 `getBoundingClientRect()` 贴近 `innerHeight`。
- 自动化测试浏览器若需稳定虚拟摄像头，使用 `--use-file-for-fake-video-capture=<y4m>`（Edge 默认 2×2 虚拟摄像头在部分 Windows 环境会自动断流并在重复开启时卡死）。

### `smoke.py` 与 `speech_e2e.py` 依赖的稳定 DOM 标识
- 导航与入口：`[data-op=nav][data-key=...]`、`#direct`、`#create`、`#project-name`、`#contest`、`#drop`、`#source`、`#deck-preview`、`.active-file`。
- 设备检查：`#capture-mode`、`#test-device`、`#preview-feed`、`#device-info`、`#transcribe`、`#screening`、`#read-q`、`#talk-limit`、`#qa-limit`、`#people`、`#consent`、`#consent-label`、`#begin-take`、`#begin-take-mobile`。
- 现场：`#end-talk`、`#question`、`#voice-panel`、`#live-transcript-text`、`#reply`、`[data-op=skip]`、`#manual-answer`、`#end-defense`、`#speaker`、`#page-select`、`.record-state.recording`、`.magnified`。
- 复盘与题库：`#assessment`、`#player`、`#page-status`、`.chapter`、`.judgment`、`.compare-takes`、`.spoken`、`.bank-question`、`.bank-question.picked`、`#tools`。
