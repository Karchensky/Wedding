/**
 * Supabase client configuration (safe to commit).
 * Uses the public anon key only; access is restricted by RLS and RPC functions.
 * Never commit .env — it holds the service role key and email credentials.
 */

const SUPABASE_URL = 'https://dutvixuprybiwxsdvzdf.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR1dHZpeHVwcnliaXd4c2R2emRmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjcwMjU4OTAsImV4cCI6MjA4MjYwMTg5MH0.pVXr3FHAO7gPYBU6vwKlyuRQZOmVlFgwP7HyDoCWUbY';

// Initialize client (CDN exposes window.supabase.createClient)
var supabaseClient = null;

if (window.supabase && typeof window.supabase.createClient === 'function') {
    supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { persistSession: false, detectSessionInUrl: false }
    });
}
