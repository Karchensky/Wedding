/* global supabaseClient */

const weddingEvents = {
    welcome: 'Welcome dinner · Monday, May 24',
    wedding: 'Wedding and reception · Tuesday, May 25',
    farewell: 'Farewell dinner · Wednesday, May 26'
};

const answerOptions = [['yes', 'Yes'], ['no', 'No'], ['undecided', 'Undecided']];
const attendanceOptions = [['accepted', 'Joyfully accepts'], ['declined', 'Regretfully declines']];

function rsvpElement(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
}

function rsvpField(parent, name, label, choices, required = false, maxLength = 800) {
    const group = rsvpElement('div', null, 'form-group');
    const control = rsvpElement(choices ? 'select' : maxLength > 500 ? 'textarea' : 'input');
    control.name = name;
    control.id = name;
    control.required = required;
    const caption = rsvpElement('label', label);
    caption.htmlFor = control.id;
    if (choices) {
        control.add(new Option(required ? 'Choose one' : 'Optional', ''));
        for (const [value, text] of choices) control.add(new Option(text, value));
    } else {
        if (control.tagName === 'INPUT') control.type = 'text';
        control.maxLength = maxLength;
    }
    group.append(caption, control);
    parent.append(group);
    return control;
}

document.addEventListener('DOMContentLoaded', () => {
    const byId = (id) => document.getElementById(id);
    const lookup = byId('lookupCodeForm');
    const form = byId('rsvpForm');
    const guestList = byId('guestList');
    const guestDetails = byId('guestDetailsList');
    const lodgingChoice = byId('lodgingChoice');
    const logistics = byId('partyLogistics');
    const checkIn = byId('checkIn');
    const lookupButton = lookup.querySelector('button');
    const saveButton = form.querySelector('button[type=submit]');
    const closeButtons = document.querySelectorAll('[data-close-rsvp]');
    const reloadButton = rsvpElement('button', 'Load the latest saved RSVP', 'change-btn');
    reloadButton.type = 'button';
    reloadButton.hidden = true;
    byId('formError').after(reloadButton);

    let code = '';
    let invitation;
    let guestControls = [];

    function setError(id, message) {
        const element = byId(id);
        element.textContent = message;
        element.hidden = !message;
        if (message && id === 'formError') element.focus();
    }

    function showStep(id) {
        for (const step of ['rsvpLookup', 'rsvpFormStep', 'rsvpSuccess']) byId(step).hidden = step !== id;
    }

    function toggleFields(fieldset, visible) {
        fieldset.hidden = !visible;
        fieldset.disabled = !visible;
    }

    function syncForm() {
        const hasAttendee = guestControls.some(({ attendance }) => attendance.value === 'accepted');
        const lodging = form.elements.accommodation.value;
        const showFollowUp = hasAttendee && Boolean(lodging);
        for (const { attendance, details, eventFields, registration, afternoonHint } of guestControls) {
            afternoonHint.textContent = lodging === 'onsite'
                ? 'Spend the afternoon by the pool, hike nearby or relax at the castle with friends and family. If you’d like to venture out, let us know which options interest you.'
                : 'Make your own plans for the afternoon or spend time at the castle with friends and family. If you’re interested in horseback riding or a shuttle to Florence, let us know below.';
            toggleFields(registration, lodging === 'onsite' && attendance.value === 'accepted');
            toggleFields(details, showFollowUp && attendance.value === 'accepted');
            toggleFields(eventFields, lodging === 'offsite' && eventFields.childElementCount > 0);
        }
        toggleFields(lodgingChoice, hasAttendee);
        const offsite = lodging === 'offsite';
        byId('stayLength').hidden = offsite;
        byId('offsiteHint').hidden = !offsite;
        form.elements.accommodation.setAttribute('aria-describedby', offsite
            ? 'accommodationHint offsiteHint' : 'accommodationHint stayLength');
        toggleFields(checkIn, hasAttendee && lodging === 'onsite');
        guestDetails.hidden = !showFollowUp;
        toggleFields(logistics, showFollowUp);
    }

    function buildGuest(guest, saved) {
        const card = rsvpElement('fieldset', null, 'guest-card formal-fields');
        card.append(rsvpElement('legend', guest.name, 'guest-name'));
        const id = guest.id;
        const options = rsvpElement('div', null, 'guest-options');
        for (const [value, text] of attendanceOptions) {
            const label = rsvpElement('label', null, 'guest-option');
            const radio = rsvpElement('input');
            radio.type = 'radio';
            radio.name = id + '-attendance';
            radio.value = value;
            radio.required = true;
            radio.checked = saved?.attendance === value;
            label.append(radio, rsvpElement('span', null, 'option-icon'), rsvpElement('span', text, 'option-text'));
            options.append(label);
        }
        card.append(options);
        guestList.append(card);
        const attendance = form.elements.namedItem(id + '-attendance');
        const details = rsvpElement('fieldset', null, 'guest-card formal-fields');
        details.append(rsvpElement('legend', guest.name, 'guest-name'));
        const name = guest.unnamed ? rsvpField(details, id + '-name', 'Guest’s full name', null, true, 120) : null;
        if (name) {
            name.value = saved?.name || '';
            name.pattern = '.*\\S.*';
        }
        const eventFields = rsvpElement('fieldset', null, 'formal-fields');
        details.append(eventFields);
        const events = {};
        for (const event of guest.events) {
            if (event === 'wedding') continue;
            const control = rsvpField(eventFields, id + '-' + event, weddingEvents[event], answerOptions.slice(0, 2), true);
            if (saved && !saved.includedEvents && typeof saved.events?.[event] === 'boolean') {
                control.value = saved.events[event] ? 'yes' : 'no';
            }
            events[event] = control;
        }
        const dietary = rsvpField(details, id + '-dietary', 'Food allergies, dietary needs or beverage restrictions (optional)', null, false, 500);
        dietary.placeholder = 'e.g. nut allergy, no alcohol';
        const afternoon = rsvpElement('div', null, 'form-group');
        afternoon.append(rsvpElement('p', 'Wednesday afternoon', 'guest-name'));
        const afternoonHint = rsvpElement('p', null, 'form-hint');
        afternoon.append(afternoonHint);
        details.append(afternoon);
        const horseback = rsvpField(details, id + '-horseback', 'Interested in horseback riding nearby?', answerOptions);
        const florence = rsvpField(details, id + '-florence', 'Would you use a shuttle for a day trip to Florence?', answerOptions);
        const trip = rsvpElement('p', 'The shuttle would leave the castle after brunch and return before dinner. Explore Florence at your own pace, from the Duomo to the Ponte Vecchio, with a stop for gelato. If you’re driving yourself or won’t need a shuttle, please select “No” even if you plan to visit Florence.', 'form-hint');
        trip.id = id + '-trip';
        florence.setAttribute('aria-describedby', trip.id);
        florence.before(trip);
        for (const [key, control] of Object.entries({ dietary, horseback, florence })) {
            control.value = saved?.[key] || '';
        }
        guestDetails.append(details);
        const registration = rsvpElement('fieldset', null, 'formal-fields');
        const heading = rsvpElement('legend', guest.name, 'guest-name');
        registration.append(heading);
        if (name) {
            const update = () => { heading.textContent = name.value.trim() || guest.name; };
            name.addEventListener('input', update);
            update();
        }
        const birthdate = rsvpField(registration, id + '-birthdate', 'Date of birth', null, false, 10);
        birthdate.type = 'date';
        birthdate.min = '1900-01-01';
        birthdate.max = new Date().toISOString().slice(0, 10);
        const citizenship = rsvpField(registration, id + '-citizenship', 'Country of citizenship', null, false, 100);
        byId('checkInGuests').append(registration);
        return { id, attendance, details, name, eventFields, events, afternoonHint, invited: guest.events, dietary, horseback, florence, registration, birthdate, citizenship };
    }

    function openForm(data) {
        invitation = data;
        form.reset();
        guestList.replaceChildren();
        guestDetails.replaceChildren();
        byId('checkInGuests').replaceChildren();
        const saved = data.response;
        const savedGuests = new Map(saved?.guests.map((guest) => [guest.id, {
            ...guest, includedEvents: saved.party.accommodation === 'onsite'
        }]));
        guestControls = data.guests.map((guest) => buildGuest(guest, savedGuests.get(guest.id)));
        for (const [key, value] of Object.entries(saved?.party || {})) {
            if (form.elements[key]) form.elements[key].value = value || '';
        }
        byId('partyName').textContent = data.party_name;
        byId('partyInfo').textContent = saved ? 'You can update your reply below. For privacy, earlier dietary details and notes are hidden. Leave them blank to keep them, or enter a replacement.' : 'Who will be joining us in Tuscany?';
        reloadButton.hidden = true;
        setError('formError', '');
        syncForm();
        showStep('rsvpFormStep');
        byId('partyName').focus();
    }

    async function openInvitation(nextCode) {
        lookupButton.disabled = true;
        lookupButton.textContent = 'Opening…';
        reloadButton.disabled = true;
        closeButtons.forEach((button) => { button.disabled = true; });
        setError('lookupError', '');
        try {
            const { data, error } = await supabaseClient.rpc('open_formal_rsvp', { p_code: nextCode });
            if (error) throw error;
            if (!data?.guests?.length) {
                setError(invitation ? 'formError' : 'lookupError', 'We couldn’t open that invitation. Check your code or try again in a minute.');
                return;
            }
            code = nextCode;
            byId('inviteCode').value = '';
            openForm(data);
        } catch {
            setError(invitation ? 'formError' : 'lookupError', 'The RSVP service couldn’t connect. Please try again.');
        } finally {
            lookupButton.disabled = false;
            lookupButton.textContent = 'Open My RSVP';
            reloadButton.disabled = false;
            closeButtons.forEach((button) => { button.disabled = false; });
        }
    }

    function readAnswers() {
        const party = Object.fromEntries([...new FormData(form)]
            .filter(([key]) => !key.includes('-')).map(([key, value]) => [key, value.trim()]));
        const guests = guestControls.map(({ id, attendance, name, events, invited, dietary, horseback, florence, birthdate, citizenship }) => {
            if (attendance.value === 'declined') return { id, attendance: 'declined' };
            return {
                id, attendance: 'accepted', name: name?.value.trim(),
                events: Object.fromEntries(invited.map(key => [
                    key, key === 'wedding' || party.accommodation === 'onsite' || events[key].value === 'yes'
                ])),
                dietary: dietary.value.trim(),
                ...(party.accommodation === 'onsite' ? {
                    birthdate: birthdate.value, citizenship: citizenship.value.trim()
                } : {}),
                horseback: horseback.value, florence: florence.value
            };
        });
        return { party, guests };
    }

    function showSummary(answers) {
        const accepted = answers.guests.filter((guest) => guest.attendance === 'accepted').length;
        const total = answers.guests.length;
        byId('responseSummary').textContent = accepted + ' attending · ' + (total - accepted) + ' declined';
        const items = answers.guests.map((guest, index) => {
            const name = guest.name || invitation.guests[index].name;
            const events = Object.entries(guest.events || {}).filter(([, attending]) => attending)
                .map(([key]) => weddingEvents[key].split(' · ')[0]);
            return rsvpElement('li', name + ' — ' + (guest.attendance === 'declined'
                ? 'Declined' : events.join(', ') || 'Attending; no listed events selected'));
        });
        if (accepted) {
            const lodging = form.elements.accommodation.selectedOptions[0].textContent;
            items.push(rsvpElement('li', lodging));
        }
        byId('guestSummary').replaceChildren(...items);
        byId('rsvpFollowUp').textContent = accepted
            ? 'We’ll follow up with any confirmed rooms, activities and transportation. You can return to update your RSVP and travel details.'
            : 'You can return to update your RSVP using the code on your invitation.';
        showStep('rsvpSuccess');
        byId('rsvpThanks').focus();
    }

    lookup.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!lookupButton.disabled) void openInvitation(byId('inviteCode').value.trim());
    });
    lookupButton.disabled = false;
    reloadButton.addEventListener('click', () => void openInvitation(code));
    form.addEventListener('change', syncForm);
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!invitation || saveButton.disabled) return;
        const answers = readAnswers();
        saveButton.disabled = true;
        reloadButton.disabled = true;
        closeButtons.forEach((button) => { button.disabled = true; });
        saveButton.textContent = 'Saving…';
        setError('formError', '');
        try {
            const { data, error } = await supabaseClient.rpc('save_formal_rsvp', {
                p_code: code, p_version: invitation.version, p_answers: answers
            });
            if (error) throw error;
            if (data?.status === 'conflict') {
                reloadButton.hidden = false;
                setError('formError', 'This RSVP was updated elsewhere. Load the latest saved response before editing again.');
            } else if (data?.status === 'saved') {
                invitation.version = data.version;
                reloadButton.hidden = true;
                for (const guest of guestControls) {
                    guest.birthdate.value = '';
                    guest.citizenship.value = '';
                }
                showSummary(answers);
            } else {
                setError('formError', 'We couldn’t save your response. Please check your answers or try again in a minute.');
            }
        } catch {
            setError('formError', 'We couldn’t connect to save your response. Your answers are still here. Please try again.');
        } finally {
            saveButton.disabled = false;
            reloadButton.disabled = false;
            closeButtons.forEach((button) => { button.disabled = false; });
            saveButton.textContent = 'Save RSVP';
        }
    });
    byId('editRsvp').addEventListener('click', () => {
        showStep('rsvpFormStep');
        byId('partyName').focus();
    });
    closeButtons.forEach((button) => button.addEventListener('click', () => {
        code = '';
        invitation = null;
        guestControls = [];
        guestList.replaceChildren();
        guestDetails.replaceChildren();
        byId('checkInGuests').replaceChildren();
        byId('guestSummary').replaceChildren();
        for (const id of ['partyName', 'partyInfo', 'responseSummary']) byId(id).textContent = '';
        form.reset();
        lookup.reset();
        showStep('rsvpLookup');
        byId('inviteCode').focus();
    }));
});
