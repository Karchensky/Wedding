/* global supabaseClient, SUPABASE_URL */
const adminClient = supabaseClient;
const get = (id) => document.getElementById(id);
const events = ['welcome', 'wedding', 'farewell'];
let report;
let refreshSequence = 0;

function formatDate(value) {
    return value ? new Date(value).toLocaleString() : '';
}

function message(value) {
    get('adminError').textContent = value;
    get('adminError').hidden = !value;
}

function renderRows(id, rows) {
    const table = get(id);
    table.replaceChildren();
    for (const values of rows) {
        const row = table.insertRow();
        values.forEach((value, index) => {
            const cell = row.insertCell();
            cell.textContent = value ?? '';
            if (id === 'formalRows') cell.setAttribute('data-label', columns[view][index]);
        });
    }
}

function getGuestRows(invitation) {
    const answers = new Map(invitation.response?.guests.map((item) => [item.id, item]));
    return (invitation.guests || invitation.guest_names.map((name) => ({ name, events: [] }))).map((guest) => ({
        guest, answer: answers.get(guest.id)
    }));
}

function status(invitation) {
    if (!invitation.response) return invitation.guests ? 'Awaiting reply' : 'Code unissued';
    const answers = invitation.response.guests;
    const accepts = answers.filter(({ attendance }) => attendance === 'accepted').length;
    if (accepts === answers.length) return 'All accepted';
    return accepts ? 'Mixed' : 'All declined';
}

const columns = {
    households: ['Household', 'Reply', 'Attending', 'Guests', 'Email', 'Updated'],
    events: ['Guest', 'Household', 'Reply', 'Welcome', 'Wedding', 'Farewell'],
    lodging: ['Household', 'Preference', 'People', 'Attending guests', 'Notes'],
    transport: ['Guest', 'Household', 'Station transfer', 'Florence shuttle', 'Horseback riding'],
    notes: ['Household', 'Dietary & beverage needs', 'Household notes', 'Email']
};
let guestRows = [];
let view = 'households';
let visible = [];
const choices = { yes: 'Yes', no: 'No', undecided: 'Undecided' };
const attendance = { accepted: 'Attending', declined: 'Declined' };

function rowsForView(item) {
    const party = item.response?.party || {};
    const guests = getGuestRows(item);
    const present = guests.filter(({answer}) => answer?.attendance === 'accepted');
    const name = ({answer, guest}) => answer?.name || guest.name;
    const partyName = item.party_name;
    const state = status(item);
    if (view === 'households') {
        const names = guests.map(person => name(person) + (state === 'Mixed'
            ? ' · ' + attendance[person.answer.attendance] : ''));
        return [[partyName, item.is_host ? 'Host test · ' + state : state,
            (item.response ? present.length : '–') + ' / ' + guests.length, names.join('\n'), item.email,
            formatDate(item.updated_at)]];
    }
    if (item.is_host) return [];
    if (view === 'events') return guests.map(person => [
        name(person), partyName, attendance[person.answer?.attendance] || 'Pending',
        ...events.map(event => !person.guest.events.includes(event) ? '–' :
            !person.answer ? 'Pending' : person.answer.events?.[event] ? 'Yes' : 'No')
    ]);
    if (view === 'notes') {
        const needs = present.filter(p => p.answer.dietary).map(p => name(p) + ' — ' + p.answer.dietary);
        return needs.length || party.message ? [[partyName, needs.join('\n'), party.message, item.email]] : [];
    }
    if (!present.length) return [];
    if (view === 'lodging') return [[partyName, party.accommodation === 'onsite' ? 'On-site' : 'Off-site',
        present.length, present.map(name).join('\n'), party.message]];
    const travel = { rental: 'Rental car', own: 'Own arrangements', shuttle: 'Station shuttle' };
    return present.map(person => [name(person), partyName, travel[party.transport],
        choices[person.answer.florence] || 'Unanswered', choices[person.answer.horseback] || 'Unanswered']);
}

