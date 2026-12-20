-- Formal RSVP cutover. Coordinates with the replacement frontend and admin page.
-- Existing invitations, informal/formal response rows and photos are preserved.
BEGIN;

CREATE SCHEMA IF NOT EXISTS wedding_private;
REVOKE ALL ON SCHEMA wedding_private FROM PUBLIC, anon, authenticated;

CREATE TABLE wedding_private.formal_access (
    invitation_id uuid PRIMARY KEY,
    source_id uuid UNIQUE REFERENCES public.invitations(id),
    party_name text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    is_host boolean NOT NULL DEFAULT false,
    reuse_original boolean NOT NULL DEFAULT false,
    code_hash bytea NOT NULL UNIQUE,
    guests jsonb NOT NULL
);

CREATE TABLE wedding_private.formal_answers (
    invitation_id uuid PRIMARY KEY REFERENCES wedding_private.formal_access(invitation_id),
    answers jsonb NOT NULL,
    version integer NOT NULL DEFAULT 1,
    submitted_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wedding_private.checkin (
    invitation_id uuid REFERENCES wedding_private.formal_access(invitation_id),
    guest_id text,
    birthdate date,
    citizenship text,
    PRIMARY KEY (invitation_id, guest_id)
);
ALTER TABLE wedding_private.checkin ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wedding_private.checkin FROM PUBLIC, anon, authenticated;

CREATE TABLE wedding_private.admin_users (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);

CREATE TABLE wedding_private.rsvp_attempts (
    minute timestamptz NOT NULL,
    source text NOT NULL,
    attempts integer NOT NULL,
    PRIMARY KEY (minute, source)
);

ALTER TABLE wedding_private.formal_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE wedding_private.formal_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE wedding_private.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE wedding_private.rsvp_attempts ENABLE ROW LEVEL SECURITY;

-- Keep the historical tables private, including when someone creates an Auth account.
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.informal_rsvp ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.formal_rsvp ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.invitations, public.informal_rsvp, public.formal_rsvp FROM PUBLIC, anon, authenticated;

DO $$
DECLARE item record;
BEGIN
    FOR item IN
        SELECT tablename, policyname FROM pg_policies
        WHERE schemaname = 'public' AND tablename IN ('invitations', 'informal_rsvp', 'formal_rsvp')
    LOOP
        EXECUTE format('DROP POLICY %I ON public.%I', item.policyname, item.tablename);
    END LOOP;
    FOR item IN
        SELECT p.oid::regprocedure AS signature
        FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('lookup_invitation', 'admin_get_invitations', 'admin_get_informal_rsvp',
              'admin_get_formal_rsvp', 'admin_get_rsvps', 'admin_get_planning_requests',
              'get_informal_rsvp_by_invitation', 'insert_informal_rsvp', 'update_informal_rsvp',
              'get_formal_rsvp_by_invitation', 'insert_formal_rsvp', 'update_formal_rsvp',
              'get_rsvp_by_invitation', 'insert_rsvp', 'update_rsvp',
              'get_planning_request_by_invitation', 'insert_planning_request', 'update_planning_request')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', item.signature);
    END LOOP;
END $$;

CREATE FUNCTION wedding_private.code_hash(code text) RETURNS bytea
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
    SELECT CASE WHEN length(code) <= 32 AND upper(regexp_replace(code, '[[:space:]-]', '', 'g'))
                 ~ '^[A-Z0-9]{5,16}$'
        THEN sha256(convert_to(upper(regexp_replace(code, '[[:space:]-]', '', 'g')), 'UTF8')) END
$$;

-- Both RPCs use this budget. The global limit also applies if the proxy omits
-- its client header. Store short-lived buckets and no raw client addresses.
CREATE FUNCTION wedding_private.allow_rsvp_request() RETURNS boolean
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
    bucket timestamptz := date_trunc('minute', statement_timestamp());
    headers jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
    client_key text := headers->>'cf-connecting-ip';
    count_in_bucket integer;
BEGIN
    DELETE FROM wedding_private.rsvp_attempts WHERE minute < bucket - interval '5 minutes';
    IF client_key IS NOT NULL AND length(client_key) <= 64 THEN
        INSERT INTO wedding_private.rsvp_attempts AS a VALUES (bucket, encode(sha256(convert_to(client_key, 'UTF8')), 'hex'), 1)
        ON CONFLICT (minute, source) DO UPDATE SET attempts = a.attempts + 1 WHERE a.attempts < 30
        RETURNING attempts INTO count_in_bucket;
        IF count_in_bucket IS NULL THEN RETURN false; END IF;
    END IF;
    INSERT INTO wedding_private.rsvp_attempts AS a VALUES (bucket, 'global', 1)
    ON CONFLICT (minute, source) DO UPDATE SET attempts = a.attempts + 1 WHERE a.attempts < 450
    RETURNING attempts INTO count_in_bucket;
    RETURN count_in_bucket IS NOT NULL;
END $$;

CREATE FUNCTION public.open_formal_rsvp(p_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF NOT wedding_private.allow_rsvp_request() THEN RETURN NULL; END IF;
    RETURN (
        SELECT jsonb_build_object('party_name', a.party_name, 'guests', a.guests,
            'version', coalesce(r.version, 0), 'response',
            CASE WHEN r.answers IS NULL THEN NULL ELSE jsonb_build_object(
                'party', (r.answers->'party') - 'message',
                'guests', (SELECT jsonb_agg(g - 'dietary' ORDER BY n)
                           FROM jsonb_array_elements(r.answers->'guests') WITH ORDINALITY v(g,n))
            ) END)
        FROM wedding_private.formal_access a
        LEFT JOIN wedding_private.formal_answers r ON r.invitation_id = a.invitation_id
        WHERE a.code_hash = wedding_private.code_hash(p_code)
          AND a.active
    );
END $$;

CREATE FUNCTION wedding_private.answer_text(answer jsonb, field text, max_chars integer) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE value text;
BEGIN
    IF answer->field IS NULL OR answer->field = 'null'::jsonb THEN RETURN NULL; END IF;
    value := regexp_replace(answer->>field, '^[[:space:]]+|[[:space:]]+$', '', 'g');
    IF jsonb_typeof(answer->field) <> 'string' OR length(value) > max_chars THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid RSVP answer';
    END IF;
    RETURN nullif(value, '');
END $$;

CREATE FUNCTION wedding_private.answer_choice(answer jsonb, field text, choices text[], required boolean)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE value text := wedding_private.answer_text(answer, field, 24);
BEGIN
    IF (required AND value IS NULL) OR (value IS NOT NULL AND value <> ALL(choices)) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid RSVP answer';
    END IF;
    RETURN value;
END $$;

CREATE FUNCTION wedding_private.validate_answers(guests jsonb, payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
    party jsonb := payload->'party';
    answers jsonb := payload->'guests';
    normalized_guests jsonb := '[]';
    normalized_party jsonb;
    guest jsonb;
    answer jsonb;
    event_key text;
    state text;
    choices text[] := ARRAY['yes','no','undecided'];
    name text;
    events jsonb;
    accepted integer := 0;
    accommodation text;
BEGIN
    IF jsonb_typeof(party) IS DISTINCT FROM 'object' OR jsonb_typeof(answers) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid RSVP answer';
    END IF;
    IF jsonb_array_length(guests) <> jsonb_array_length(answers) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid guest list';
    END IF;
    FOR guest, answer IN
        SELECT g.value, a.value
        FROM jsonb_array_elements(guests) WITH ORDINALITY g
        JOIN jsonb_array_elements(answers) WITH ORDINALITY a USING (ordinality)
        ORDER BY g.ordinality
    LOOP
        IF answer->>'id' IS DISTINCT FROM guest->>'id' THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid guest list';
        END IF;
        state := wedding_private.answer_choice(answer, 'attendance', ARRAY['accepted','declined'], true);
        IF state = 'declined' THEN
            normalized_guests := normalized_guests || jsonb_build_object('id', guest->'id', 'attendance', state);
            CONTINUE;
        END IF;
        accepted := accepted + 1;
        accommodation := coalesce(accommodation,
            wedding_private.answer_choice(party, 'accommodation', ARRAY['onsite','offsite'], true));
        name := NULL;
        IF guest->>'unnamed' = 'true' THEN
            name := wedding_private.answer_text(answer, 'name', 120);
            IF name IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Guest name required'; END IF;
        END IF;
        IF accommodation = 'onsite' THEN
            SELECT jsonb_object_agg(event, true) INTO events
            FROM jsonb_array_elements_text(guest->'events') AS included(event);
        ELSE
            events := answer->'events';
            IF guest->'events' ? 'wedding' AND jsonb_typeof(events) = 'object' THEN
                events := events || '{"wedding":true}'::jsonb;
            END IF;
            IF jsonb_typeof(events) IS DISTINCT FROM 'object' OR
                (SELECT count(*) FROM jsonb_object_keys(events)) <> jsonb_array_length(guest->'events') THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid event answers';
            END IF;
            FOR event_key IN SELECT jsonb_array_elements_text(guest->'events') LOOP
                IF jsonb_typeof(events->event_key) IS DISTINCT FROM 'boolean' THEN
                    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid event answers';
                END IF;
            END LOOP;
        END IF;
        normalized_guests := normalized_guests || jsonb_build_object(
            'id', guest->'id', 'attendance', state, 'name', name, 'events', events,
            'dietary', wedding_private.answer_text(answer, 'dietary', 500),
            'horseback', wedding_private.answer_choice(answer, 'horseback', choices, false),
            'florence', wedding_private.answer_choice(answer, 'florence', choices, false)
        );
    END LOOP;

    normalized_party := jsonb_build_object('message', wedding_private.answer_text(party, 'message', 1000));
    IF accepted > 0 THEN
        normalized_party := normalized_party || jsonb_build_object(
            'accommodation', accommodation,
            'transport', wedding_private.answer_choice(party, 'transport', ARRAY['rental','own','shuttle'], true)
        );
    END IF;
    RETURN jsonb_build_object('party', normalized_party, 'guests', normalized_guests);
END $$;

CREATE FUNCTION public.save_formal_rsvp(p_code text, p_version integer, p_answers jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    scope wedding_private.formal_access;
    saved wedding_private.formal_answers;
    validated jsonb;
    next_version integer;
    guest jsonb;
    dob text;
    country text;
    has_checkin boolean := false;
BEGIN
    IF NOT wedding_private.allow_rsvp_request() OR p_version IS NULL OR p_version < 0
       OR p_answers IS NULL OR pg_column_size(p_answers) > 65536 THEN
        RETURN jsonb_build_object('status', 'unavailable');
    END IF;
    SELECT a.* INTO scope FROM wedding_private.formal_access a
    WHERE a.code_hash = wedding_private.code_hash(p_code) AND a.active
    FOR UPDATE OF a;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'unavailable'); END IF;

    BEGIN
        validated := wedding_private.validate_answers(scope.guests, p_answers);
    EXCEPTION WHEN invalid_parameter_value THEN
        RETURN jsonb_build_object('status', 'invalid');
    END;

    SELECT * INTO saved FROM wedding_private.formal_answers WHERE invitation_id = scope.invitation_id;
    -- Free text may include sensitive information. Preserve blanks on edits
    -- without returning saved notes or dietary restrictions to a code holder.
    IF saved.version IS NOT NULL THEN
        IF validated #>> '{party,message}' IS NULL AND saved.answers #>> '{party,message}' IS NOT NULL THEN
            validated := jsonb_set(validated, '{party,message}', saved.answers #> '{party,message}');
        END IF;
        validated := jsonb_set(validated, '{guests}', (
            SELECT jsonb_agg(CASE
                WHEN g->>'attendance' = 'accepted' AND g->>'dietary' IS NULL AND old->>'dietary' IS NOT NULL
                THEN jsonb_set(g, '{dietary}', old->'dietary') ELSE g END ORDER BY n)
            FROM jsonb_array_elements(validated->'guests') WITH ORDINALITY v(g,n)
            JOIN jsonb_array_elements(saved.answers->'guests') WITH ORDINALITY previous(old,n) USING (n)
        ));
    END IF;
    IF validated #>> '{party,accommodation}' = 'onsite' THEN
        SELECT EXISTS (
            SELECT FROM jsonb_array_elements(p_answers->'guests') g
            WHERE g->>'attendance' = 'accepted'
                AND (coalesce(g->>'birthdate','') <> '' OR coalesce(g->>'citizenship','') <> '')
        ) INTO has_checkin;
    END IF;
    IF saved.answers = validated AND NOT has_checkin THEN
        RETURN jsonb_build_object('status', 'saved', 'version', saved.version);
    END IF;
    IF p_version <> coalesce(saved.version, 0) THEN RETURN jsonb_build_object('status', 'conflict'); END IF;

    -- Only after the full guest list and revision have been checked. Never return
    -- these values via the invitation or compare them in guest-visible responses.
    BEGIN
        FOR guest IN SELECT jsonb_array_elements(p_answers->'guests') LOOP
            IF validated #>> '{party,accommodation}' IS DISTINCT FROM 'onsite'
               OR guest->>'attendance' <> 'accepted' THEN
                DELETE FROM wedding_private.checkin
                WHERE invitation_id = scope.invitation_id AND guest_id = guest->>'id';
                CONTINUE;
            END IF;
            dob := wedding_private.answer_text(guest, 'birthdate', 10);
            country := wedding_private.answer_text(guest, 'citizenship', 100);
            IF dob IS NULL AND country IS NULL THEN CONTINUE; END IF;
            IF dob IS NOT NULL AND (dob !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                OR dob::date NOT BETWEEN DATE '1900-01-01' AND current_date) THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid birth date';
            END IF;
            INSERT INTO wedding_private.checkin AS c VALUES (scope.invitation_id, guest->>'id', dob::date, country)
            ON CONFLICT (invitation_id, guest_id) DO UPDATE
            SET birthdate = coalesce(excluded.birthdate, c.birthdate),
                citizenship = coalesce(excluded.citizenship, c.citizenship);
        END LOOP;
    EXCEPTION WHEN data_exception THEN
        RETURN jsonb_build_object('status', 'invalid');
    END;

    INSERT INTO wedding_private.formal_answers AS r (invitation_id, answers)
    VALUES (scope.invitation_id, validated)
    ON CONFLICT (invitation_id) DO UPDATE
    SET answers = excluded.answers, version = r.version + 1, updated_at = now()
    RETURNING version INTO next_version;
    RETURN jsonb_build_object('status', 'saved', 'version', next_version);
END $$;

-- Snapshot the approved print roster independently of the earlier invitation records.
-- A linked household must match its source before any reviewed guest changes.
CREATE FUNCTION public.issue_formal_invitation_codes(p_invitations jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    entry jsonb;
    guest jsonb;
    roster jsonb;
    existing wedding_private.formal_access;
    invitation public.invitations;
    target_id uuid;
    source uuid;
    title text;
    original boolean;
    host boolean;
    hash bytea;
    position integer;
    count_issued integer := 0;
BEGIN
    IF jsonb_typeof(p_invitations) IS DISTINCT FROM 'array'
        OR jsonb_array_length(p_invitations) NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION 'Invalid issuance batch';
    END IF;
    FOR entry IN SELECT value FROM jsonb_array_elements(p_invitations) ORDER BY value->>'invitation_id' LOOP
        target_id := (entry->>'invitation_id')::uuid;
        title := wedding_private.answer_text(entry, 'party_name', 200);
        hash := wedding_private.code_hash(entry->>'print_code');
        IF target_id IS NULL OR title IS NULL OR hash IS NULL
            OR jsonb_typeof(entry->'guests') IS DISTINCT FROM 'array'
            OR jsonb_array_length(entry->'guests') = 0 THEN
            RAISE EXCEPTION 'Invalid print roster';
        END IF;
        SELECT * INTO invitation FROM public.invitations WHERE id = target_id;
        source := invitation.id;
        original := coalesce(entry->'reuse_original' = 'true'::jsonb, false);
        host := coalesce(entry->'is_host' = 'true'::jsonb, false);
        IF original THEN
            IF source IS NULL OR invitation.code IS DISTINCT FROM entry->>'print_code'
                OR NOT EXISTS (SELECT FROM public.invitations i WHERE i.invitation_type = 'informal'
                    AND i.code = invitation.code AND i.guest_names = invitation.guest_names) THEN
                RAISE EXCEPTION 'Original code does not match this household';
            END IF;
        ELSIF upper(replace(entry->>'print_code','-','')) !~ '^([23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}){1,2}$'
            OR EXISTS (SELECT FROM public.invitations i WHERE wedding_private.code_hash(i.code) = hash) THEN
            RAISE EXCEPTION 'Invalid or previously reserved code';
        END IF;
        IF entry->'new_household' = 'true'::jsonb THEN
            IF source IS NOT NULL THEN RAISE EXCEPTION 'New household ID already in use'; END IF;
        ELSIF source IS NULL OR invitation.invitation_type IS DISTINCT FROM 'formal'
            OR invitation.active IS FALSE OR title IS DISTINCT FROM invitation.party_name
            OR coalesce(entry->'source_guest_names',
                (SELECT jsonb_agg(x->>'name' ORDER BY n)
                 FROM jsonb_array_elements(entry->'guests') WITH ORDINALITY v(x,n)))
                IS DISTINCT FROM to_jsonb(invitation.guest_names) THEN
            RAISE EXCEPTION 'The reviewed roster does not match an active formal invitation';
        END IF;
        roster := '[]';
        position := 0;
        SELECT * INTO existing FROM wedding_private.formal_access WHERE invitation_id = target_id;
        FOR guest IN SELECT jsonb_array_elements(entry->'guests') LOOP
            position := position + 1;
            IF wedding_private.answer_text(guest, 'name', 120) IS NULL
                OR jsonb_typeof(guest->'unnamed') IS DISTINCT FROM 'boolean'
                OR jsonb_typeof(guest->'events') IS DISTINCT FROM 'array'
                OR jsonb_array_length(guest->'events') NOT BETWEEN 1 AND 3
                OR EXISTS (SELECT FROM jsonb_array_elements_text(guest->'events') e
                           WHERE e IS NULL OR e NOT IN ('welcome','wedding','farewell'))
                OR (SELECT count(DISTINCT e) FROM jsonb_array_elements_text(guest->'events') e)
                    <> jsonb_array_length(guest->'events') THEN
                RAISE EXCEPTION 'The reviewed guest or event scope is invalid';
            END IF;
            roster := roster || jsonb_build_object(
                'id', coalesce(existing.guests->(position - 1)->>'id', gen_random_uuid()::text),
                'name', CASE WHEN guest->>'unnamed' = 'true' THEN 'Your guest' ELSE guest->>'name' END,
                'unnamed', guest->'unnamed', 'events', guest->'events'
            );
        END LOOP;
        IF existing.invitation_id IS NOT NULL THEN
            IF existing.code_hash <> hash OR existing.guests <> roster
                OR existing.is_host <> host OR existing.reuse_original <> original
                OR existing.party_name <> title OR existing.source_id IS DISTINCT FROM source THEN
                RAISE EXCEPTION 'A previously issued formal invitation was changed';
            END IF;
        ELSE
            INSERT INTO wedding_private.formal_access (invitation_id, source_id, party_name, code_hash, guests, is_host, reuse_original)
            VALUES (target_id, source, title, hash, roster, host, original);
            count_issued := count_issued + 1;
        END IF;
    END LOOP;
    RETURN count_issued;
END $$;

CREATE FUNCTION public.wedding_admin_report() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM wedding_private.admin_users WHERE user_id = auth.uid()) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Admin access required';
    END IF;
    RETURN jsonb_build_object(
        'formal', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                'invitation_id', a.invitation_id, 'party_name', a.party_name, 'is_host', a.is_host,
                'email', i.email, 'guests', a.guests, 'response', r.answers,
                'submitted_at', r.submitted_at, 'updated_at', r.updated_at
            ) ORDER BY r.updated_at DESC NULLS LAST, a.party_name)
            FROM wedding_private.formal_access a
            LEFT JOIN public.invitations i ON i.id = a.source_id
            LEFT JOIN wedding_private.formal_answers r ON r.invitation_id = a.invitation_id
            WHERE a.active
        ), '[]'::jsonb),
        'unissued', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                'invitation_id', i.id, 'party_name', i.party_name, 'guest_names', i.guest_names
            ) ORDER BY i.party_name)
            FROM public.invitations i
            WHERE i.invitation_type = 'formal' AND i.active IS DISTINCT FROM false
              AND NOT EXISTS (SELECT FROM wedding_private.formal_access a WHERE a.source_id = i.id)
        ), '[]'::jsonb),
        'informal', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                'party_name', i.party_name, 'guest_names', i.guest_names, 'sent_at', i.sent_at,
                'response', to_jsonb(r) - 'id' - 'invitation_id', 'email', i.email
            ) ORDER BY i.party_name)
            FROM public.invitations i
            LEFT JOIN public.informal_rsvp r ON r.invitation_id = i.id
            WHERE i.invitation_type = 'informal'
        ), '[]'::jsonb),
        'legacy_formal', coalesce((
            SELECT jsonb_agg(jsonb_build_object('party_name', i.party_name, 'response', to_jsonb(r)))
            FROM public.formal_rsvp r JOIN public.invitations i ON i.id = r.invitation_id
        ), '[]'::jsonb)
    );
