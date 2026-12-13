// polyfill.js - Node.js v26+ 运行时垫片，修复已废弃 Buffer.SlowBuffer 引起的 Next 12 异常
const buffer = require('buffer');
if (!buffer.SlowBuffer) {
  buffer.SlowBuffer = buffer.Buffer;
}

const normalizedPath = __filename.replace(/\\/g, '/');
if (!process.env.NODE_OPTIONS || !process.env.NODE_OPTIONS.includes(normalizedPath)) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} -r "${normalizedPath}"`.trim();
}
