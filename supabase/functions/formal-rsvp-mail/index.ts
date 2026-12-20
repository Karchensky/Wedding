import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const webhook = Deno.env.get("FORMAL_MAIL_TOKEN");
const recipients = (Deno.env.get("FORMAL_MAIL_RECIPIENTS") || "").split(",").map(s => s.trim()).filter(Boolean);

async function rpc(action: string, params: Record<string, unknown>) {
  const response = await fetch(url + "/rest/v1/rpc/" + action, {
    method: "POST",
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify(params)
  });
  if (!response.ok) throw new Error("Notification queue unavailable");
  return await response.json();
}

// Only accept a server-generated queue ID. Recipient addresses and content
// cannot be supplied by browsers or by the calling webhook.
Deno.serve(async req => {
  if (!webhook || req.method !== "POST" || req.headers.get("x-wedding-mail") !== webhook) {
    return new Response("Unauthorized", {status: 401});
  }
  let phase = "claim";
  try {
    if (new Set(recipients).size !== 2) throw new Error("Recipient configuration");
    const {id} = await req.json();
    if (!/^[0-9a-f-]{36}$/.test(id)) return new Response("Bad request", {status: 400});
    const item = await rpc("claim_wedding_mail", {p_id:id});
    if (!item) return new Response("No pending message");
    phase = "smtp";
    const user = Deno.env.get("GMAIL_USER")!;
    const client = new SMTPClient({
      connection: {hostname: "smtp.gmail.com", port: 465, tls: true,
        auth: {username:user, password:Deno.env.get("GMAIL_APP_PASSWORD")!}}
    });
    const title = item.test ? "Wedding RSVP notification test" :
      (item.host ? "Host test · " : "") + (item.revision === 1 ? "New wedding RSVP" : "Updated wedding RSVP");
    const lines = item.test
      ? ["Email notifications are connected for Emily and Bryan.", "This test did not submit a guest RSVP."]
      : [item.household, item.accepted + " attending · " + item.declined + " declined",
          "Welcome dinner " + item.welcome + " · Wedding " + item.wedding + " · Farewell dinner " + item.farewell,
          item.stay === "onsite" ? "On-site stay requested" : item.stay === "offsite" ? "Staying off-site" : ""];
    const content = lines.filter(Boolean).join("\n") + "\n\nhttps://karchensky.github.io/Wedding/admin.html";
    try {
      await client.send({from:user, to:recipients, subject:title, content});
      phase = "receipt";
      await rpc("complete_wedding_mail", {p_id:id});
    } finally {
      try { await client.close(); } catch { /* Delivery result is independent of disconnect. */ }
    }
    return new Response("Sent");
  } catch {
    console.error("Wedding notification failed at", phase);
    return new Response(phase, {status:502});
  }
});
