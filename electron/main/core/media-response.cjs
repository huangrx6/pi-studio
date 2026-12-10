/**
 * HTTP Range 解析与安全媒体流响应（供背景壁纸、托管封面、计划图标等本地媒体协议共用）。
 */
const fs = require('node:fs');
const { Readable } = require('node:stream');

function parseByteRange(value, size) {
  if (value == null || String(value).trim() === '') return null;
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('媒体文件大小无效');
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(value).trim());
  if (!match || (!match[1] && !match[2]) || size === 0) throw new Error('媒体 Range 无效');

  let start;
  let end;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) throw new Error('媒体 Range 无效');
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
      throw new Error('媒体 Range 无效');
    }
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

async function mediaResponse(request, filePath, mime, cacheControl) {
  const stat = await fs.promises.stat(filePath);
  if (!stat.isFile()) return new Response('Media not found', { status: 404 });

  let range;
  try {
    range = parseByteRange(request.headers.get('range'), stat.size);
  } catch {
    return new Response(null, {
      status: 416,
      headers: {
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes */${stat.size}`,
      },
    });
  }

  const headers = new Headers({
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'Content-Type': mime,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
  });
  let status = 200;
  let start = 0;
  let end = Math.max(0, stat.size - 1);
  if (range) {
    status = 206;
    start = range.start;
    end = range.end;
    headers.set('Content-Range', `bytes ${start}-${end}/${stat.size}`);
  }
  headers.set('Content-Length', String(stat.size === 0 ? 0 : end - start + 1));

  const body = request.method === 'HEAD' || stat.size === 0
    ? null
    : Readable.toWeb(fs.createReadStream(filePath, { start, end }));
  return new Response(body, { status, headers });
}

module.exports = {
  mediaResponse,
  parseByteRange,
};