function filterGuests() {
    const query = get('searchGuests').value.trim().toLowerCase();
    const filter = get('filterStatus').value;
    visible = guestRows.filter(item => {
        const names = getGuestRows(item).map(({answer, guest}) => answer?.name || guest.name);
        return (item.is_host ? filter === 'Host test' : !filter || status(item) === filter)
            && (!query || [item.party_name, item.email, ...names].join(' ').toLowerCase().includes(query));
    }).flatMap(rowsForView);
    get('columns').replaceChildren(...columns[view].map(title => {
        const head = document.createElement('th');
        head.scope = 'col';
        head.textContent = title;
        return head;
    }));
    renderRows('formalRows', visible);
    get('emptyGuests').hidden = visible.length !== 0;
    get('resultCount').textContent = visible.length + (visible.length === 1 ? ' entry' : ' entries');
    get('saveView').disabled = !visible.length;
}
get('searchGuests').addEventListener('input', filterGuests);
get('filterStatus').addEventListener('change', filterGuests);
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => {
    view = button.dataset.view;
    document.querySelectorAll('[data-view]').forEach(tab => tab.setAttribute('aria-pressed', String(tab === button)));
    get('filterStatus').value = '';
    get('filterStatus').querySelector('option:last-child').hidden = view !== 'households';
    filterGuests();
}));
get('saveView').addEventListener('click', () => {
    if (!report || !visible.length) return;
    const csv = [columns[view], ...visible].map(row => row.map(csvCell).join(',')).join('\r\n');
    download(view + '.csv', '\uFEFF' + csv, 'text/csv;charset=utf-8');
});

function renderReport(data) {
    const totals = { wedding: 0, welcome: 0, farewell: 0, accepted: 0, declined: 0, pending: 0,
        onsite: 0, offsite: 0, horseback: 0, florence: 0, shuttle: 0, seats: 0 };
    const households = data.formal.filter(item => !item.is_host);
    for (const invitation of households) {
        const party = invitation.response?.party || {};
        getGuestRows(invitation).forEach(({ answer }) => {
            const attendance = answer?.attendance || 'pending';
            totals[attendance]++;
            if (attendance === 'accepted') {
                totals[party.accommodation]++;
                for (const key of events) if (answer.events[key]) totals[key]++;
                for (const key of ['horseback', 'florence']) if (answer[key] === 'yes') totals[key]++;
            }
        });
        if (party.transport === 'shuttle') {
            totals.shuttle++;
            totals.seats += invitation.response.guests.filter(g => g.attendance === 'accepted').length;
        }
    }
    const replied = households.filter(item => item.response).length;
    const counts = [];
    get('replies').textContent = replied;
    get('outOf').textContent = 'of ' + households.length;
    get('waiting').textContent = ' · ' + (households.length - replied) + ' outstanding';
    get('totalInvited').textContent = totals.accepted + totals.declined + totals.pending;
    for (const key of ['accepted','declined','pending','offsite','seats','horseback','florence']) {
        get(key).textContent = totals[key];
    }
    get('welcome').textContent = totals.welcome + 2;
    get('wedding').textContent = (totals.wedding + 2) + ' / 65';
    get('farewell').textContent = (totals.farewell + 2) + ' / 80';
    get('onsite').textContent = (totals.onsite + 2) + ' / 51';
    if (totals.wedding + 2 > 65) counts.push('Wedding count plus Emily and Bryan exceeds the 65-person venue limit.');
    if (totals.onsite + 2 > 51) counts.push('On-site requests plus Emily and Bryan exceed the 51-person lodging capacity.');
    if (totals.farewell + 2 > 80) counts.push('Farewell attendance plus Emily and Bryan exceeds the 80-person dinner capacity.');
    if (totals.florence > 16) counts.push('Florence shuttle interest exceeds the provisional capacity of two vans.');
    get('formalCounts').replaceChildren(...counts.map((text) => {
        const item = document.createElement('li');
        item.textContent = text;
        return item;
    }));
    guestRows = data.formal;
    filterGuests();
    get('informalCount').textContent = data.informal.filter(({ response }) => response).length + ' informal replies.';
    renderRows('informalRows', data.informal.map(({ party_name, response, email, sent_at }) => [
        party_name, response ? informalDecisions(response) : sent_at ? 'Awaiting reply' : 'Unsent',
        response?.email || email, response?.physical_address
    ]));
    get('legacyFormalButton').hidden = !data.legacy_formal.length;
}

