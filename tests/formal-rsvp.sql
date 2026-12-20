-- Run only in a disposable database with migrations 001–018 applied.
BEGIN;

INSERT INTO public.invitations (id, code, invitation_type, party_name, guest_names, party_size, email) VALUES
    ('10000000-0000-0000-0000-000000000001', 'OLDTEST1', 'informal', 'Example party', ARRAY['Alex Example','Guest'], 2, 'old@example.test'),
    ('20000000-0000-0000-0000-000000000001', 'OLDTEST1', 'formal', 'Example party', ARRAY['Alex Example','Guest'], 2, 'guest@example.test'),
    ('20000000-0000-0000-0000-000000000002', 'OLDTEST2', 'formal', 'Other party', ARRAY['Other Example'], 1, NULL);
INSERT INTO public.informal_rsvp (invitation_id, guest_responses, physical_address)
VALUES ('10000000-0000-0000-0000-000000000001','[{"name":"Alex Example","response":"likely"}]', '100 Example Lane');
INSERT INTO public.formal_rsvp (invitation_id, guest_responses)
VALUES ('20000000-0000-0000-0000-000000000001','[{"name":"Alex Example","attending":false}]');
INSERT INTO auth.users (id) VALUES
    ('a0000000-0000-0000-0000-000000000001'),
    ('a0000000-0000-0000-0000-000000000002');
INSERT INTO wedding_private.admin_users VALUES ('a0000000-0000-0000-0000-000000000001');

DO $$
DECLARE
    roster jsonb := '[
        {"invitation_id":"20000000-0000-0000-0000-000000000001","party_name":"Example party","print_code":"ABCD-EFGH-JKLM-NPQR",
         "guests":[{"name":"Alex Example","unnamed":false,"events":["welcome","wedding"]},
                   {"name":"Guest","unnamed":true,"events":["farewell"]}]},
        {"invitation_id":"20000000-0000-0000-0000-000000000002","party_name":"Other party","print_code":"2345-6789",
         "guests":[{"name":"Other Example","unnamed":false,"events":["wedding"]}]}
    ]';
BEGIN
    IF public.issue_formal_invitation_codes(roster) <> 2 THEN RAISE EXCEPTION 'Issuance failed'; END IF;
    IF public.issue_formal_invitation_codes(roster) <> 0 THEN RAISE EXCEPTION 'Issuance retry changed codes'; END IF;
    BEGIN
        PERFORM public.issue_formal_invitation_codes(jsonb_set(roster, '{0,print_code}', '"ZZZZ-ZZZZ-ZZZZ-ZZZZ"'));
        RAISE EXCEPTION 'An issued code could be changed';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'A previously issued formal invitation was changed' THEN RAISE; END IF;
    END;
END $$;

SET LOCAL ROLE anon;
DO $$
DECLARE
    scope jsonb;
    another jsonb;
    party jsonb := '{"accommodation":"offsite","transport":"shuttle"}';
    guests jsonb;
    answers jsonb;
    result jsonb;
    first_id text;
    second_id text;
