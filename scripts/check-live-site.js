// Run after Pages finishes publishing. No guest codes or database writes.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const root = new URL('https://karchensky.github.io/Wedding/');
const checked = new Set();

async function checkAsset(relative) {
    const url = new URL(relative, root);
    if (url.origin !== root.origin || checked.has(url.href)) return;
    checked.add(url.href);
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    assert.equal(response.status, 200, relative + ' returned ' + response.status);
    const file = relative.split('?')[0] || 'index.html';
    const expected = readFileSync(path.join(__dirname, '..', file), 'utf8');
    const normalize = text => text.replace(/\r\n/g, '\n').trim();
    assert.ok(normalize(await response.text()) === normalize(expected), file + ' differs from local release');
    console.log('Verified', file);
    return expected;
}

async function main() {
    for (const page of ['', 'admin.html']) {
        const html = await checkAsset(page);
        for (const [, src, css] of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"|<link rel="stylesheet" href="([^"]+)"/g)) {
            await checkAsset(src || css);
        }
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
