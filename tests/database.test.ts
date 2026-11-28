import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';

/**
 * Runs the real migrations in PGlite (an actual PostgreSQL engine) with minimal
 * stand-ins for Supabase's auth/storage schemas, then exercises RLS as each role.
 */
let db: PGlite;
const U = {
  owner: '00000000-0000-0000-0000-000000000001',
  agent: '00000000-0000-0000-0000-000000000002',
  outsider: '00000000-0000-0000-0000-000000000003',
  analyst: '00000000-0000-0000-0000-000000000004',
  marketing: '00000000-0000-0000-0000-000000000005',
  otherOwner: '00000000-0000-0000-0000-000000000006',
};
let wid: string; // workspace A
let widB: string; // workspace B (other tenant)
let accA: string;
let accB: string;
let convAssigned: string;
let convOpen: string;

async function asUser(uid: string, sql: string, params: any[] = []) {
  await db.exec(`set role authenticated; set request.jwt.claim.sub='${uid}';`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec('reset role;');
  }
}
async function asAnon(sql: string) {
  await db.exec('set role anon;');
  try {
    return await db.query(sql);
  } finally {
    await db.exec('reset role;');
  }
}
const action = (uid: string, name: string, payload: object) =>
  asUser(uid, 'select public.app_action($1, $2) result', [name, payload]);