function informalDecisions(response) {
    return (response?.guest_responses || []).map((guest) =>
        (guest.displayName || guest.name || 'Guest') + ' · ' + (guest.response || String(guest.attending ?? ''))
    ).join('\n');
}

async function renderPhotos(sequence) {
    const { data, error } = await adminClient.from('shared_photos')
        .select('file_url, uploader_name, caption').order('created_at', { ascending: false }).limit(100);
    if (sequence !== refreshSequence) return;
    const grid = get('adminPhotos');
    grid.replaceChildren();
    get('photoStatus').textContent = error ? 'Photos couldn’t load.' : data.length ? 'Most recent photos' : 'No guest photos yet.';
    for (const photo of data || []) {
        let url;
        try { url = new URL(photo.file_url); } catch { continue; }
        if (url.origin !== new URL(SUPABASE_URL).origin ||
            !url.pathname.startsWith('/storage/v1/object/public/wedding-photos/')) continue;
        const figure = document.createElement('figure');
        const image = document.createElement('img');
        image.src = url.href;
        image.alt = 'Wedding photo';
        image.loading = 'lazy';
        const caption = document.createElement('figcaption');
        caption.textContent = [photo.uploader_name, photo.caption].filter(Boolean).join(' · ');
        figure.append(image, caption);
        grid.append(figure);
    }
}

async function refresh() {
    const sequence = ++refreshSequence;
    let result;
    try {
        result = await adminClient.rpc('wedding_admin_report');
    } catch {
        if (sequence === refreshSequence) message('Connection lost. Refresh to retry.');
        return;
    }
    const { data, error } = result;
    if (sequence !== refreshSequence) return;
    if (error || !data) {
        clearReport();
        await adminClient.auth.signOut({ scope: 'local' });
        message('The report is unavailable. Sign in with an authorized wedding admin account and try again.');
        return;
    }
    report = data;
    renderReport(data);
    get('lastRefresh').textContent = 'Updated ' + new Date().toLocaleTimeString() + ' · Refreshes every minute';
    message('');
    get('dashboard').hidden = false;
    get('adminLogin').hidden = true;
    void renderPhotos(sequence);
}

function clearReport() {
    refreshSequence++;
    report = null;
    guestRows = [];
    get('searchGuests').value = '';
    get('filterStatus').value = '';
    for (const id of ['replies','outOf','waiting','totalInvited','lastRefresh','accepted','declined','pending',
        'wedding','welcome','farewell','seats','onsite','offsite','horseback','florence']) get(id).textContent = '';
    visible = [];
    get('resultCount').textContent = '';
    get('dashboard').hidden = true;
    get('adminLogin').hidden = false;
    for (const id of ['formalCounts', 'formalRows', 'informalRows', 'adminPhotos', 'photoStatus', 'informalCount']) {
        get(id).replaceChildren();
    }
}

get('adminLogin').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button');
    button.disabled = true;
    try {
        const { error } = await adminClient.auth.signInWithPassword({
            email: get('adminEmail').value.trim(), password: get('adminPassword').value
        });
        get('adminPassword').value = '';
        if (error) message('Couldn’t sign in. Check your credentials and try again.');
        else await refresh();
    } catch {
        message('Couldn’t reach the sign-in service. Please try again.');
    } finally {
        button.disabled = false;
    }
});
function refreshIfOpen() {
    if (report && !document.hidden && !get('dashboard').hidden) void refresh();
}
setInterval(refreshIfOpen, 60000);
document.addEventListener('visibilitychange', refreshIfOpen);
get('refresh').addEventListener('click', () => void refresh());
get('logout').addEventListener('click', () => {
    clearReport();
    message('');
    void adminClient.auth.signOut({ scope: 'local' });
});
adminClient?.auth.onAuthStateChange((event) => { if (event === 'SIGNED_OUT') clearReport(); });

