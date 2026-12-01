import { spawnSync } from 'node:child_process';
import express from 'express';
import { GasSimulatorEnvironment, type MockUpstreamRequest } from './runtime.ts';

const PORT = Number(process.env.GAS_SIM_PORT || 3001);

function syncLiveHttpUpstream(req: MockUpstreamRequest) {
  const workerScript = `
    (async () => {
      const input = JSON.parse(process.argv[1]);
      const init = {
        method: input.method || 'GET',
        headers: input.headers || {},
        redirect: input.followRedirects ? 'follow' : 'manual',
      };
      if (input.payloadBase64 && init.method !== 'GET' && init.method !== 'HEAD') {
        init.body = Buffer.from(input.payloadBase64, 'base64');
      }
      const res = await fetch(input.url, init);
      const buf = Buffer.from(await res.arrayBuffer());
      const headers = {};
      if (typeof res.headers.getSetCookie === 'function') {
        const sc = res.headers.getSetCookie();
        if (sc.length > 0) headers['Set-Cookie'] = sc;
      }
      res.headers.forEach((v, k) => {
        if (k.toLowerCase() !== 'set-cookie') headers[k] = v;
      });
      process.stdout.write(JSON.stringify({
        status: res.status,
        headers,
        bodyBase64: buf.toString('base64'),
      }));
    })().catch((e) => {
      process.stderr.write(String(e && e.stack ? e.stack : e));
      process.exit(1);
    });
  `;

  const payloadBase64 =
    typeof req.payload === 'string'
      ? Buffer.from(req.payload, 'utf8').toString('base64')
      : req.payload instanceof Uint8Array
        ? Buffer.from(req.payload).toString('base64')
        : undefined;

  const proc = spawnSync(
    process.execPath,
    [
      '-e',
      workerScript,
      JSON.stringify({
        url: req.url,
        method: req.method,
        headers: req.headers,
        payloadBase64,
        followRedirects: req.followRedirects,
      }),
    ],
    { maxBuffer: 32 * 1024 * 1024, timeout: 30000 },
  );

  if (proc.status !== 0) {
    throw new Error(proc.stderr?.toString('utf8') || 'Upstream live fetch failed');
  }

  const parsed = JSON.parse(proc.stdout.toString('utf8')) as {
    status: number;
    headers: Record<string, string | string[]>;
    bodyBase64: string;
  };
  return {
    status: parsed.status,
    headers: parsed.headers,
    body: Buffer.from(parsed.bodyBase64, 'base64'),
  };
}

const GAS_BRIDGE_CLIENT_SCRIPT = `
<script>
(function() {
  function createRunner(successCb, failureCb) {
    function callFn(name, args) {
      fetch('/__gas_rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fnName: name, args: args })
      })
      .then(function(r) { return r.json(); })
      .then(function(payload) {
        if (payload && payload.ok) {
          if (typeof successCb === 'function') successCb(payload.result);
        } else {
          if (typeof failureCb === 'function') failureCb(new Error((payload && payload.error) || 'GAS RPC error'));
        }
      })
      .catch(function(err) {
        if (typeof failureCb === 'function') failureCb(err);
      });
    }
    return new Proxy({}, {
      get: function(_target, prop) {
        if (prop === 'withSuccessHandler') {
          return function(cb) { return createRunner(cb, failureCb); };
        }
        if (prop === 'withFailureHandler') {
          return function(cb) { return createRunner(successCb, cb); };
        }
        return function() {
          callFn(String(prop), Array.prototype.slice.call(arguments));
        };
      }
    });
  }
  window.google = window.google || {};
  window.google.script = { run: createRunner(null, null) };
})();
</script>
`;

const env = new GasSimulatorEnvironment({
  initialScriptProperties: {
    ...(process.env.APP_PASSWORD_HASH ? { APP_PASSWORD_HASH: process.env.APP_PASSWORD_HASH } : {}),
    ...(process.env.FLARESOLVERR_URL ? { FLARESOLVERR_URL: process.env.FLARESOLVERR_URL } : {}),
  },
  upstreamHandler: syncLiveHttpUpstream,
});

const app = express();
app.use(express.json({ limit: '10mb' }));

app.get('/', (_req, res) => {
  const htmlOutput = env.invoke<{ getContent(): string }>('doGet', { parameter: {} });
  let html = htmlOutput.getContent();
  html = html.replace('<head>', `<head>\n${GAS_BRIDGE_CLIENT_SCRIPT}`);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

app.post('/__gas_rpc', (req, res) => {
  try {
    const { fnName, args } = req.body as { fnName?: string; args?: unknown[] };
    const ALLOWED = new Set([
      'gasApiDispatch',
      'gasProxyImageBase64',
      'gasHlsProxy',
      'gasFetchBinaryBase64',
    ]);
    if (!fnName || !ALLOWED.has(fnName)) {
      res.status(400).json({ ok: false, error: `Disallowed GAS RPC function: ${fnName}` });
      return;
    }
    const result = env.invokeRpc(fnName, ...(Array.isArray(args) ? args : []));
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

app.post('/doPost', (req, res) => {
  const out = env.invoke<{ getContent(): string }>('doPost', {
    postData: { contents: JSON.stringify(req.body ?? {}) },
  });
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.send(out.getContent());
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[gas-sim] Simulated Google Apps Script server listening on http://127.0.0.1:${PORT}`);
});
