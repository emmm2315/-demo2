# 答练 · AI 赛事答辩训练 Demo

在 Windows 安装 Python 3.10+ 后双击 start.bat，在浏览器访问 http://127.0.0.1:18765 。首次缺少依赖时自动安装 pypdf。关闭命令行窗口可停止服务。

点击“填入示例项目”或导入文件，核对提取内容后生成题库。填写负责人并下载分工手册。选择评委和时长后进入训练，提交陈述和各轮回答，下载报告。刷新页面会清空本轮内容。

## 运行模式

默认本地规则模式使用预设考点、关键词和句子匹配，不含官方评分标准、真实历届题库或向量检索。仅解析文本，扫描件请先自行转文字。支持 DOCX 和 PPTX，不支持旧版 DOC 和 PPT。

如需调用模型，在同一个 PowerShell 窗口设置以下环境变量并重新启动服务。

```powershell
$env:LLM_API_KEY = '替换为密钥'
$env:LLM_URL = 'https://api.openai.com/v1/chat/completions'
$env:LLM_MODEL = 'gpt-4o-mini'
python server.py
```

可换用兼容 Chat Completions 的接口。启用后会将材料前 16000 个字符以及对应训练实录发给服务商。调用失败会提示并回退规则模式。浏览器语音识别可能联网，需要授权麦克风。请等待文字转写完成再提交。静音阈值为 1.2 秒，超时文本以倒计时归零后的追加内容估算，回改前文时可能无法标记。

开发自测可在服务启动并安装 Python Playwright 和 Edge 后执行 python smoke.py。
