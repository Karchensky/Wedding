/**
 * Apply one explicitly selected migration. The production launch guide uses
 * the Supabase SQL Editor, which avoids replaying historical migrations.
 */
require('dotenv').config({ quiet: true });
const { Client } = require('pg');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

async function runMigration() {
    const [file, ...other] = process.argv.slice(2);
    if (!file || other.length || !/^\d{3}_[a-z0-9_]+\.sql$/.test(file)) {
        throw new Error('Specify exactly one migration filename with npm run migrate -- <filename.sql>.');
    }
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is missing.');

    const sql = readFileSync(resolve(__dirname, '..', 'migrations', file), 'utf8');
    const connection = new URL(process.env.DATABASE_URL);
    for (const option of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert']) connection.searchParams.delete(option);
    const certificate = process.env.DATABASE_CA_FILE;
    const client = new Client({
        connectionString: connection.toString(),
        ssl: { rejectUnauthorized: true, ca: certificate ? readFileSync(certificate, 'utf8') : undefined }
    });
    try {
        await client.connect();
        await client.query(sql);
        console.log('Applied ' + file);
    } catch (error) {
        throw new Error('Migration failed (' + (error.code || error.name) + '). Check the target database and migration state.');
    } finally {
        await client.end();
    }
}

runMigration().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
