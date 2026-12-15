/**
 * IPC 注册入口。
 *
 * 每个域一个文件，这里只负责汇总，方便一眼看清主进程暴露了哪些能力：
 *  - system       主题、首屏状态
 *  - sessions     会话、消息、侧边栏
 *  - team         Bot 成员库与项目房间
 *  - plans        项目计划、执行时间预览与运行记录
 *  - files        文件浏览、外部打开
 *  - attachments  附件
 *  - models       模型、提供方、API Key
 *  - usage        本地 Token 用量与模型分布
 *  - settings     通用设置快照
 *  - 按业务注册会话偏好、MCP、技能、扩展与插件配置
 *  - updates      GitHub Release 检查、下载与安装
 *  - terminal     每个窗口独占的交互式 PTY 会话
 *  - runtime-services 只读监听端口与服务进程发现
 *  - git-workspace 当前目录的 Git 分支、提交、改动与 worktree
 *  - browser       内嵌浏览器下载与站点数据
 *  - desktop-control macOS 电脑操控设置、权限与活动日志
 *  - logs          渲染进程错误上报与只读脱敏日志查询
 */

const { registerSystemIpc } = require('./system.cjs');
const { registerNetworkIpc } = require('../domains/network/ipc.cjs');
const { registerConversationIpc } = require('../domains/conversation/ipc-sessions.cjs');
const { registerTeamIpc } = require('../domains/team/ipc.cjs');
const { registerPlanIpc } = require('../domains/plans/ipc.cjs');
const { registerFilesIpc } = require('../domains/workspace/ipc.cjs');
const { registerAttachmentsIpc } = require('../domains/conversation/ipc-attachments.cjs');
const { registerModelsIpc } = require('../domains/models/ipc.cjs');
const { registerUsageIpc } = require('../domains/usage/ipc.cjs');
const { registerSettingsIpc } = require('./settings.cjs');
const { registerConversationSettingsIpc } = require('../domains/conversation/ipc-settings.cjs');
const { registerMcpIpc } = require('../domains/mcp/ipc.cjs');
const { registerSkillsIpc } = require('../domains/skills/ipc.cjs');
const { registerExtensionsIpc } = require('../domains/extensions/ipc.cjs');
const { registerPluginsIpc } = require('../domains/plugins/ipc.cjs');
const { registerToolsIpc } = require('../domains/tools/ipc.cjs');
const { registerHarnessIpc } = require('../domains/harness/ipc.cjs');
const { registerSubagentsIpc } = require('../domains/subagents/ipc.cjs');
const { registerSecretsIpc } = require('../domains/secrets/ipc.cjs');
const { registerModeIpc } = require('../domains/permissions/ipc-mode.cjs');
const { registerTemporaryChatIpc } = require('../domains/temporary-chat/ipc.cjs');
const { registerConfirmIpc } = require('../domains/permissions/ipc-confirm.cjs');
const { registerUpdatesIpc } = require('../domains/updates/ipc.cjs');
const { registerTerminalIpc } = require('../domains/terminal/ipc.cjs');
const { registerRuntimeServicesIpc } = require('../domains/runtime-services/ipc.cjs');
const { registerGitWorkspaceIpc } = require('../domains/git/ipc.cjs');

const { registerBrowserIpc } = require('../domains/browser/ipc.cjs');
const { registerDesktopControlIpc } = require('../domains/desktop-control/ipc.cjs');
const { registerLogsIpc } = require('../domains/logs/ipc.cjs');
const { registerRemoteHostsIpc } = require('../domains/remote-hosts/ipc.cjs');
const { registerRemoteControlIpc } = require('../domains/remote-control/ipc.cjs');
const { registerSpeechIpc } = require('../domains/speech/ipc.cjs');
const { registerNotificationsIpc } = require('../domains/notifications/ipc.cjs');

function registerIpc(waitForStartup) {
  registerSystemIpc(waitForStartup);
  registerNetworkIpc(waitForStartup);
  registerConversationIpc();
  registerTeamIpc();
  registerPlanIpc();
  registerFilesIpc();
  registerAttachmentsIpc();
  registerModelsIpc();
  registerUsageIpc();
  registerSettingsIpc();
  registerConversationSettingsIpc();
  registerMcpIpc();
  registerSkillsIpc();
  registerExtensionsIpc();
  registerPluginsIpc();
  registerToolsIpc();
  registerHarnessIpc();
  registerSubagentsIpc();
  registerSecretsIpc();
  registerModeIpc();
  registerTemporaryChatIpc();
  registerConfirmIpc();
  registerUpdatesIpc();
  registerTerminalIpc();
  registerRuntimeServicesIpc();
  registerGitWorkspaceIpc();
  registerBrowserIpc();
  registerDesktopControlIpc();
  registerLogsIpc();
  registerRemoteHostsIpc();
  registerRemoteControlIpc();
  registerSpeechIpc();
  registerNotificationsIpc();
}

module.exports = { registerIpc };