BEGIN
    IF has_table_privilege(current_user, 'public.invitations', 'SELECT')
        OR has_table_privilege(current_user, 'public.informal_rsvp', 'SELECT')
        OR has_table_privilege(current_user, 'public.informal_rsvp', 'UPDATE')
        OR has_table_privilege(current_user, 'public.formal_rsvp', 'INSERT')
        OR has_schema_privilege(current_user, 'wedding_private', 'USAGE')
        OR has_function_privilege(current_user, 'public.lookup_invitation(text,text)', 'EXECUTE')
        OR has_function_privilege(current_user, 'public.wedding_checkin_report()', 'EXECUTE')
        OR has_function_privilege(current_user, 'public.wedding_admin_report()', 'EXECUTE') THEN
        RAISE EXCEPTION 'Public permissions are too broad';
    END IF;
    IF public.open_formal_rsvp('OLDTEST1') IS NOT NULL OR public.open_formal_rsvp('ZZZZ-ZZZZ-ZZZZ-ZZZZ') IS NOT NULL THEN
        RAISE EXCEPTION 'An invalid credential returned a party';
    END IF;

    scope := public.open_formal_rsvp(' abcd-efgh jklm-npqr ');
    another := public.open_formal_rsvp('23456789');
    IF scope->>'party_name' IS DISTINCT FROM 'Example party' OR scope->'response' IS DISTINCT FROM 'null'::jsonb
        OR another->>'party_name' IS DISTINCT FROM 'Other party' OR scope ? 'invitation_id'
        OR scope->'guests'->1->>'name' IS DISTINCT FROM 'Your guest' THEN
        RAISE EXCEPTION 'Lookup mixed parties or copied a legacy answer';
    END IF;
    first_id := scope->'guests'->0->>'id';
    second_id := scope->'guests'->1->>'id';
    guests := jsonb_build_array(
        jsonb_build_object('id', first_id, 'attendance', 'accepted',
            'events', '{"welcome":true,"wedding":false}'::jsonb, 'dietary', '  Tree nut allergy  ',
            'horseback','undecided','florence','yes'),
        jsonb_build_object('id', second_id, 'attendance', 'declined', 'dietary','discard')
    );
    answers := jsonb_build_object('guests', guests, 'party', party);

    result := public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',0,
        jsonb_set(answers,'{guests,0,id}',another->'guests'->0->'id'));
    IF result->>'status' IS DISTINCT FROM 'invalid' THEN RAISE EXCEPTION 'Cross-party guest validation failed'; END IF;
    result := public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',0,
        jsonb_set(answers,'{guests,0,events,welcome}','null'));
    IF result->>'status' IS DISTINCT FROM 'invalid' THEN RAISE EXCEPTION 'Non-boolean attendance accepted'; END IF;
    result := public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',0,
        jsonb_set(answers,'{guests,0,events}','{"farewell":true,"wedding":true}'));
    IF result->>'status' IS DISTINCT FROM 'invalid' THEN RAISE EXCEPTION 'Unauthorized event accepted'; END IF;

    result := public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',0,answers);
    IF result IS DISTINCT FROM '{"status":"saved","version":1}'::jsonb THEN RAISE EXCEPTION 'Initial save failed'; END IF;
    IF public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',0,answers) IS DISTINCT FROM result THEN
        RAISE EXCEPTION 'Retry was not idempotent';
    END IF;
    scope := public.open_formal_rsvp('ABCD-EFGH-JKLM-NPQR');
    IF scope ? 'email' OR (scope #> '{response,party}') ?| ARRAY['email','mobile']
        OR scope #> '{response,guests,0,events,wedding}' IS DISTINCT FROM 'true'::jsonb
        OR scope #>> '{response,guests,0,dietary}' IS NOT NULL
        OR scope #>> '{response,guests,1,dietary}' IS NOT NULL
        OR scope #>> '{response,party,transport}' IS DISTINCT FROM 'shuttle' THEN
        RAISE EXCEPTION 'Saved answers failed normalization';
    END IF;
    IF public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',1,jsonb_set(answers,'{party,transport}','"other"'))->>'status' <> 'invalid' THEN
        RAISE EXCEPTION 'Invalid transport accepted';
    END IF;
    IF public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',1,jsonb_set(answers,'{party,accommodation}','"flexible"'))->>'status' IS DISTINCT FROM 'invalid' THEN
        RAISE EXCEPTION 'Invalid accommodation accepted';
    END IF;
    answers := answers #- '{guests,0,dietary}';
    answers := jsonb_set(answers,'{party,accommodation}','"onsite"');
    answers := jsonb_set(answers,'{guests,0,events}','{"welcome":false,"farewell":true}');
    answers := jsonb_set(answers,'{guests,0,citizenship}','"Exampleland"');
    IF public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',1,jsonb_set(answers,'{guests,0,birthdate}','"2001-02-29"'))->>'status' <> 'invalid' THEN
        RAISE EXCEPTION 'Invalid birth date accepted';
    END IF;
    answers := jsonb_set(answers,'{guests,0,birthdate}','"2000-02-29"');
    IF public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',1,answers)->>'version' IS DISTINCT FROM '2' THEN
        RAISE EXCEPTION 'On-site edit failed';
    END IF;
    scope := public.open_formal_rsvp('ABCD-EFGH-JKLM-NPQR');
    IF scope #> '{response,guests,0,events}' IS DISTINCT FROM '{"welcome":true,"wedding":true}'::jsonb
        OR scope::text ~ 'birthdate|citizenship|Exampleland|2000-02-29' THEN
        RAISE EXCEPTION 'On-site attendance did not include exactly the invited events';
    END IF;
    PERFORM set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-000000000001', true);
    SET LOCAL ROLE authenticated;
    IF public.wedding_checkin_report() #>> '{0,birthdate}' IS DISTINCT FROM '2000-02-29'
       OR public.wedding_checkin_report() #>> '{0,citizenship}' IS DISTINCT FROM 'Exampleland'
       OR public.wedding_admin_report() #>> '{formal,0,response,guests,0,dietary}' IS DISTINCT FROM 'Tree nut allergy'
       OR public.wedding_admin_report()::text LIKE '%Exampleland%' THEN
        RAISE EXCEPTION 'Check-in export isolation failed';
    END IF;
    SET LOCAL ROLE anon;
    answers := answers #- '{guests,0,citizenship}' #- '{guests,0,birthdate}';
    answers := jsonb_set(answers,'{party,transport}','"rental"');
    IF public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',2,answers)->>'version' IS DISTINCT FROM '3' THEN
        RAISE EXCEPTION 'Ordinary edit failed';
    END IF;
    SET LOCAL ROLE authenticated;
    IF public.wedding_checkin_report() #>> '{0,birthdate}' IS DISTINCT FROM '2000-02-29' THEN
        RAISE EXCEPTION 'Blank check-in fields overwrote private data';
    END IF;
    SET LOCAL ROLE anon;
    answers := jsonb_set(answers,'{party,accommodation}','"offsite"');
    answers := jsonb_set(answers,'{guests,0,events}','{"welcome":false}');
    IF public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',3,answers)->>'version' IS DISTINCT FROM '4' THEN
        RAISE EXCEPTION 'Off-site change failed';
    END IF;
    RESET ROLE;
    IF EXISTS (SELECT FROM wedding_private.checkin) THEN RAISE EXCEPTION 'Off-site retained personal details'; END IF;
    SET LOCAL ROLE anon;
    answers := jsonb_set(answers,'{guests,0,attendance}','"declined"');
    IF public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',0,answers)->>'status' IS DISTINCT FROM 'conflict' THEN
        RAISE EXCEPTION 'Stale edit was accepted';
    END IF;
    IF public.save_formal_rsvp('ABCD-EFGH-JKLM-NPQR',4,answers)->>'version' IS DISTINCT FROM '5' THEN
        RAISE EXCEPTION 'Edit failed';
    END IF;
    scope := public.open_formal_rsvp('ABCD-EFGH-JKLM-NPQR');
    IF scope->'response'->'party' ? 'email' OR scope #>> '{response,guests,0,dietary}' IS NOT NULL THEN
        RAISE EXCEPTION 'A decline retained active logistics';
    END IF;
END $$;
RESET ROLE;

SET LOCAL ROLE authenticated;
DO $$
DECLARE report jsonb;
BEGIN
    PERFORM set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-000000000002', true);
    BEGIN
        PERFORM public.wedding_checkin_report();
        RAISE EXCEPTION 'Check-in accessible to non-admin';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        PERFORM public.wedding_admin_report();
        RAISE EXCEPTION 'A non-admin got the report';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    PERFORM set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-000000000001', true);
    report := public.wedding_admin_report();
    IF jsonb_array_length(report->'formal') <> 2
        OR report #>> '{informal,0,response,physical_address}' IS DISTINCT FROM '100 Example Lane'
        OR report #>> '{legacy_formal,0,response,guest_responses,0,attending}' IS DISTINCT FROM 'false' THEN
        RAISE EXCEPTION 'Admin report lost prior data or invitations';
    END IF;
END $$;
RESET ROLE;

DO $$
BEGIN
    IF EXISTS (SELECT FROM wedding_private.checkin)
        OR (SELECT count(*) FROM wedding_private.formal_answers) <> 1
        OR (SELECT count(*) FROM public.invitations) <> 3
        OR (SELECT count(*) FROM public.informal_rsvp) <> 1
        OR (SELECT count(*) FROM public.formal_rsvp) <> 1
        OR NOT EXISTS (SELECT FROM storage.buckets WHERE id = 'wedding-photos' AND file_size_limit = 10485760) THEN
        RAISE EXCEPTION 'Unexpected response duplication or legacy data change';
    END IF;
END $$;

ROLLBACK;

-- A new household, a revised party and an unissued old household coexist.
BEGIN;
INSERT INTO public.invitations (id,code,invitation_type,party_name,guest_names,party_size)
VALUES ('30000000-0000-0000-0000-000000000001','AB012','formal','Test',ARRAY['Alex'],1),
       ('30000000-0000-0000-0000-000000000002','OLD2','formal','Excluded',ARRAY['Lee'],1),
       ('30000000-0000-0000-0000-000000000004','AB012','informal','Test',ARRAY['Alex'],1);
INSERT INTO auth.users (id) VALUES ('a0000000-0000-0000-0000-000000000001');
INSERT INTO wedding_private.admin_users VALUES ('a0000000-0000-0000-0000-000000000001');
DO $$
DECLARE
    roster jsonb := '[
        {"invitation_id":"30000000-0000-0000-0000-000000000001","party_name":"Test","source_guest_names":["Alex"],"print_code":"AB012","reuse_original":true,"is_host":true,
         "guests":[{"name":"Alex","unnamed":false,"events":["wedding"]},{"name":"Jamie","unnamed":false,"events":["wedding"]}]},
        {"invitation_id":"30000000-0000-0000-0000-000000000003","party_name":"New","new_household":true,"print_code":"CDEF-6789",
         "guests":[{"name":"Chris","unnamed":false,"events":["wedding"]}]}
    ]';
    report jsonb;
