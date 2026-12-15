export function summarizeBoardError(message: string) {
  const unsupported = message.match(/The ['"]([^'"\r\n]+)['"] model is not supported when using Codex with a ChatGPT account/i);
  if (unsupported) return '当前 ChatGPT 账号不支持 ' + unsupported[1] + '。请更换 Codex 模型后重试。';
  if (/\b401\b|unauthorized|authentication failed/i.test(message)) return '引擎认证失败，请检查登录状态或密钥。';
  if (/\b429\b|rate limit/i.test(message)) return '请求过于频繁，请稍后重试。';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(message)) return '无法连接到引擎，请检查网络或服务地址。';
  return message.split('\n')[0].trim().slice(0, 140);
}
