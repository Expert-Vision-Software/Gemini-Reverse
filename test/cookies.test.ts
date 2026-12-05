import type { AddressInfo } from 'node:net';
import type { GeminiCookies } from '../index.js';

import assert from 'node:assert';
import http from 'node:http';

import { Gemini } from '../index.js';
import { RPCData } from '../src/types/model.js';

const INIT_HTML = '<!doctype html><html><body><script>window.WIZ_global_data = '
    + JSON.stringify({
        SNlM0e: 'fixture-snlm0e-token',
        cfb2h: 'boq_assistant-bard-web-server_fixture',
        FdrFJe: '-1',
        TuX5cc: 'en-US',
        qKIAYe: 'feeds/fixture',
    })
    + ';</script></body></html>';

const BATCH_BODY = ")]}'\n\n[[\"wrb.fr\",null,null,null,null,\"generic\"]]";

const FULL_COOKIES: GeminiCookies = {
    '__Secure-1PSID': 'fixture-1psid',
    '__Secure-1PSIDTS': 'fixture-1psidts',
    'OSID': 'fixture-osid',
    '__Secure-OSID': 'fixture-secure-osid',
    'APISID': 'fixture-apisid',
    'SAPISID': 'fixture-sapisid',
    'LSID': 'fixture-lsid',
};

interface CapturedRequest {
    method: string;
    url: string;
    cookie: string | undefined;
    rawCookieHeaders: string[];
}

function expectedCookieHeader(cookies: GeminiCookies) {
    return Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; ');
}

