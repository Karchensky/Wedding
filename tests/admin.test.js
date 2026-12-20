const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('formal dashboard and CSV totals ignore host tests and replace edited replies', async () => {
    const nodes = {};
    function node(id) {
        return nodes[id] ||= {
            hidden: false, value: '',
            addEventListener() {},
            replaceChildren(...items) { this.children = items; },
            insertRow() { this.children.push({}); return { insertCell() { return { setAttribute() {} }; } }; }
        };
    }
    const guest = { id: 'example', name: 'Sample', events: ['wedding'] };
    const response = { party: { accommodation: 'onsite', transport: 'shuttle' },
        guests: [{ id: guest.id, attendance: 'accepted', events: { wedding: true } }] };
    const household = { party_name: 'Guest party', guests: [guest], response: null };
    const fixture = { formal: [household, { ...household, is_host: true, party_name: 'Hosts', response }],
        informal: [], legacy_formal: [] };
    let tick;
    const context = vm.createContext({
        document: { getElementById: node, querySelectorAll: () => [], createElement: () => ({}), addEventListener() {} },
        setInterval(fn, ms) { assert.equal(ms, 60000); tick = fn; },
        supabaseClient: { auth: { onAuthStateChange() {} }, rpc: async () => ({ data: fixture }) }
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../admin.js'), 'utf8'), context);
    context.renderPhotos = async () => {};
    let csv;
    context.download = (_, text) => { csv = text; };
    await context.refresh();
    assert.equal(node('replies').textContent, 0);
    assert.equal(node('outOf').textContent, 'of 1');
    assert.equal(node('wedding').textContent, '2 / 65');
    household.response = response;
    tick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(node('replies').textContent, 1);
    assert.equal(node('totalInvited').textContent, 1);
    assert.equal(node('wedding').textContent, '3 / 65');
    assert.equal(node('seats').textContent, 1);
    for (const kind of ['attendance','lodging','transport','guestNeeds']) {
        context.exportReport(kind);
        assert.match(csv, /Guest party/);
        assert.doesNotMatch(csv, /Hosts/);
    }
    household.response = { party: {}, guests: [{ id: guest.id, attendance: 'declined' }] };
    await context.refresh();
    assert.equal(node('wedding').textContent, '2 / 65');
    assert.equal(node('declined').textContent, 1);
    assert.equal(node('seats').textContent, 0);
    assert.equal(node('formalRows').children.length, 1);
    node('searchGuests').value = 'guest party';
    context.filterGuests();
    assert.equal(node('formalRows').children.length, 1);
    node('filterStatus').value = 'Awaiting reply';
    context.filterGuests();
    assert.equal(node('emptyGuests').hidden, false);
    context.clearReport();
    assert.equal(node('searchGuests').value, '');
});
