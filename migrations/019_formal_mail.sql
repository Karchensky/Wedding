-- Apply after 018, before activating the roster. Configure the single endpoint
-- and token using bound parameters over a verified connection. No guest input
-- controls the recipient, subject, endpoint or authorization.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE TABLE wedding_private.mail_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    endpoint text NOT NULL CHECK (endpoint ~ '^https://[a-z0-9]+[.]supabase[.]co/functions/v1/formal-rsvp-mail$'),
    anon_jwt text NOT NULL,
    token text NOT NULL CHECK (length(token) >= 48)
);
CREATE TABLE wedding_private.mail_queue (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    invitation_id uuid REFERENCES wedding_private.formal_access(invitation_id),
    revision integer,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    requested_at timestamptz,
    claimed_at timestamptz,
    sent_at timestamptz,
    attempts integer NOT NULL DEFAULT 0,
    request_id bigint,
    UNIQUE (invitation_id,revision)
);
ALTER TABLE wedding_private.mail_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE wedding_private.mail_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wedding_private.mail_settings,wedding_private.mail_queue FROM PUBLIC,anon,authenticated;
CREATE FUNCTION wedding_private.send_pending_mail() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE config wedding_private.mail_settings; job uuid; request bigint;
BEGIN
    SELECT * INTO config FROM wedding_private.mail_settings;
    IF NOT FOUND THEN RETURN; END IF;
    FOR job IN SELECT id FROM wedding_private.mail_queue
        WHERE sent_at IS NULL AND attempts < 5
          AND (requested_at IS NULL OR requested_at < now() - interval '3 minutes')
          AND (claimed_at IS NULL OR claimed_at < now() - interval '3 minutes')
        ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED
    LOOP
        SELECT net.http_post(url:=config.endpoint, body:=jsonb_build_object('id',job),
            headers:=jsonb_build_object('Authorization','Bearer ' || config.anon_jwt,'Content-Type','application/json','x-wedding-mail',config.token),
            timeout_milliseconds:=30000) INTO request;
        UPDATE wedding_private.mail_queue SET attempts=attempts+1,requested_at=now(),request_id=request WHERE id=job;
    END LOOP;
END $$;

CREATE FUNCTION wedding_private.notify_formal_reply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE party wedding_private.formal_access;
BEGIN
    SELECT * INTO STRICT party FROM wedding_private.formal_access WHERE invitation_id=NEW.invitation_id;
    INSERT INTO wedding_private.mail_queue(invitation_id,revision,payload)
    SELECT NEW.invitation_id, NEW.version, jsonb_build_object(
        'revision',NEW.version, 'host',party.is_host, 'household',party.party_name,
        'stay',NEW.answers #>> '{party,accommodation}',
        'accepted',count(*) FILTER (WHERE g->>'attendance'='accepted'),
        'declined',count(*) FILTER (WHERE g->>'attendance'='declined'),
        'welcome',count(*) FILTER (WHERE g #>> '{events,welcome}'='true'),
        'wedding',count(*) FILTER (WHERE g #>> '{events,wedding}'='true'),
        'farewell',count(*) FILTER (WHERE g #>> '{events,farewell}'='true'))
    FROM jsonb_array_elements(NEW.answers->'guests') g;
    BEGIN
        PERFORM wedding_private.send_pending_mail();
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Wedding notification queued for retry';
    END;
    RETURN NEW;
END $$;

CREATE TRIGGER notify_formal_reply AFTER INSERT OR UPDATE ON wedding_private.formal_answers
FOR EACH ROW EXECUTE FUNCTION wedding_private.notify_formal_reply();

CREATE FUNCTION public.claim_wedding_mail(p_id uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
    UPDATE wedding_private.mail_queue SET claimed_at=now()
    WHERE id=p_id AND sent_at IS NULL AND (claimed_at IS NULL OR claimed_at < now()-interval '3 minutes')
    RETURNING payload
$$;
CREATE FUNCTION public.complete_wedding_mail(p_id uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
    UPDATE wedding_private.mail_queue SET sent_at=now(), payload='{}'::jsonb
    WHERE id=p_id AND claimed_at IS NOT NULL AND sent_at IS NULL RETURNING true
$$;
REVOKE EXECUTE ON FUNCTION public.claim_wedding_mail(uuid), public.complete_wedding_mail(uuid),
    wedding_private.send_pending_mail(), wedding_private.notify_formal_reply() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_wedding_mail(uuid), public.complete_wedding_mail(uuid) TO service_role;
SELECT cron.schedule('retry-wedding-notifications','*/5 * * * *','SELECT wedding_private.send_pending_mail()');
NOTIFY pgrst,'reload schema';
COMMIT;