async function ingest(args: Partial<Record<string, any>> = {}) {
  const a = {
    workspace: wid, account: accA, platform: 'facebook', kind: 'message', thread: 'psid-1', id: 'm1',
    direction: 'inbound', author: 'Customer', content: 'Hello', attachments: [], sentAt: '2026-11-28T10:00:00Z',
    editedAt: null, conversation: {}, backfill: false, ...args,
  };
  const r = await db.query(
    'select * from public.ingest_message($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::timestamptz,$12::timestamptz,$13::jsonb,$14)',
    [a.workspace, a.account, a.platform, a.kind, a.thread, a.id, a.direction, a.author, a.content,
      JSON.stringify(a.attachments), a.sentAt, a.editedAt, JSON.stringify(a.conversation), a.backfill],
  );
  return r.rows[0] as { changed: boolean; conversation_id: string };
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(id uuid default gen_random_uuid(), name text, bucket_id text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql as $$ select string_to_array($1, '/') $$;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated;  -- mimic Supabase defaults
  `);
  for (const file of readdirSync('supabase/migrations').filter((x) => x.endsWith('.sql')).sort()) {
    await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
  }
  for (const [id, email] of [
    [U.owner, 'owner@example.test'], [U.agent, 'agent@example.test'], [U.outsider, 'other@example.test'],
    [U.analyst, 'analyst@example.test'], [U.marketing, 'marketing@example.test'], [U.otherOwner, 'b-owner@example.test'],
  ]) await db.query('insert into auth.users(id, email) values($1, $2)', [id, email]);

  wid = ((await action(U.owner, 'createWorkspace', { name: 'Workspace A' })).rows[0] as any).result.id;
  widB = ((await action(U.otherOwner, 'createWorkspace', { name: 'Workspace B' })).rows[0] as any).result.id;
  for (const [email, role] of [['agent@example.test', 'agent'], ['analyst@example.test', 'analyst'], ['marketing@example.test', 'marketing']]) {
    await action(U.owner, 'manageMember', { workspaceId: wid, email, role });
  }
  accA = ((await db.query(`insert into connected_accounts(workspace_id, platform, external_id, name) values($1,'facebook','page-A','Page A') returning id`, [wid])).rows[0] as any).id;
  accB = ((await db.query(`insert into connected_accounts(workspace_id, platform, external_id, name) values($1,'facebook','page-B','Page B') returning id`, [widB])).rows[0] as any).id;
  await db.query(`insert into channel_credentials(account_id, workspace_id, secret_ciphertext) values($1,$2,'v1.fake.ciphertext')`, [accA, wid]);
  convAssigned = (await ingest({ thread: 'psid-1', id: 'a1' })).conversation_id;
  convOpen = (await ingest({ thread: 'psid-2', id: 'b1' })).conversation_id;
  await db.query('update conversations set assigned_to=$1 where id=$2', [U.agent, convAssigned]);
  await ingest({ workspace: widB, account: accB, thread: 'x', id: 'x1' });
}, 30000);
afterAll(async () => { await db?.close(); });

describe('tenant isolation (RLS)', () => {
  it('non-members see nothing in any tenant table', async () => {
    for (const table of ['workspaces', 'workspace_members', 'connected_accounts', 'conversations', 'messages', 'notifications', 'saved_replies']) {
      expect((await asUser(U.outsider, `select * from ${table}`)).rows, table).toHaveLength(0);
    }
  });
  it('members of workspace A never see workspace B rows', async () => {
    const rows = (await asUser(U.owner, 'select workspace_id from conversations')).rows as any[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.workspace_id === wid)).toBe(true);
    expect((await asUser(U.owner, 'select * from connected_accounts where id=$1', [accB])).rows).toHaveLength(0);
  });
  it('support agents only see conversations assigned to them, and their messages', async () => {
    expect((await asUser(U.agent, 'select id from conversations')).rows).toEqual([{ id: convAssigned }]);
    const msgs = (await asUser(U.agent, 'select conversation_id from messages')).rows as any[];
    expect(msgs.length).toBeGreaterThan(0);
    expect(msgs.every((m) => m.conversation_id === convAssigned)).toBe(true);
  });
  it('admin, marketing and analyst see the whole workspace inbox', async () => {
    for (const uid of [U.owner, U.marketing, U.analyst]) {
      expect((await asUser(uid, 'select id from conversations')).rows).toHaveLength(2);
    }
  });
  it('only admins read audit logs; agents cannot read notifications', async () => {
    expect((await asUser(U.owner, 'select * from audit_logs')).rows.length).toBeGreaterThan(0);
    for (const uid of [U.marketing, U.agent, U.analyst]) expect((await asUser(uid, 'select * from audit_logs')).rows).toHaveLength(0);
    expect((await asUser(U.agent, 'select * from notifications')).rows).toHaveLength(0);
  });
  it('composite foreign keys block cross-tenant references', async () => {
    // A conversation in workspace A cannot point at workspace B account.
    await expect(db.query(
      `insert into conversations(workspace_id, account_id, platform, kind, external_thread_id) values($1,$2,'facebook','message','bad')`,
      [wid, accB],
    )).rejects.toThrow();
  });
});

describe('secrets are unreachable from the browser', () => {
  const secretTables = ['channel_credentials', 'oauth_states', 'pending_connections', 'webhook_events', 'send_operations', 'deletion_requests'];
  it('authenticated sessions (even admins) cannot read secret tables', async () => {
    for (const t of secretTables) await expect(asUser(U.owner, `select * from ${t}`), t).rejects.toThrow(/permission denied/);
  });
  it('anonymous sessions cannot read anything', async () => {
    for (const t of [...secretTables, 'conversations', 'messages', 'workspaces']) await expect(asAnon(`select * from ${t}`), t).rejects.toThrow(/permission denied/);
  });
  it('authenticated sessions cannot write tenant tables directly', async () => {
    await expect(asUser(U.owner, `update conversations set status='resolved'`)).rejects.toThrow(/permission denied/);
    await expect(asUser(U.owner, `insert into messages(workspace_id) values('${wid}')`)).rejects.toThrow(/permission denied/);
    await expect(asUser(U.owner, `delete from connected_accounts`)).rejects.toThrow(/permission denied/);
  });
  it('browser sessions cannot call the ingestion function', async () => {
    await expect(asUser(U.owner, `select * from public.ingest_message('${wid}','${accA}','facebook','message','t','m','inbound','a','c','[]'::jsonb, now())`)).rejects.toThrow();
  });
  it('credentials still exist for the service role (sanity)', async () => {
    expect((await db.query('select * from channel_credentials')).rows).toHaveLength(1);
  });
});

describe('role-gated actions (app_action)', () => {
  it('analysts cannot mutate; agents cannot reassign or touch unassigned conversations', async () => {
    await expect(action(U.analyst, 'updateConversation', { workspaceId: wid, conversationId: convAssigned, priority: true })).rejects.toThrow(/read-only/);
    await expect(action(U.agent, 'updateConversation', { workspaceId: wid, conversationId: convAssigned, assignedTo: U.owner })).rejects.toThrow(/Manager/);
    await expect(action(U.agent, 'updateConversation', { workspaceId: wid, conversationId: convOpen, priority: true })).rejects.toThrow(/denied/);
  });
  it('agents can update their own assigned conversation; managers can assign', async () => {
    await action(U.agent, 'updateConversation', { workspaceId: wid, conversationId: convAssigned, priority: true });
    expect(((await db.query('select priority from conversations where id=$1', [convAssigned])).rows[0] as any).priority).toBe(true);
    await action(U.marketing, 'updateConversation', { workspaceId: wid, conversationId: convOpen, assignedTo: U.agent });
  });
  it('cannot assign to someone outside the workspace', async () => {
    await expect(action(U.owner, 'updateConversation', { workspaceId: wid, conversationId: convOpen, assignedTo: U.outsider })).rejects.toThrow(/belong/);
  });
  it('non-members cannot act on a workspace', async () => {
    await expect(action(U.outsider, 'updateConversation', { workspaceId: wid, conversationId: convOpen, priority: true })).rejects.toThrow(/denied/);
  });
  it('the workspace owner cannot be demoted and workspaces are capped per user', async () => {
    await expect(action(U.owner, 'manageMember', { workspaceId: wid, email: 'owner@example.test', role: 'agent' })).rejects.toThrow(/owner/);
    for (let i = 0; i < 4; i++) await action(U.otherOwner, 'createWorkspace', { name: 'Extra ' + i });
    await expect(action(U.otherOwner, 'createWorkspace', { name: 'One too many' })).rejects.toThrow(/limit/);
  });
  it('writes an audit row for each intentional action', async () => {
    const logs = (await asUser(U.owner, `select action from audit_logs where workspace_id='${wid}'`)).rows as any[];
    expect(logs.map((l) => l.action)).toContain('manageMember');
  });
});

describe('ingestion and idempotency', () => {
  it('a duplicate provider delivery changes nothing (unread, workflow fields preserved)', async () => {
    const before = (await db.query('select unread_count, priority, assigned_to from conversations where id=$1', [convAssigned])).rows[0] as any;
    const again = await ingest({ thread: 'psid-1', id: 'a1' });
    expect(again.changed).toBe(false);
    const after = (await db.query('select unread_count, priority, assigned_to from conversations where id=$1', [convAssigned])).rows[0] as any;
    expect(after).toEqual(before);
    expect(after.assigned_to).toBe(U.agent);
  });
  it('(account_id, external_message_id) is unique at the database level', async () => {
    await expect(db.query(
      `insert into messages(workspace_id, account_id, conversation_id, external_message_id, direction, sent_at) values($1,$2,$3,'a1','inbound',now())`,
      [wid, accA, convAssigned],
    )).rejects.toThrow(/messages_account_external_unique/);
  });
  it('the same external id on a different account is allowed', async () => {
    const r = await ingest({ workspace: widB, account: accB, thread: 'x', id: 'a1' });
    expect(r.changed).toBe(true);
  });
  it('new inbound increments unread once and creates one notification; replay does not', async () => {
    const first = await ingest({ thread: 'psid-9', id: 'n1', sentAt: '2026-11-28T11:00:00Z' });
    const second = await ingest({ thread: 'psid-9', id: 'n1', sentAt: '2026-11-28T11:00:00Z' });
    expect([first.changed, second.changed]).toEqual([true, false]);
    const c = (await db.query('select unread_count from conversations where id=$1', [first.conversation_id])).rows[0] as any;
    expect(c.unread_count).toBe(1);
    const n = await db.query('select * from notifications where conversation_id=$1', [first.conversation_id]);
    expect(n.rows).toHaveLength(1);
  });
  it('backfill imports history without unread counts or notifications', async () => {
    const r = await ingest({ thread: 'psid-hist', id: 'h1', backfill: true, sentAt: '2026-11-01T00:00:00Z' });
    const c = (await db.query('select unread_count from conversations where id=$1', [r.conversation_id])).rows[0] as any;
    expect(c.unread_count).toBe(0);
    expect((await db.query('select * from notifications where conversation_id=$1', [r.conversation_id])).rows).toHaveLength(0);
  });
  it('imported newer outbound replies mark answered, historical ones never hide new inbound', async () => {
    const thread = 'psid-order';
    const state = async () => (await db.query(`select answered, unread_count, last_activity_at from conversations where external_thread_id=$1 and account_id=$2`, [thread, accA])).rows[0] as any;
    await ingest({ thread, id: 'o1', sentAt: '2026-11-28T10:00:00Z' });
    await ingest({ thread, id: 'o2', direction: 'outbound', sentAt: '2026-11-28T10:05:00Z' });
    expect((await state()).answered).toBe(true);
    await ingest({ thread, id: 'o3', sentAt: '2026-11-28T10:10:00Z' });
    await ingest({ thread, id: 'o-old', direction: 'outbound', sentAt: '2026-11-28T10:01:00Z' });
    const s = await state();
    expect(s.answered).toBe(false);
    expect(s.unread_count).toBe(2);
  });
  it('a real edit to an existing message is applied once, then ignored', async () => {
    await ingest({ thread: 'psid-edit', id: 'e1', content: 'v1' });
    expect((await ingest({ thread: 'psid-edit', id: 'e1', content: 'v2' })).changed).toBe(true);
    expect((await ingest({ thread: 'psid-edit', id: 'e1', content: 'v2' })).changed).toBe(false);
  });
});

describe('webhook delivery dedupe and send locking', () => {
  it('webhook_events rejects a replay of the same delivery', async () => {
    await db.query(`insert into webhook_events(provider, event_key, payload) values('meta','abc','{}')`);
    await expect(db.query(`insert into webhook_events(provider, event_key, payload) values('meta','abc','{}')`)).rejects.toThrow();
  });
  it('allows only one unresolved send per conversation (sending or uncertain)', async () => {
    const insert = (id: string, status = 'sending') => db.query(
      `insert into send_operations(workspace_id, operation_id, conversation_id, user_id, status) values($1,$2,$3,$4,$5)`,
      [wid, id, convOpen, U.owner, status]);
    await insert('11111111-1111-1111-1111-111111111111');
    await expect(insert('22222222-2222-2222-2222-222222222222')).rejects.toThrow(/one_active_send/);
    await db.query(`update send_operations set status='uncertain' where operation_id='11111111-1111-1111-1111-111111111111'`);
    await expect(insert('22222222-2222-2222-2222-222222222222')).rejects.toThrow(/one_active_send/);
    // The same operation_id cannot be claimed twice (idempotency key).
    await expect(insert('11111111-1111-1111-1111-111111111111', 'failed')).rejects.toThrow(/send_operations_pkey/);
  });
  it('only an admin can release an uncertain send, and it is audited', async () => {
    const op = '11111111-1111-1111-1111-111111111111';
    await db.query(`update conversations set uncertain_reply=true where id=$1`, [convOpen]);
    await expect(action(U.marketing, 'releaseSendLock', { workspaceId: wid, conversationId: convOpen, resolution: 'not_delivered' })).rejects.toThrow(/Administrator/);
    await action(U.owner, 'releaseSendLock', { workspaceId: wid, conversationId: convOpen, resolution: 'not_delivered' });
    await expect(action(U.owner, 'releaseSendLock', { workspaceId: wid, conversationId: convOpen, resolution: 'not_delivered' })).rejects.toThrow(/No unresolved/);
    const row = (await db.query('select status from send_operations where operation_id=$1', [op])).rows[0] as any;
    expect(row.status).toBe('failed');
    expect(((await db.query('select uncertain_reply from conversations where id=$1', [convOpen])).rows[0] as any).uncertain_reply).toBe(false);
    const log = (await asUser(U.owner, `select action from audit_logs where action='releaseSendLock'`)).rows;
    expect(log).toHaveLength(1);
    // Lock is free again.
    await db.query(`insert into send_operations(workspace_id, operation_id, conversation_id, user_id) values($1,gen_random_uuid(),$2,$3)`, [wid, convOpen, U.owner]);
  });
});