function csvCell(value) {
    let text = String(value ?? '');
    if (/^[\s\uFEFF]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
}

function download(filename, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportReport(kind) {
    if (!report) return;
    if (kind === 'roster') {
        const roster = (report.unissued || []).map((item) => ({
            invitation_id: item.invitation_id, party_name: item.party_name,
            guests: item.guest_names.map((name) => ({ name, unnamed: false, events: [] }))
        }));
        download('review-formal-roster.json', JSON.stringify(roster, null, 2), 'application/json');
        return;
    }
    if (kind === 'legacyFormal') {
        download('historical-formal-replies.json', JSON.stringify(report.legacy_formal, null, 2), 'application/json');
        return;
    }
    const rows = {
        attendance: [['Household', 'Guest', 'RSVP', 'Welcome', 'Wedding', 'Farewell', 'Submitted', 'Updated']],
        lodging: [['Household', 'Attending guests', 'Preference', 'Other needs', 'Email']],
        transport: [['Household', 'Attending guests', 'Transport plan', 'Email']],
        guestNeeds: [['Household', 'Guest', 'Food and beverage restrictions', 'Horseback', 'Florence shuttle', 'Welcome', 'Wedding', 'Farewell']],
        informal: [['Household', 'Email', 'Mailing address', 'Prior decisions', 'Message', 'Submitted', 'Updated']]
    }[kind];
    if (!rows) return;
    if (kind === 'informal') {
        for (const { party_name, response, email } of report.informal) {
            rows.push([party_name, response?.email || email, response?.physical_address, informalDecisions(response),
                response?.message, formatDate(response?.submitted_at), formatDate(response?.updated_at)]);
        }
    } else {
        for (const invitation of report.formal) {
            if (invitation.is_host) continue;
            const { party_name, submitted_at, updated_at } = invitation;
            const party = invitation.response?.party || {};
            const guests = getGuestRows(invitation);
            const attending = guests.filter(({ answer }) => answer?.attendance === 'accepted').length;
            if (kind === 'lodging' && attending) {
                rows.push([party_name, attending, party.accommodation, party.message, invitation.email]);
            }
            if (kind === 'transport' && attending) {
                rows.push([party_name, attending, party.transport, invitation.email]);
            }
            for (const { guest, answer } of guests) {
                const name = answer?.name || guest.name;
                const decisions = events.map((key) => {
                    if (!invitation.guests) return 'Scope pending';
                    if (!guest.events.includes(key)) return 'Not invited';
                    if (answer?.attendance === 'declined') return 'Declined';
                    if (!answer) return 'Pending';
                    return answer.events[key] ? 'Yes' : 'No';
                });
                if (kind === 'attendance') rows.push([party_name, name, answer?.attendance || status(invitation),
                    ...decisions, formatDate(submitted_at), formatDate(updated_at)]);
                if (kind === 'guestNeeds' && answer?.attendance === 'accepted') rows.push([party_name, name,
                    answer.dietary, answer.horseback, answer.florence, ...decisions]);
            }
        }
    }
    const csv = '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
    download(kind + '.csv', csv, 'text/csv;charset=utf-8');
}

document.querySelectorAll('[data-export]').forEach((button) => {
    button.addEventListener('click', () => exportReport(button.dataset.export));
});

get('checkinExport').addEventListener('click', async () => {
    if (!report) return;
    const current = report;
    try {
        const { data, error } = await adminClient.rpc('wedding_checkin_report');
        if (error) throw error;
        if (report !== current) return;
        const rows = [['Household', 'Guest', 'Date of birth', 'Citizenship'],
            ...data.map(item => [item.household, item.guest, item.birthdate, item.citizenship])];
        download('private-castle-checkin.csv', '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
    } catch {
        message('Unable to download private check-in details.');
    }
});
