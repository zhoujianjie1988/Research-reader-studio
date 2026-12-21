#!/usr/bin/env node
import { TOOLS, handleToolCall } from './tools.mjs';

const SERVER_INFO = {
  name: 'research-reader-mcp',
  version: '1.0.0',
};

let framingMode = null; // 'content-length' | 'ndjson'
let rxBuffer = Buffer.alloc(0);

function sendMessage(msg) {
  const json = JSON.stringify(msg);
  if (framingMode === 'content-length') {
    const byteLen = Buffer.byteLength(json, 'utf8');
    process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

async function handleJsonRpc(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  const isNotification = id === undefined;

  if (method === 'initialize') {
    if (!isNotification) {
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: {
            tools: {},
          },
          serverInfo: SERVER_INFO,
        },
      });
    }
    return;
  }

  if (method === 'notifications/initialized' || method === 'initialized') {
    return;
  }

  if (method === 'ping') {
    if (!isNotification) {
      sendMessage({ jsonrpc: '2.0', id, result: {} });
    }
    return;
  }

  if (method === 'tools/list') {
    if (!isNotification) {
      sendMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    }
    return;
  }

  if (method === 'tools/call') {
    if (isNotification) return;
    const toolName = params?.name;
    const toolArgs = params?.arguments || {};
    try {
      const result = await Promise.resolve(handleToolCall(toolName, toolArgs));
      const isError = Boolean(result && typeof result === 'object' && result.ok === false);
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError,
        },
      });
    } catch (err) {
      sendMessage({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  ok: false,
                  code: err?.code || 'TOOL_ERROR',
                  message: err?.message || String(err),
                },
                null,
                2
              ),
            },
          ],
          isError: true,
        },
      });
    }
    return;
  }

  if (!isNotification) {
    sendMessage({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`,
      },
    });
  }
}

function processBuffer() {
  while (rxBuffer.length > 0) {
    // Strip leading CR/LF between messages
    if (framingMode !== 'content-length') {
      let start = 0;
      while (start < rxBuffer.length && (rxBuffer[start] === 0x0d || rxBuffer[start] === 0x0a)) {
        start += 1;
      }
      if (start > 0) {
        rxBuffer = rxBuffer.subarray(start);
        if (rxBuffer.length === 0) return;
      }
    }

    if (framingMode === null) {
      const preview = rxBuffer.subarray(0, Math.min(rxBuffer.length, 32)).toString('ascii');
      if (/^Content-Length:/i.test(preview)) {
        framingMode = 'content-length';
      } else if (preview.startsWith('{') || preview.startsWith('[')) {
        framingMode = 'ndjson';
      } else if (rxBuffer.length < 16) {
        // Wait for more bytes to distinguish framing
        return;
      } else {
        framingMode = 'ndjson';
      }
    }

    if (framingMode === 'content-length') {
      const headerEnd = rxBuffer.indexOf('\r\n\r\n');
      const altHeaderEnd = headerEnd === -1 ? rxBuffer.indexOf('\n\n') : -1;
      const sepIdx = headerEnd !== -1 ? headerEnd : altHeaderEnd;
      const sepLen = headerEnd !== -1 ? 4 : 2;
      if (sepIdx === -1) return;

      const headerText = rxBuffer.subarray(0, sepIdx).toString('ascii');
      const lenMatch = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (!lenMatch) {
        rxBuffer = rxBuffer.subarray(sepIdx + sepLen);
        sendMessage({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Missing Content-Length header' },
        });
        continue;
      }
      const contentLen = parseInt(lenMatch[1], 10);
      const totalLen = sepIdx + sepLen + contentLen;
      if (rxBuffer.length < totalLen) return;

      const bodyBuf = rxBuffer.subarray(sepIdx + sepLen, totalLen);
      rxBuffer = rxBuffer.subarray(totalLen);

      let parsed;
      try {
        parsed = JSON.parse(bodyBuf.toString('utf8'));
      } catch (err) {
        sendMessage({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${err.message}` },
        });
        continue;
      }
      void handleJsonRpc(parsed);
    } else {
      const nlIdx = rxBuffer.indexOf(0x0a);
      if (nlIdx === -1) return;
      const line = rxBuffer.subarray(0, nlIdx).toString('utf8').trim();
      rxBuffer = rxBuffer.subarray(nlIdx + 1);
      if (!line) continue;

      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (err) {
        sendMessage({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: `Parse error: ${err.message}` },
        });
        continue;
      }
      void handleJsonRpc(parsed);
    }
  }
}

process.stdin.on('data', (chunk) => {
  rxBuffer = Buffer.concat([rxBuffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
  processBuffer();
});

process.stdin.on('error', () => {
  process.exit(0);
});

process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') {
    process.exit(0);
  }
});