BEGIN
    BEGIN
        PERFORM public.issue_formal_invitation_codes(jsonb_set(roster,'{0,print_code}','"AB013"'));
        RAISE EXCEPTION 'Mismatched code allowed';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'Original code does not match this household' THEN RAISE; END IF;
    END;
    IF public.issue_formal_invitation_codes(roster) <> 2 OR public.issue_formal_invitation_codes(roster) <> 0 THEN
        RAISE EXCEPTION 'Roster import or retry failed';
    END IF;
    IF (SELECT guest_names FROM public.invitations WHERE code='AB012' AND invitation_type='formal') IS DISTINCT FROM ARRAY['Alex'] OR
        (SELECT count(*) FROM public.invitations) <> 3 THEN RAISE EXCEPTION 'Source roster changed'; END IF;
    IF public.open_formal_rsvp(' ab012 ') #>> '{guests,1,name}' IS DISTINCT FROM 'Jamie'
        OR public.open_formal_rsvp('cdef-6789') #>> '{guests,0,name}' IS DISTINCT FROM 'Chris' THEN
        RAISE EXCEPTION 'Revised or new guest not returned'; END IF;
    PERFORM set_config('request.jwt.claim.sub','a0000000-0000-0000-0000-000000000001',true);
    report := public.wedding_admin_report();
    IF NOT EXISTS (SELECT FROM jsonb_array_elements(report->'formal') item WHERE item->>'is_host'='true' AND item->>'party_name'='Test') THEN
        RAISE EXCEPTION 'Host test missing'; END IF;
    IF jsonb_array_length(report->'formal') <> 2 OR report #>> '{unissued,0,party_name}' IS DISTINCT FROM 'Excluded'
       OR (report->'formal')::text LIKE '%Excluded%' THEN RAISE EXCEPTION 'Unissued totals wrong'; END IF;
END $$;
ROLLBACK;
