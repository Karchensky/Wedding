const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildReview } = require('../scripts/mailing-review');

test('only unique invitations with matching names receive an address', () => {
    const pairs = ['A','B','C','D'].flatMap(code => ['informal', 'formal'].map(invitation_type => ({
        id: code + invitation_type, code, party_name: code, guest_names: [code], invitation_type
    })));
    pairs[5].guest_names = ['Different'];
    pairs[7].active = false;
    const replies = ['A','B','C','D'].map(code => ({
        invitation_id: code + 'informal', physical_address: '123 Example St'
    }));
    const { rows, roster } = buildReview(pairs, replies);
    assert.equal(roster.length, 3);
    assert.deepEqual(roster[0].guests[0], { name: 'A', unnamed: null, events: [] });
    assert.equal(rows.length, 5);
    assert.deepEqual(rows[0].flags, ['Shared address']);
    assert.equal(rows[2].address, '');
    assert.match(rows[3].flags[0], /do not mail/);
    assert.match(rows[4].flags[0], /do not mail/);
    assert.equal(buildReview(pairs, [...replies, replies[0]]).rows[0].address, '');
    assert.equal(buildReview([...pairs, pairs[0]], replies).rows[0].address, '');
});