END $$;

CREATE FUNCTION public.wedding_checkin_report() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
    IF NOT EXISTS (SELECT FROM wedding_private.admin_users WHERE user_id = auth.uid()) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Admin access required';
    END IF;
    RETURN (
        SELECT coalesce(jsonb_agg(jsonb_build_object(
            'household', a.party_name, 'guest', coalesce(g->>'name', roster->>'name'),
            'birthdate', c.birthdate, 'citizenship', c.citizenship
        ) ORDER BY a.party_name, roster->>'name'), '[]'::jsonb)
        FROM wedding_private.formal_answers r
        JOIN wedding_private.formal_access a USING (invitation_id)
        CROSS JOIN LATERAL jsonb_array_elements(r.answers->'guests') g
        JOIN LATERAL jsonb_array_elements(a.guests) roster ON roster->>'id' = g->>'id'
        LEFT JOIN wedding_private.checkin c ON c.invitation_id = a.invitation_id AND c.guest_id = g->>'id'
        WHERE r.answers #>> '{party,accommodation}' = 'onsite' AND g->>'attendance' = 'accepted'
            AND a.active AND NOT a.is_host
    );
END $$;

REVOKE EXECUTE ON FUNCTION public.wedding_checkin_report() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wedding_checkin_report() TO authenticated;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA wedding_private FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.open_formal_rsvp(text), public.save_formal_rsvp(text, integer, jsonb),
    public.issue_formal_invitation_codes(jsonb), public.wedding_admin_report() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_formal_rsvp(text), public.save_formal_rsvp(text, integer, jsonb) TO anon;
GRANT EXECUTE ON FUNCTION public.issue_formal_invitation_codes(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.wedding_admin_report() TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
