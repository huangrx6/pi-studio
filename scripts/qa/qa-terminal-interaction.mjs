/** Real Electron keyboard, shell and paste-preview QA on macOS. Build first. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { openToolPanel } from './fixtures/tool-panel.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa', 'terminal-experience');
const profile = await realpath(await mkdtemp(path.join(tmpdir(), 'pi-terminal-interaction-')));
await mkdir(output, { recursive: true });
await writeFile(path.join(profile, '.zshrc'), "bindkey -e\nPROMPT='STUDIO_QA_PROMPT> '\n");
const env = {
  ...process.env, PI_WORKSPACE: profile, PI_STUDIO_USER_DATA: profile,
  PI_STUDIO_DB: path.join(profile, 'studio.sqlite'), ZDOTDIR: profile, SHELL: '/bin/zsh',
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.PI_STUDIO_DEV;

let app;
try {
  app = await _electron.launch({ args: [root, '--use-mock-keychain'], env });
  const main = await app.firstWindow();
  await main.locator('.app').waitFor();
  await main.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ quitPolicy: 'clear' }));
  const panel = await openToolPanel(app, main);
  await panel.emulateMedia({ reducedMotion: 'reduce' });
  const errors = [];
  panel.on('pageerror', error => errors.push(error.message));
  await panel.evaluate(() => {
    window.qaTerminalOutput = '';
    window.piApi.onTerminalEvent(event => {
      if (event.type === 'data') window.qaTerminalOutput += event.data;
    });
  });
  const start = await panel.getByRole('button', { name: '新终端', exact: true }).evaluate(button => {
    const start = performance.now();
    const observer = new MutationObserver(() => {
      if (document.querySelector('.terminal-live-state.is-running')?.textContent !== '运行中') return;
      window.qaTerminalRunningMs = Math.round(performance.now() - start);
      observer.disconnect();
    });
    observer.observe(document.body, { subtree: true, characterData: true, childList: true, attributes: true });
    button.click();
    return start;
  });
  await panel.waitForFunction(() => window.qaTerminalOutput.includes('STUDIO_QA_PROMPT>'));
  const startup = await panel.evaluate(start => Math.round(performance.now() - start), start);
  await panel.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
  const running = await panel.evaluate(() => window.qaTerminalRunningMs);
  await panel.keyboard.type("printf '%s\\n' qa_line");
  await panel.keyboard.press('Home');
  await panel.keyboard.type('true && ');
  await panel.keyboard.press('End');
  await panel.keyboard.type('_edges');
  await panel.keyboard.press('Enter');
  await panel.waitForFunction(() => /\r\nqa_line_edges\r\n/.test(window.qaTerminalOutput));

  const input = panel.locator('.xterm-helper-textarea');
  const paste = text => input.evaluate((target, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  const dialog = panel.getByRole('dialog', { name: '粘贴预览' });
  const preview = dialog.getByRole('region', { name: '将粘贴的内容' });
  const confirm = dialog.getByRole('button', { name: '粘贴到终端' });
  const cancel = dialog.getByRole('button', { name: '取消', exact: true });
  await paste('short_paste_probe');
  await panel.waitForFunction(() => window.qaTerminalOutput.includes('short_paste_probe'));
  assert.equal(await dialog.count(), 0);
  await panel.keyboard.press('Control+u');

  const multiline = Array.from({ length: 60 }, (_, index) => `# QA_MULTILINE_${index + 1}`).join('\n');
  const colors = [];
  for (const theme of ['light', 'dark']) {
    await panel.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await paste(multiline);
    await dialog.waitFor();
    assert.equal(await preview.textContent(), multiline);
    assert.equal(await cancel.evaluate(button => document.activeElement === button), true);
    assert.equal(await panel.evaluate(() => window.qaTerminalOutput.includes('QA_MULTILINE_60')), false);
    assert.equal(await preview.evaluate(pre => pre.scrollHeight > pre.clientHeight), true);
    const buttonBounds = await confirm.boundingBox();
    await preview.evaluate(pre => { pre.scrollTop = pre.scrollHeight; });
    const scrolledButtonBounds = await confirm.boundingBox();
    assert.ok(buttonBounds && scrolledButtonBounds && Math.abs(scrolledButtonBounds.y - buttonBounds.y) < 1,
      'scrolling the preview does not move the actions');
    colors.push(await preview.evaluate(pre => getComputedStyle(pre).backgroundColor));
    await panel.screenshot({ path: path.join(output, `paste-${theme}.png`), animations: 'disabled', scale: 'css' });
    if (theme === 'light') await panel.keyboard.press('Escape');
    else await confirm.click();
    await dialog.waitFor({ state: 'detached' });
    await panel.waitForFunction(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
  }
  assert.notEqual(colors[0], colors[1]);
  await panel.waitForFunction(() => window.qaTerminalOutput.includes('QA_MULTILINE_60'));
  await panel.keyboard.press('Control+u');
  await paste('# QA_TRAILING_NEWLINE\n');
  await dialog.waitFor();
  await cancel.click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await panel.evaluate(() => window.qaTerminalOutput.includes('QA_TRAILING_NEWLINE')), false);
  assert.deepEqual(errors, []);
  console.log(`Open to running: ${running} ms. Prompt ready: ${startup} ms. Home/End, paste cancellation, confirmed paste, and light/dark scrolling passed.`);
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
