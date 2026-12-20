const { readFileSync, writeFileSync } = require('node:fs');
const { resolve, relative, isAbsolute, sep } = require('node:path');
const { randomInt } = require('node:crypto');

const privateDir = resolve(__dirname, '..', 'docs');
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const eventKeys = ['welcome', 'wedding', 'farewell'];

function privatePath(name) {
    const path = resolve(name);
    const fromPrivateDir = relative(privateDir, path);
    if (!fromPrivateDir || fromPrivateDir === '..' || fromPrivateDir.startsWith('..' + sep) || isAbsolute(fromPrivateDir)) {
        throw new Error('Use a path inside the private docs folder.');
    }
    return path;
}

function validateRoster(entries, issued) {
    if (!Array.isArray(entries) || !entries.length || entries.length > 200) {
        throw new Error('The reviewed roster must contain between 1 and 200 invitations.');
    }
    const ids = new Set();
    const codes = new Set();
    for (const [index, entry] of entries.entries()) {
        const { invitation_id, party_name, guests, print_code } = entry;
        const id = typeof invitation_id === 'string' ? invitation_id.toLowerCase() : '';
        const validGuest = (guest) => typeof guest.name === 'string' && guest.name.trim()
            && typeof guest.unnamed === 'boolean' && Array.isArray(guest.events)
            && guest.events.length > 0 && guest.events.every((event) => eventKeys.includes(event))
            && new Set(guest.events).size === guest.events.length;
        if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || ids.has(id)
            || typeof party_name !== 'string' || !party_name.trim()
            || !Array.isArray(guests) || !guests.length || !guests.every(validGuest)) {
            throw new Error('Review the invitation and each guest’s event scope in row ' + (index + 1) + '.');
        }
        ids.add(id);
        if (!issued) continue;
        const normalized = typeof print_code === 'string' ? print_code.replace(/-/g, '').toUpperCase() : '';
        const allowed = entry.reuse_original === true
            ? /^[A-Z0-9]{5,12}$/.test(print_code)
            : [9, 19].includes(print_code?.length) && typeof print_code === 'string'
                && print_code.split('-').every(group => /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/.test(group));
        if (!normalized || !allowed || codes.has(normalized)) {
            throw new Error('Invalid or duplicate print code in row ' + (index + 1) + '.');
        }
        codes.add(normalized);
    }
}

function prepare(entries, output) {
    validateRoster(entries, false);
    if (entries.some(entry => 'print_code' in entry)) {
        throw new Error('These households already have assigned codes. Keep the approved codes for printing and activation.');
    }
    const issued = entries.map(({ invitation_id, party_name, guests, new_household, source_guest_names }) => {
        const code = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
        return { invitation_id, party_name, guests, new_household, source_guest_names, print_code: code.match(/.{4}/g).join('-') };
    });
    validateRoster(issued, true);
    writeFileSync(output, JSON.stringify(issued, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Prepared ' + issued.length + ' private codes. Save this file for activation and reprints.');
}

async function activate(entries) {
    validateRoster(entries, true);
    require('dotenv').config({ quiet: true });
    const { createClient } = require('@supabase/supabase-js');
    const client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
        auth: { persistSession: false }
    });
    const { data, error } = await client.rpc('issue_formal_invitation_codes', { p_invitations: entries });
    if (error) throw new Error('Activation failed (' + (error.code || 'connection') + '). Verify all rows against the approved formal roster.');
    console.log('Activated ' + data + ' new codes. Previously activated entries in this file were preserved.');
}

function exportForCanva(entries, output) {
    validateRoster(entries, true);
    const csvCell = (value) => {
        const safe = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(value) ? "'" + value : value;
        return '"' + safe.replaceAll('"', '""') + '"';
    };
    const lines = entries.map(({ party_name, print_code }) => [party_name, print_code].map(csvCell).join(','));
    writeFileSync(output, '\uFEFFHousehold,Invitation Code\r\n' + lines.join('\r\n') + '\r\n', {
        flag: 'wx', mode: 0o600
    });
    console.log('Exported ' + entries.length + ' private Canva rows.');
}

async function main() {
    const [action, input, output] = process.argv.slice(2);
    if (!input || !['prepare', 'activate', 'canva'].includes(action) || (action !== 'activate' && !output)) {
        throw new Error('Usage: node scripts/formal-invite-codes.js prepare|activate|canva docs/input.json [docs/output]');
    }
    const entries = JSON.parse(readFileSync(privatePath(input), 'utf8').replace(/^\uFEFF/, ''));
    if (action === 'prepare') prepare(entries, privatePath(output));
    if (action === 'activate') await activate(entries);
    if (action === 'canva') exportForCanva(entries, privatePath(output));
}

main().catch((error) => {
    console.error(error instanceof SyntaxError ? 'Invalid roster JSON.' : error.message);
    process.exitCode = 1;
});
