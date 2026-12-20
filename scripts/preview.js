const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');

const root = resolve(__dirname, '..');
const port = Number(process.argv[2] || 4173);
const files = {
    'index.html': 'text/html', 'admin.html': 'text/html',
    'styles.css': 'text/css', 'rsvp.css': 'text/css', 'admin.css': 'text/css',
    'script.js': 'application/javascript', 'rsvp.js': 'application/javascript', 'admin.js': 'application/javascript'
};

const previewConfig = `
const SUPABASE_URL = location.origin;
const SUPABASE_ANON_KEY = 'preview';
const fixture = {
    party_name: 'The Sample Household', email: 'guest@example.test', version: 0, response: null,
    guests: [
        { id: 'sample-guest-one', name: 'Alex Sample', events: ['welcome', 'wedding', 'farewell'] },
        { id: 'sample-guest-two', name: 'Sam Sample', events: ['wedding', 'farewell'] }
    ]
};
const solo = {
    party_name: 'The Example Invitation', email: '', version: 0, response: null,
    guests: [{ id: 'sample-guest-three', name: 'Your guest', unnamed: true, events: ['wedding'] }]
};
const parties = { PREV2345TEST6789: fixture, RSVPX234TEST6789: solo };
for (const [code, party] of Object.entries(parties)) {
    const stored = sessionStorage.getItem('v2-' + code);
    if (stored) Object.assign(party, JSON.parse(stored));
}
const sampleResponses = [
    ['Avery & Ellis', ['Avery', 'Ellis'], ['accepted', 'accepted'], 'onsite', 'shuttle'],
    ['Rowan & Kit', ['Rowan', 'Kit'], ['accepted', 'declined'], 'offsite', 'rental'],
    ['Quinn', ['Quinn'], ['declined']],
    ['Riley & Drew', ['Riley', 'Drew'], ['accepted', 'accepted'], 'onsite', 'own']
].map(([party_name, names, answers, accommodation, transport], index) => {
    const guests = names.map((name, id) => ({ id: String(id), name, events: ['welcome','wedding','farewell'] }));
    const submitted_at = new Date(Date.now() - (index + 1) * 3600000).toISOString();
    return { party_name, guests, email: names[0].toLowerCase() + '@example.test', submitted_at, updated_at: submitted_at,
        response: { party: { accommodation, transport, message: index === 0 ? 'We arrive on Monday.' : '' },
            guests: guests.map(({ id }, i) => ({ id, attendance: answers[i], events: { welcome: true, wedding: true, farewell: index !== 1 },
                horseback: i === 0 ? 'yes' : 'no', florence: index === 3 ? 'yes' : 'no' })) } };
});
let onAuthChange = () => {};
const samplePhotos = [];
const uploadedFiles = new Map();
const supabaseClient = {
    async rpc(operation, args) {
        if (operation === 'wedding_checkin_report') return { data: [] };
        if (operation === 'wedding_admin_report') {
            return { data: {
                formal: [...sampleResponses, ...Object.values(parties)].map(party => ({
                    ...party, guest_names: party.guests.map(guest => guest.name)
                })),
                informal: [{ party_name: 'Example Household', guest_names: ['Example Guest'],
                    response: { email: 'guest@example.test', physical_address: '100 Example Lane',
                        guest_responses: [{ name: 'Example Guest', response: 'likely' }] } }],
                legacy_formal: []
            } };
        }
        const code = args.p_code.replace(/[-\\s]/g, '').toUpperCase();
        const party = parties[code];
        if (operation === 'open_formal_rsvp') return { data: party || null };
        if (!party || args.p_version !== party.version) return { data: { status: 'conflict' } };
        party.response = structuredClone(args.p_answers);
        for (const guest of party.response.guests) {
            delete guest.birthdate;
            delete guest.citizenship;
        }
        party.version += 1;
        party.submitted_at ||= new Date().toISOString();
        party.updated_at = new Date().toISOString();
        sessionStorage.setItem('v2-' + code, JSON.stringify(party));
        return { data: { status: 'saved', version: party.version } };
    },
    from() {
        const request = { select: () => request, eq: () => request, order: () => request,
            range: async () => ({ data: samplePhotos }), limit: async () => ({ data: samplePhotos }),
            insert: async (photos) => { samplePhotos.push(...photos); return {}; } };
        return request;
    },
    storage: {
        from() {
            return {
                async upload(name, file) { uploadedFiles.set(name, URL.createObjectURL(file)); return {}; },
                getPublicUrl(name) { return { data: { publicUrl: uploadedFiles.get(name) } }; }
            };
        }
    },
    auth: {
        async signInWithPassword() { return {}; },
        async signOut() { onAuthChange('SIGNED_OUT'); },
        onAuthStateChange(callback) { onAuthChange = callback; }
    }
};
window.supabase = { createClient: () => supabaseClient };
`;

createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const relativePath = url.pathname.replace(/^\/(?:Wedding\/)?/, '');
    const file = relativePath || 'index.html';
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');

    if (file === 'supabase-config.js') {
        response.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        response.end(previewConfig);
        return;
    }
    if (request.method !== 'GET' || !Object.hasOwn(files, file)) {
        response.writeHead(404).end();
        return;
    }

    try {
        let body = await readFile(resolve(root, file), 'utf8');
        if (file.endsWith('.html')) {
            body = body.replace(/<script[^>]+cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2[^>]*><\/script>/, '')
                .replace(/<body>/, '<body><p role="note" style="position:fixed;bottom:.5rem;left:.5rem;z-index:2000;margin:0;padding:.4rem .65rem;border-radius:.3rem;background:#e8dbcc;color:#28221e;font:12px system-ui;pointer-events:none">Local preview · Sample data only</p>');
            if (file === 'admin.html') {
                body = body.replace('<button>Sign in</button>', '<button>Preview dashboard</button>')
                    .replace('</body>', '<script>document.addEventListener("DOMContentLoaded", () => {document.getElementById("adminEmail").value="sample@example.test";document.getElementById("adminPassword").value="sample";if(location.hash==="#preview")document.getElementById("adminLogin").requestSubmit();});</script></body>');
            }
            if (file === 'index.html') {
                body = body.replace('<form id="lookupCodeForm"', '<p style="text-align:center">Sample codes <strong>PREV-2345-TEST-6789</strong> or <strong>RSVP-X234-TEST-6789</strong></p><form id="lookupCodeForm"');
            }
        }
        response.writeHead(200, { 'Content-Type': files[file] + '; charset=utf-8' }).end(body);
    } catch {
        response.writeHead(500).end('The local preview could not open that file.');
    }
}).listen(port, '127.0.0.1', () => {
    console.log('Wedding preview at http://127.0.0.1:' + port + '/Wedding/');
});
