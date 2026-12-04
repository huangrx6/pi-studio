/**
 * 终端 shell integration：让 zsh / bash / fish 用 OSC 133 标出「命令开始 / 命令结束 / 退出码」
 * 并通过 OSC 7 上报当前工作目录。
 *
 * 终端本身只看到字节流，分不清哪一行是命令、哪一段是输出。有了这些标记，
 * 渲染层才能做失败高亮、命令间跳转、复制单条命令输出以及把失败命令一键交给 AI 排查。
 *
 * 不碰用户的 ~/.zshrc、~/.bashrc 或 ~/.config/fish：把启动文件写进 Studio 自己的
 * 托管目录，再在内部 source 用户原有配置；关闭开关即完全恢复原状。
 */

const fs = require('node:fs');
const path = require('node:path');
const { STUDIO_MANAGED_DATA_DIR } = require('../../core/studio-paths.cjs');

const SUPPORTED_SHELLS = new Set(['zsh', 'bash', 'fish']);
const preparedZshDirectories = new Set();

/** zsh hook：用 add-zsh-hook 叠加，不覆盖用户自己的 preexec/precmd。 */
const ZSH_INTEGRATION_SCRIPT = `# Pi Studio 终端集成（由 Pi Studio 生成，请勿手动修改）
# 通过 add-zsh-hook 叠加钩子，和 p10k、starship 这类 prompt 框架共存。
if [[ -o interactive ]]; then
  autoload -Uz add-zsh-hook 2>/dev/null

  _pi_studio_preexec() {
    printf '\\033]133;C\\007'
  }

  _pi_studio_precmd() {
    local exit_code=$?
    printf '\\033]133;D;%s\\007' "$exit_code"
    printf '\\033]133;A\\007'
    # 目录名可能含 ESC/BEL：直接进 OSC 7 会让仓库名获得终端控制面。
    local safe_pwd="\${PWD//[[:cntrl:]]/}"
    printf '\\033]7;file://%s%s\\007' "\${HOST:-localhost}" "$safe_pwd"
  }

  add-zsh-hook preexec _pi_studio_preexec 2>/dev/null
  add-zsh-hook precmd _pi_studio_precmd 2>/dev/null
fi
`;

function zshUserStartupFile(name) {
  return `# Pi Studio 生成：在用户原有的 ZDOTDIR 环境下加载启动文件。
_pi_studio_managed_zdotdir="$ZDOTDIR"
if [[ -n "\${PI_STUDIO_USER_ZDOTDIR:-}" ]]; then
  export ZDOTDIR="$PI_STUDIO_USER_ZDOTDIR"
else
  unset ZDOTDIR
fi
if [[ "\${ZDOTDIR:-$HOME}" != "$_pi_studio_managed_zdotdir" && -f "\${ZDOTDIR:-$HOME}/${name}" ]]; then
  source "\${ZDOTDIR:-$HOME}/${name}"
fi
export PI_STUDIO_USER_ZDOTDIR="\${ZDOTDIR:-}"
export ZDOTDIR="$_pi_studio_managed_zdotdir"
unset _pi_studio_managed_zdotdir
`;
}

const restoreZshDirectory = `if [[ -n "\${PI_STUDIO_USER_ZDOTDIR:-}" ]]; then
  export ZDOTDIR="$PI_STUDIO_USER_ZDOTDIR"
else
  unset ZDOTDIR
fi
`;

