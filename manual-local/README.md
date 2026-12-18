# 下一站：上岸 · 本地人工翻译（独立验证版）

本工具仅处理人主动输入的文本与明确选取的本地音频。不读取 Signal 数据库，不关联账号，不自动收发消息。图片、语音播放交由官方通信客户端。转写文本显示在原文区域，用户可核对后手动翻译。

## Windows 11 使用准备

1. 安装带 Tk 的 Python 3.12（官方 Windows 安装程序默认包含 Tk）。
2. 准备此前项目已验证的 llama.cpp CPU 版（b13075）的 llama-server.exe 和同目录依赖，以及 TranslateGemma 4B Q4_K_M GGUF。程序会核对模型大小及 SHA-256。只从可信发布渠道取得程序。
3. 如需语音转写，在单独的 Python 虚拟环境中安装 `faster-whisper`，并提前准备完整的多语言 Whisper CTranslate2 模型目录（包含 model.bin、config.json、tokenizer.json；推荐 CPU int8）。下载模型和安装依赖需要网络；程序运行时只接受本地模型。
4. 在此目录打开终端，运行 `python app.py`。选择本地推理程序、翻译模型及语音模型目录。
5. 输入文字、选择翻译方向并点击翻译；或者选择有权处理的本地音频，转写后核对原文，再选择翻译。
6. 在消息客户端中手动查看媒体、核对并发送消息。不自动发送、不扫描聊天记录。

安装可选语音依赖的示例（在 Python 虚拟环境内）：`python -m pip install faster-whisper`。官方说明：https://github.com/SYSTRAN/faster-whisper

## 验证

`python -m unittest -v`（本地模拟后端的独立逻辑测试）。

本目录当前是独立源码验证版，不含模型、Python、推理运行库或安装程序。此前项目的真实 TranslateGemma CPU 测试不代表此版本已进行端到端测试。真实 Windows GUI、真实 Whisper 转写、真实文字翻译、长音频性能与安装流程仍需验证。现有项目聊天数据不受影响。
