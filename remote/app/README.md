# Pi Studio Mobile App（React Native + Expo SDK 58）

iOS / Android 双端原生远程控制客户端，直接复用 `../protocol`（`@pi-studio/remote-protocol`）的 Noise 端到端加密协议。

## 核心能力

- **系统钥匙串存储（`expo-secure-store`）**：设备静态 X25519 私钥与各主机 `devTok` 保存在 iOS Keychain / Android Keystore（`WHEN_UNLOCKED_THIS_DEVICE_ONLY`）。
- **原生相机扫码（`expo-camera`）**：直接扫描桌面端「远程控制 → 发起配对」二维码，本地解析 128 位配对秘密并发起 `Noise_XXpsk0` 握手。
- **6 套槽位式插画主题包**：支持「极简浅白」「极简深邃」「暖纸漫画」「柔光流体」「撞色看板」「翡翠暗夜」一键切换，共用一套稳定布局骨架并内置 12 张专属插画。
- **桌面级对话流式体验**：同一轮问答自动聚合为单个 AI 回复、工具调用与结果按 `toolCallId` 合并折叠、思考过程 Markdown 渲染与限高防塌陷预览、无冲突吸底滚动、二合一发送/停止按钮、会话工作区（Todo 清单与本轮 Turn Diff）以及低风险工具审批。
- **触觉反馈与剪贴板（`expo-haptics` / `expo-clipboard`）**：代码块一键复制、审批与中断震动反馈、前后台切换自动重连。

## 本地开发与真机调试

```sh
cd remote/app
npm install
npm run typecheck
npm start
```

- **最快真机预览**：在 iPhone / Android 上安装最新版 **Expo Go（SDK 58）**，扫描终端二维码即可直接运行体验。
- **本地打包原生工程**：
  - iOS：`npx expo prebuild --platform ios && npx expo run:ios`（需要 macOS + Xcode）
  - Android：`npx expo prebuild --platform android && npx expo run:android`（需要 Android SDK）
- **云端构建安装包（无需本地 Xcode / Android Studio）**：使用 `npx eas-cli build --platform android --profile preview` 直接生成 `.apk`，或 `--platform ios` 生成 TestFlight / Ad-Hoc `.ipa`。