// hook 前后各挂一次：用户配置可能重置 precmd 链，add-zsh-hook 对同一函数是幂等的。
const ZSHRC = `# Pi Studio 生成：挂上集成钩子，再加载用户自己的 .zshrc
if [[ -f "\${PI_STUDIO_SHELL_INTEGRATION:-}" ]]; then
  source "\${PI_STUDIO_SHELL_INTEGRATION}"
fi
${zshUserStartupFile('.zshrc')}
if [[ -f "\${PI_STUDIO_SHELL_INTEGRATION:-}" ]]; then
  source "\${PI_STUDIO_SHELL_INTEGRATION}"
fi

# xterm can send either form depending on cursor mode. Only fill gaps in ZLE.
() {
  emulate -L zsh
  local keymap sequence index
  local -a keys widgets bindings
  keys=($'\\e[H' $'\\eOH' $'\\e[F' $'\\eOF')
  widgets=(beginning-of-line beginning-of-line end-of-line end-of-line)
  for keymap in emacs viins vicmd main; do
    bindings=("\${(@f)$(for sequence in "\${keys[@]}"; do bindkey -M "$keymap" "$sequence" 2>/dev/null; done)}")
    for (( index = 1; index <= \${#keys}; index++ )); do
      if [[ "\${bindings[index]}" == *' undefined-key' ]]; then
        bindkey -M "$keymap" "\${keys[index]}" "\${widgets[index]}"
      fi
    done
  done
}
if [[ ! -o login ]]; then
${restoreZshDirectory}fi
`;

const ZSH_FILES = {
  'integration.zsh': ZSH_INTEGRATION_SCRIPT,
  '.zshenv': zshUserStartupFile('.zshenv'),
  '.zprofile': zshUserStartupFile('.zprofile'),
  '.zshrc': ZSHRC,
  '.zlogin': zshUserStartupFile('.zlogin') + restoreZshDirectory,
  '.zlogout': zshUserStartupFile('.zlogout'),
};

/** bash 启动与钩子脚本：先加载登录/交互配置，再通过 DEBUG trap 与 PROMPT_COMMAND 发出 OSC 133/7。 */
const BASH_INIT_SCRIPT = `# Pi Studio bash 终端集成（由 Pi Studio 生成，请勿手动修改）
if [ -f /etc/profile ]; then
  source /etc/profile
fi
if [ -f "$HOME/.bash_profile" ]; then
  source "$HOME/.bash_profile"
elif [ -f "$HOME/.bash_login" ]; then
  source "$HOME/.bash_login"
elif [ -f "$HOME/.profile" ]; then
  source "$HOME/.profile"
fi
if [ -f "$HOME/.bashrc" ]; then
  source "$HOME/.bashrc"
fi

if [[ $- == *i* ]]; then
  __pi_studio_in_cmd=0

  __pi_studio_preexec() {
    if [[ "$BASH_COMMAND" == "__pi_studio_precmd"* ]]; then
      return
    fi
    if [[ "$__pi_studio_in_cmd" -eq 0 ]]; then
      __pi_studio_in_cmd=1
      printf '\\033]133;C\\007'
    fi
  }

  __pi_studio_precmd() {
    local exit_code=$?
    if [[ "$__pi_studio_in_cmd" -eq 1 ]]; then
      printf '\\033]133;D;%s\\007' "$exit_code"
      __pi_studio_in_cmd=0
    fi
    printf '\\033]133;A\\007'
    local safe_pwd="\${PWD//[[:cntrl:]]/}"
    printf '\\033]7;file://%s%s\\007' "\${HOSTNAME:-localhost}" "$safe_pwd"
  }

  trap '__pi_studio_preexec' DEBUG
  if [[ -n "\${PROMPT_COMMAND:-}" ]]; then
    PROMPT_COMMAND="__pi_studio_precmd; \${PROMPT_COMMAND}"
  else
    PROMPT_COMMAND="__pi_studio_precmd"
  fi
fi
`;

/** fish 事件钩子：原生支持 fish_preexec / fish_postexec / fish_prompt，不修改用户配置目录。 */
const FISH_INTEGRATION_SCRIPT = `# Pi Studio fish 终端集成（由 Pi Studio 生成，请勿手动修改）
if status is-interactive
  function __pi_studio_preexec --on-event fish_preexec
    printf '\\033]133;C\\007'
  end

  function __pi_studio_postexec --on-event fish_postexec
    printf '\\033]133;D;%s\\007' $status
  end

  function __pi_studio_prompt --on-event fish_prompt
    printf '\\033]133;A\\007'
    set -l safe_pwd (string replace -ra '[\\x00-\\x1f\\x7f]' '' -- "$PWD")
    printf '\\033]7;file://%s%s\\007' (hostname) "$safe_pwd"
  end
end
`;

