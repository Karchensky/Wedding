const { mkdtempSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

function buildReview(invitations, replies) {
    const formal = invitations.filter(i => i.invitation_type === 'formal' && i.active !== false);
    const informal = invitations.filter(i => i.invitation_type === 'informal');
    const roster = formal.map(i => ({
        invitation_id: i.id, party_name: i.party_name,
        guests: (i.guest_names || []).map(name => ({ name, unnamed: null, events: [] }))
    }));
    const linked = new Set();
    const rows = formal.map(i => {
        const flags = [];
        const matches = informal.filter(j => i.code && j.code === i.code);
        const source = matches.length === 1 && formal.filter(j => j.code === i.code).length === 1
            ? matches[0] : null;
        if (!source) flags.push('Check invitation link');
        else if (!i.guest_names?.length || JSON.stringify(source.guest_names) !== JSON.stringify(i.guest_names)
            || source.party_name !== i.party_name) flags.push('Check names');
        const answers = source ? replies.filter(r => r.invitation_id === source.id) : [];
        if (answers.length > 1) flags.push('Multiple replies');
        const reply = answers.length === 1 && !flags.length ? answers[0] : null;
        if (reply) linked.add(reply);
        const address = reply?.physical_address?.trim() || '';
        if (!address) flags.push('Missing address');
        return { party: i.party_name, names: (i.guest_names || []).join(', '), address, flags };
    });
    const normalize = address => address.toLowerCase().replace(/[\s,.]+/g, '');
    for (const row of rows) {
        if (row.address && rows.some(other => other !== row && normalize(other.address) === normalize(row.address))) {
            row.flags.push('Shared address');
        }
    }
    for (const reply of replies) {
        if (linked.has(reply)) continue;
        const source = informal.find(i => i.id === reply.invitation_id);
        rows.push({ party: source?.party_name || '', names: (source?.guest_names || []).join(', '),
            address: reply.physical_address || '', flags: ['Unmatched reply — do not mail'] });
    }
    return { roster, rows };
}

async function main() {
    require('dotenv').config({ quiet: true });
    const { createClient } = require('@supabase/supabase-js');
    const client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY,
        { auth: { persistSession: false } });
    async function read(table, fields) {
        const { data, count, error } = await client.from(table).select(fields, { count: 'exact' });
        if (error || count !== data?.length) throw new Error('Incomplete read');
        return data;
    }
    const invitations = await read('invitations', 'id,code,party_name,guest_names,invitation_type,active');
    const replies = await read('informal_rsvp', 'invitation_id,physical_address,guest_responses');
    const { roster, rows } = buildReview(invitations, replies);
    const directory = mkdtempSync(join(__dirname, '..', 'docs', 'mailing-'));
    const cell = value => '"' + (/^\s*[=+\-@]|^[\t\r\n]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"';
    const csv = rows.map(row => [row.party, row.names, row.address, row.flags.join(' / ')].map(cell).join(','));
    const options = { flag: 'wx', mode: 0o600 };
    if (process.argv.includes('--review-replies')) {
        const codes = new Map();
        const parties = invitations.filter(i => ['formal','informal'].includes(i.invitation_type))
            .map(({code, ...party}) => {
                if (code && !codes.has(code)) codes.set(code, codes.size + 1);
                return { ...party, link: code ? codes.get(code) : null };
            });
        writeFileSync(join(directory, 'private-review.json'), JSON.stringify({ parties, replies }), options);
    }
    writeFileSync(join(directory, 'address-review.csv'), '\uFEFFHousehold,Guests,Address,Review\r\n' + csv.join('\r\n') + '\r\n', options);
    writeFileSync(join(directory, 'review-formal-roster.json'), JSON.stringify(roster, null, 2) + '\n', options);
    console.log(directory, roster.length, 'formal invitations,', rows.filter(r => r.flags.length).length, 'rows to check.');
}

module.exports = { buildReview };
if (require.main === module) main().catch(() => {
    console.error('Mailing review failed. Discard incomplete output and check the connection and private folder.');
    process.exitCode = 1;
});
