// Real PostgreSQL/RLS via PGlite; email delivery and HTTP auth are fixtures.
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';

export async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;
  `);
  await db.exec(await readFile(new URL('../../supabase/migrations/202611300001_learning_sync.sql', import.meta.url), 'utf8'));
  async function asUser(user, fn, role = 'authenticated') {
    return db.transaction(async tx => {
      await tx.exec('set local role ' + role);
      await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [user || '']);
      return fn(tx);
    });
  }
  async function rpc(user, device, sequence, cursor, changes) {
    return asUser(user, async tx => (await tx.query('select public.sync_learning_changes($1::uuid,$2::bigint,$3::bigint,$4::jsonb) as page',
      [device, sequence, cursor, JSON.stringify(changes)])).rows[0].page);
  }
  return {db, asUser, rpc};
}

export async function startBackend() {
  const pg = await database();
  const users = new Map(), sessions = new Map(), refresh = new Map(), calls = [];
  let online = true;
  const issue = user => {
    const access_token = 'access-' + randomUUID(), refresh_token = 'refresh-' + randomUUID();
    sessions.set(access_token, user); refresh.set(refresh_token, user);
    return {access_token, refresh_token, expires_in: 3600, user};
  };
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, apikey, content-type');
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = text ? JSON.parse(text) : {};
      calls.push({path: req.url, body});
      if (!online) { res.writeHead(503).end('{}'); return; }
      if (req.url === '/auth/v1/otp') { res.end('{}'); return; }
      if (req.url === '/auth/v1/verify') {
        if (body.token !== '123456') { res.writeHead(403).end('{}'); return; }
        let user = users.get(body.email);
        if (!user) {
          user = {id: randomUUID(), email: body.email}; users.set(body.email, user);
          await pg.db.query('insert into auth.users(id) values ($1)', [user.id]);
        }
        res.end(JSON.stringify(issue(user))); return;
      }
      if (req.url === '/auth/v1/token?grant_type=refresh_token') {
        const user = refresh.get(body.refresh_token);
        if (!user) { res.writeHead(400).end('{"error_code":"refresh_token_not_found"}'); return; }
        refresh.delete(body.refresh_token); res.end(JSON.stringify(issue(user))); return;
      }
      const user = sessions.get((req.headers.authorization || '').replace(/^Bearer /, ''));
      if (!user) { res.writeHead(401).end('{}'); return; }
      if (req.url === '/auth/v1/logout?scope=local') { res.writeHead(204).end(); return; }
      if (req.url === '/rest/v1/rpc/sync_learning_changes') {
        const page = await pg.rpc(user.id, body.p_device_id, body.p_sequence, body.p_cursor, body.p_changes);
        res.end(JSON.stringify(page)); return;
      }
      res.writeHead(404).end('{}');
    } catch (error) { res.writeHead(400).end(JSON.stringify({code: error.code || 'fixture_error', message: error.message})); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {url: 'http://127.0.0.1:' + server.address().port, calls, users, sessions, pg,
    setOnline(value) { online = value; },
    close: async () => { await new Promise(resolve => server.close(resolve)); await pg.db.close(); }};
}