function shellBasename(shell) {
  return path.basename(shell || '').replace(/\.exe$/i, '').toLowerCase();
}

/**
 * 写出（或更新）hook 文件，返回需要合并进 PTY 的环境变量补丁与可选启动参数。
 *
 * @param {{ dataDirectory: string, shell: string, shellArgs?: string[], environment?: NodeJS.ProcessEnv, commandTracking?: boolean }} options
 * @returns {{ env: Record<string, string>, args: string[] }}
 */
function shellIntegrationSetup({ dataDirectory, shell, shellArgs = [], environment = process.env, commandTracking = true }) {
  const executable = shellBasename(shell);
  if (!SUPPORTED_SHELLS.has(executable)) {
    return { env: {}, args: shellArgs };
  }

  if (executable === 'zsh') {
    const root = path.join(dataDirectory, STUDIO_MANAGED_DATA_DIR, 'shell', 'zsh');
    try {
      if (!preparedZshDirectories.has(root) || !fs.existsSync(path.join(root, '.zshrc'))) {
        fs.mkdirSync(root, { recursive: true });
        for (const [name, source] of Object.entries(ZSH_FILES)) fs.writeFileSync(path.join(root, name), source);
        preparedZshDirectories.add(root);
      }
    } catch {
      return { env: {}, args: shellArgs };
    }
    return {
      env: {
        ZDOTDIR: root,
        PI_STUDIO_SHELL_INTEGRATION: commandTracking ? path.join(root, 'integration.zsh') : '',
        PI_STUDIO_USER_ZDOTDIR: (environment.ZDOTDIR === root ? environment.PI_STUDIO_USER_ZDOTDIR : environment.ZDOTDIR) || '',
      },
      args: shellArgs,
    };
  }

  if (!commandTracking) return { env: {}, args: shellArgs };

  if (executable === 'bash') {
    const root = path.join(dataDirectory, STUDIO_MANAGED_DATA_DIR, 'shell', 'bash');
    const initFile = path.join(root, 'init.bash');
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(initFile, BASH_INIT_SCRIPT);
    } catch {
      return { env: {}, args: shellArgs };
    }
    // bash 的 --init-file 与 -l/--login 同时出现时会忽略 --init-file，因此由 init.bash
    // 内部按顺序加载 /etc/profile、~/.bash_profile、~/.bashrc，再挂上 OSC 133 钩子。
    const filtered = shellArgs.filter((arg) => arg !== '-l' && arg !== '--login');
    return {
      env: { PI_STUDIO_SHELL_INTEGRATION: initFile },
      args: ['--init-file', initFile, ...filtered],
    };
  }

  if (executable === 'fish') {
    const root = path.join(dataDirectory, STUDIO_MANAGED_DATA_DIR, 'shell', 'fish');
    const scriptFile = path.join(root, 'integration.fish');
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(scriptFile, FISH_INTEGRATION_SCRIPT);
    } catch {
      return { env: {}, args: shellArgs };
    }
    const quoted = `'${scriptFile.replaceAll("'", "'\\''")}'`;
    return {
      env: { PI_STUDIO_SHELL_INTEGRATION: scriptFile },
      args: [...shellArgs, '--init-command', `source ${quoted}`],
    };
  }

  return { env: {}, args: shellArgs };
}

/**
 * 兼容旧调用方：返回仅环境变量补丁（zsh 仍只需环境变量）。
 */
function shellIntegrationEnvironment({ dataDirectory, shell, environment = process.env }) {
  return shellIntegrationSetup({ dataDirectory, shell, environment }).env;
}

module.exports = {
  SUPPORTED_SHELLS,
  shellIntegrationEnvironment,
  shellIntegrationSetup,
};