async function startFixtureServer() {
    const requests: CapturedRequest[] = [];
    const server = http.createServer((req, res) => {
        const rawCookieHeaders: string[] = [];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
            if (req.rawHeaders[i].toLowerCase() === 'cookie') rawCookieHeaders.push(req.rawHeaders[i + 1]);
        }
        requests.push({
            method: req.method || '',
            url: req.url || '',
            cookie: req.headers.cookie,
            rawCookieHeaders,
        });

        const url = req.url || '';
        if (url.startsWith('/init')) {
            res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            res.end(INIT_HTML);
            return;
        }
        if (url.startsWith('/batchexecute')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(BATCH_BODY);
            return;
        }
        if (url.startsWith('/generate')) {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end();
            return;
        }
        res.writeHead(404);
        res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    return { server, port, requests };
}

function endpointsFor(port: number) {
    const base = `http://127.0.0.1:${port}`;
    return {
        GOOGLE: base,
        INIT: `${base}/init`,
        BATCH_EXEC: `${base}/batchexecute`,
        GENERATE: `${base}/generate`,
    };
}

async function captureWarnings(fn: () => Promise<void>): Promise<string[]> {
    const messages: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => {
        messages.push(args.map(String).join(' '));
    };
    try {
        await fn();
    } finally {
        console.warn = original;
    }
    return messages;
}

function assertSingleCookieHeader(request: CapturedRequest, cookies: GeminiCookies) {
    assert.strictEqual(request.rawCookieHeaders.length, 1, `${request.method} ${request.url} should send exactly one Cookie header`);
    assert.strictEqual(request.cookie, expectedCookieHeader(cookies), `${request.method} ${request.url} should compose every jar entry into the Cookie header`);
}

async function testFullCookieMapComposesSingleHeader() {
    const { server, port, requests } = await startFixtureServer();
    try {
        const client = new Gemini({ cookies: FULL_COOKIES, endpoints: endpointsFor(port) });

        assert.deepStrictEqual(client.cookies, FULL_COOKIES, 'constructor should retain the full cookie map untouched');
        assert.strictEqual(client._guest, false, 'a map with __Secure-1PSID must enable authenticated mode');

        await client.init();
        await client._batchExecute([new RPCData({ rpcid: 'MaZiqc', payload: '[]' })]);

        client._ready = true;
        client.accessToken = 'fixture-access-token';
        const stream = client._stream({ prompt: 'hello', chat: null, deep_research: false, fileData: null, ss: null });
        await assert.rejects(() => stream.next(), /Stream interrupted|truncated/);

        const init = requests.find(r => r.method === 'GET' && r.url.startsWith('/init'));
        const batch = requests.find(r => r.method === 'POST' && r.url.startsWith('/batchexecute'));
        const generate = requests.find(r => r.method === 'POST' && r.url.startsWith('/generate'));

        assert.ok(init, 'init request should be captured');
        assert.ok(batch, 'batchexecute request should be captured');
        assert.ok(generate, 'generate request should be captured');

        assertSingleCookieHeader(init, FULL_COOKIES);
        assertSingleCookieHeader(batch, FULL_COOKIES);
        assertSingleCookieHeader(generate, FULL_COOKIES);
    } finally {
        server.close();
    }
    console.log('  PASS init, batchexecute and generate each send the full jar as one Cookie header');
}

async function testSecure1psidOnlyStaysBackwardCompatible() {
    const { server, port } = await startFixtureServer();
    try {
        const client = new Gemini({ secure_1psid: 'fixture-1psid-only', endpoints: endpointsFor(port) });
        assert.deepStrictEqual(client.cookies, { '__Secure-1PSID': 'fixture-1psid-only' });
        assert.strictEqual(client._guest, false, 'secure_1psid must still enable authenticated mode');

        const warnings = await captureWarnings(() => client.init());
        assert.strictEqual(warnings.length, 1, 'an OSID-less authenticated jar should warn once during init');
        assert.match(warnings[0], /OSID/, 'warning should name the missing OSID cookie');
    } finally {
        server.close();
    }
    console.log('  PASS secure_1psid-only construction still works and warns about the missing OSID at init');
}

async function testCookieMapOverridesSecure1psid() {
    const client = new Gemini({
        secure_1psid: 'legacy-1psid',
        cookies: { '__Secure-1PSID': 'map-1psid', 'OSID': 'map-osid' },
    });

    assert.strictEqual(client.cookies['__Secure-1PSID'], 'map-1psid', 'cookies map should win over the legacy option');
    assert.strictEqual(client.cookies['OSID'], 'map-osid', 'other map entries should be retained');
    console.log('  PASS cookies map overrides secure_1psid while retaining the rest of the jar');
}

async function testSecureOsidDoesNotSubstituteForHostOnlyOsid() {
    const { server, port } = await startFixtureServer();
    try {
        const client = new Gemini({
            cookies: {
                '__Secure-1PSID': 'fixture-1psid',
                '__Secure-OSID': 'fixture-secure-osid',
                'APISID': 'fixture-apisid',
                'SAPISID': 'fixture-sapisid',
                'LSID': 'fixture-lsid',
            },
            endpoints: endpointsFor(port),
        });
        assert.strictEqual(client._guest, false);

        const warnings = await captureWarnings(() => client.init());
        assert.strictEqual(warnings.length, 1, '__Secure-OSID alone must not satisfy the host-only OSID requirement');
        assert.match(warnings[0], /OSID/, 'warning should name the missing OSID cookie');
    } finally {
        server.close();
    }
    console.log('  PASS __Secure-OSID does not substitute for the host-only OSID');
}

async function testSecondaryBindingWithoutPsidtsDoesNotWarn() {
    const { server, port } = await startFixtureServer();
    try {
        const client = new Gemini({
            cookies: {
                '__Secure-1PSID': 'fixture-1psid',
                'OSID': 'fixture-osid',
                'APISID': 'fixture-apisid',
                'SAPISID': 'fixture-sapisid',
                'LSID': 'fixture-lsid',
            },
            endpoints: endpointsFor(port),
        });

        const warnings = await captureWarnings(() => client.init());
        assert.strictEqual(warnings.length, 0, '__Secure-1PSIDTS should be optional while the secondary binding is live');
    } finally {
        server.close();
    }
    console.log('  PASS missing __Secure-1PSIDTS does not warn when OSID and the secondary binding are present');
}

async function testNoWarningWhenOsidPresent() {
    const { server, port } = await startFixtureServer();
    try {
        const client = new Gemini({ cookies: FULL_COOKIES, endpoints: endpointsFor(port) });
        assert.strictEqual(client._guest, false);

        const warnings = await captureWarnings(() => client.init());
        assert.strictEqual(warnings.length, 0, 'a jar with a host-only OSID should not warn');
    } finally {
        server.close();
    }
    console.log('  PASS full cookie map with OSID does not warn');
}

async function testGuestModeDoesNotWarn() {
    const { server, port } = await startFixtureServer();
    try {
        const client = new Gemini({ endpoints: endpointsFor(port) });
        assert.strictEqual(client._guest, true);
        assert.deepStrictEqual(client.cookies, {});

        const warnings = await captureWarnings(() => client.init());
        assert.strictEqual(warnings.length, 0, 'guest mode has no authenticated jar to warn about');
    } finally {
        server.close();
    }
    console.log('  PASS guest mode does not warn about OSID');
}

async function main() {
    console.log('Running cookie contract tests...\n');

    await testFullCookieMapComposesSingleHeader();
    await testSecure1psidOnlyStaysBackwardCompatible();
    await testCookieMapOverridesSecure1psid();
    await testSecureOsidDoesNotSubstituteForHostOnlyOsid();
    await testSecondaryBindingWithoutPsidtsDoesNotWarn();
    await testNoWarningWhenOsidPresent();
    await testGuestModeDoesNotWarn();

    console.log('\nAll tests passed!');
}

main().catch((e) => {
    console.error('TEST FAILED:', e);
    process.exit(1);
});
