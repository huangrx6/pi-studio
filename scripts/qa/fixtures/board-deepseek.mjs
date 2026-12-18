import { readFile } from 'node:fs/promises';

// Live captures stay in .qa. Only reviewed, offline replay samples belong here.
export async function readDeepSeekResponse(name) {
  const file = new URL(`./board-deepseek/${name}.json`, import.meta.url);
  const scene = JSON.parse(await readFile(file, 'utf8'));
  if (scene.version !== 1 || scene.kind !== 'openui' || typeof scene.response !== 'string' || !scene.response.trim()) {
    throw new Error(`Invalid DeepSeek OpenUI fixture: ${file.pathname}`);
  }
  return scene.response;
}
