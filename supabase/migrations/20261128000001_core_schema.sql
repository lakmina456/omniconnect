-- OmniConnect core schema: multi-tenant social inbox.
--
-- Security model
--   * Every table has Row Level Security enabled.
--   * Browser sessions (role "authenticated") may only SELECT from the
--     tenant-scoped tables below, filtered by workspace membership and role.
--   * Browser sessions can never read channel_credentials, pending_connections,
--     oauth_states, send_operations, webhook_events or deletion_requests.
--   * All writes go through (a) the app_action() RPC, which validates the role,
--     or (b) Edge Functions running as service_role.
--   * Composite foreign keys (id, workspace_id) make it structurally impossible
--     for a row to reference an account/conversation that belongs to another
--     workspace.

-- ---------------------------------------------------------------- tenancy ---
create table public.workspaces (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(name) between 2 and 80),
  owner_id    uuid not null references auth.users(id),
  details     jsonb not null default '{}',
  created_at  timestamptz not null default now()
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  role         text not null check (role in ('admin', 'marketing', 'agent', 'analyst')),
  name         text not null,
  email        text not null,
  created_at   timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

-- ------------------------------------------------------- connected channels ---
create table public.connected_accounts (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces(id) on delete cascade,
  platform           text not null check (platform in ('facebook', 'instagram', 'whatsapp', 'youtube')),
  external_id        text not null,               -- Page id, IG business id, WhatsApp phone-number id, YouTube channel id
  parent_external_id text,                        -- Page id for Instagram, WABA id for WhatsApp
  name               text not null,
  status             text not null default 'connected' check (status in ('connected', 'disconnected', 'error')),
  is_sandbox         boolean not null default false,
  capabilities       jsonb not null default '{}',
  meta_user_id       text,                        -- app-scoped Meta user who authorised it (data-deletion callback)
  last_error         text,
  connected_by       uuid references auth.users(id) on delete set null,
  created_at         timestamptz not null default now(),
  unique (workspace_id, platform, external_id),
  unique (id, workspace_id)
);
create index connected_accounts_workspace on public.connected_accounts (workspace_id);
create index connected_accounts_lookup on public.connected_accounts (platform, external_id);
create index connected_accounts_meta_user on public.connected_accounts (meta_user_id) where meta_user_id is not null;

-- Provider tokens. The secret is AES-256-GCM ciphertext produced by the Edge
-- Function (key lives only in Edge Function secrets). No client role can read it.
create table public.channel_credentials (
  account_id        uuid primary key,
  workspace_id      uuid not null,
  secret_ciphertext text not null,
  key_version       smallint not null default 1,
  token_expires_at  timestamptz,
  updated_at        timestamptz not null default now(),
  foreign key (account_id, workspace_id) references public.connected_accounts (id, workspace_id) on delete cascade
);

-- Server-side OAuth state: random, single-use, short-lived. Only a hash of the
-- state is stored. nonce_hash binds the flow to the browser tab that started it.
create table public.oauth_states (
  state_hash    text primary key,
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  platform      text not null check (platform in ('facebook', 'instagram', 'whatsapp', 'youtube')),
  nonce_hash    text not null,
  code_verifier text,
  expires_at    timestamptz not null,
  created_at    timestamptz not null default now()
);
create index oauth_states_expiry on public.oauth_states (expires_at);

-- Candidates returned by /me/accounts that the admin has not yet confirmed.
-- "candidates" is display-only (names); tokens are encrypted in secret_ciphertext.
create table public.pending_connections (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces(id) on delete cascade,
  user_id           uuid not null references auth.users(id) on delete cascade,
  platform          text not null check (platform in ('facebook', 'instagram')),
  meta_user_id      text,
  candidates        jsonb not null,
  secret_ciphertext text not null,
  expires_at        timestamptz not null,
  created_at        timestamptz not null default now()
);

-- ------------------------------------------------------------ conversations ---
create table public.conversations (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null,
  account_id         uuid not null,
  platform           text not null check (platform in ('facebook', 'instagram', 'whatsapp', 'youtube')),
  kind               text not null check (kind in ('message', 'comment')),
  external_thread_id text not null,
  author_name        text not null default 'Customer',
  author_external_id text,
  recipient_id       text,
  preview            text not null default '',
  status             text not null default 'open' check (status in ('open', 'pending', 'resolved', 'archived')),
  priority           boolean not null default false,
  assigned_to        uuid references auth.users(id) on delete set null,
  unread_count       integer not null default 0 check (unread_count >= 0),
  answered           boolean not null default false,
  uncertain_reply    boolean not null default false,
  audience_count     bigint,
  audience_source    text,
  original_url       text,
  context            jsonb not null default '{}',
  first_response_at  timestamptz,
  resolved_at        timestamptz,
  created_at         timestamptz not null default now(),
  last_activity_at   timestamptz not null default now(),
  last_inbound_at    timestamptz,
  unique (account_id, kind, external_thread_id),
  unique (id, workspace_id),
  foreign key (account_id, workspace_id) references public.connected_accounts (id, workspace_id) on delete cascade
);
create index conversations_inbox on public.conversations (workspace_id, last_activity_at desc);
create index conversations_assignee on public.conversations (workspace_id, assigned_to);

create table public.messages (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null,
  account_id          uuid not null,
  conversation_id     uuid not null,
  external_message_id text not null,
  direction           text not null check (direction in ('inbound', 'outbound')),
  author_name         text not null default '',
  content             text not null default '',
  attachments         jsonb not null default '[]',
  delivery_status     text,
  sent_at             timestamptz not null,
  edited_at           timestamptz,
  created_at          timestamptz not null default now(),
  -- A provider retry can never create a second copy of a message.
  constraint messages_account_external_unique unique (account_id, external_message_id),
  foreign key (conversation_id, workspace_id) references public.conversations (id, workspace_id) on delete cascade,
  foreign key (account_id, workspace_id) references public.connected_accounts (id, workspace_id) on delete cascade
);
create index messages_thread on public.messages (conversation_id, sent_at);

create table public.conversation_notes (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null,
  conversation_id uuid not null,
  author_id       uuid references auth.users(id) on delete set null,
  author_name     text not null,
  content         text not null check (length(content) between 1 and 4000),
  created_at      timestamptz not null default now(),
  foreign key (conversation_id, workspace_id) references public.conversations (id, workspace_id) on delete cascade
);
create index conversation_notes_thread on public.conversation_notes (conversation_id, created_at);

create table public.saved_replies (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title        text not null check (length(title) between 1 and 100),
  content      text not null check (length(content) between 1 and 4000),
  category     text,
  created_at   timestamptz not null default now()
);

create table public.notifications (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete cascade,
  platform        text,
  title           text not null,
  read            boolean not null default false,
  created_at      timestamptz not null default now()
);
create index notifications_workspace on public.notifications (workspace_id, created_at desc);

create table public.audit_logs (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_id     uuid references auth.users(id) on delete set null,
  action       text not null,
  target       text,
  detail       jsonb not null default '{}',
  created_at   timestamptz not null default now()
);
create index audit_logs_workspace on public.audit_logs (workspace_id, created_at desc);

-- ------------------------------------------------- webhooks and send safety ---
-- Every signature-verified webhook delivery is recorded once. event_key is the
-- SHA-256 of the raw body, so a Meta retry of the same delivery is a no-op.
create table public.webhook_events (
  id           uuid primary key default gen_random_uuid(),
  provider     text not null,
  event_key    text not null,
  payload      jsonb not null,
  status       text not null default 'received' check (status in ('received', 'processed', 'failed')),
  attempts     integer not null default 1,
  error        text,
  received_at  timestamptz not null default now(),
  processed_at timestamptz,
  unique (provider, event_key)
);

-- One row per outbound send attempt. operation_id is the client-generated
-- idempotency key. The partial unique index is the server-side lock: only one
-- 'sending' or 'uncertain' operation may exist per conversation.
create table public.send_operations (
  workspace_id    uuid not null,
  operation_id    uuid not null,
  conversation_id uuid not null,
  user_id         uuid not null,
  status          text not null default 'sending' check (status in ('sending', 'sent', 'failed', 'uncertain')),
  result          jsonb,
  error           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (workspace_id, operation_id),
  foreign key (conversation_id, workspace_id) references public.conversations (id, workspace_id) on delete cascade
);
create unique index one_active_send on public.send_operations (conversation_id) where status in ('sending', 'uncertain');

-- Meta data-deletion requests (service role only).
create table public.deletion_requests (
  confirmation_code text primary key,
  meta_user_id      text not null,
  status            text not null default 'pending' check (status in ('pending', 'completed')),
  created_at        timestamptz not null default now(),
  completed_at      timestamptz
);

-- ------------------------------------------------------------------- RLS ---
alter table public.workspaces            enable row level security;
alter table public.workspace_members     enable row level security;
alter table public.connected_accounts    enable row level security;
alter table public.channel_credentials   enable row level security;
alter table public.oauth_states          enable row level security;
alter table public.pending_connections   enable row level security;
alter table public.conversations         enable row level security;
alter table public.messages              enable row level security;
alter table public.conversation_notes    enable row level security;
alter table public.saved_replies         enable row level security;
alter table public.notifications         enable row level security;
alter table public.audit_logs            enable row level security;
alter table public.webhook_events        enable row level security;
alter table public.send_operations       enable row level security;
alter table public.deletion_requests     enable row level security;

-- Supabase grants table privileges to anon/authenticated by default; remove
-- everything first, then grant back only what the browser legitimately needs.
revoke all on all tables in schema public from anon, authenticated;
grant select on
  public.workspaces, public.workspace_members, public.connected_accounts,
  public.conversations, public.messages, public.conversation_notes,
  public.saved_replies, public.notifications, public.audit_logs
to authenticated;
grant all on all tables in schema public to service_role;

-- Role helper. SECURITY DEFINER so policies can ask "what is my role?" without
-- needing SELECT on workspace_members itself.
create function public.member_role(wid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select role from public.workspace_members where workspace_id = wid and user_id = auth.uid()
$$;

create policy workspaces_read on public.workspaces for select to authenticated
  using (public.member_role(id) is not null);

create policy members_read on public.workspace_members for select to authenticated
  using (public.member_role(workspace_id) is not null);

create policy accounts_read on public.connected_accounts for select to authenticated
  using (public.member_role(workspace_id) is not null);

-- Admin / Marketing / Analyst see the whole inbox. Support agents only see
-- conversations assigned to them.
create policy conversations_read on public.conversations for select to authenticated
  using (
    public.member_role(workspace_id) in ('admin', 'marketing', 'analyst')
    or (public.member_role(workspace_id) = 'agent' and assigned_to = auth.uid())
  );

-- Messages and notes inherit conversation visibility: the sub-select is itself
-- filtered by conversations_read.
create policy messages_read on public.messages for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = messages.conversation_id));

create policy notes_read on public.conversation_notes for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = conversation_notes.conversation_id));

create policy saved_replies_read on public.saved_replies for select to authenticated
  using (public.member_role(workspace_id) is not null);

create policy notifications_read on public.notifications for select to authenticated
  using (public.member_role(workspace_id) in ('admin', 'marketing', 'analyst'));

create policy audit_logs_read on public.audit_logs for select to authenticated
  using (public.member_role(workspace_id) = 'admin');

-- channel_credentials, oauth_states, pending_connections, webhook_events,
-- send_operations and deletion_requests deliberately have NO policies and no
-- grants: only service_role (which bypasses RLS) can touch them.

-- --------------------------------------------------------- audited actions ---
-- Every browser-initiated mutation goes through here. The function validates the
-- caller's role, validates input, writes the change and records an audit row.
create function public.app_action(action text, payload jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid     uuid := auth.uid();
  wid     uuid;
  r       text;
  cid     uuid;
  target  uuid;
  op      public.send_operations;
  detail  jsonb := '{}';
begin
  if uid is null then raise exception 'Sign in first'; end if;

  if action = 'createWorkspace' then
    if coalesce(length(trim(payload->>'name')), 0) not between 2 and 80 then
      raise exception 'Workspace name must be 2-80 characters';
    end if;
    -- Abuse guard: a user may own at most 5 workspaces.
    if (select count(*) from public.workspaces where owner_id = uid) >= 5 then
      raise exception 'Workspace limit reached';
    end if;
    insert into public.workspaces (name, owner_id) values (trim(payload->>'name'), uid) returning id into wid;
    insert into public.workspace_members (workspace_id, user_id, role, name, email)
      select wid, uid, 'admin',
             coalesce(raw_user_meta_data->>'full_name', raw_user_meta_data->>'name', email, 'Owner'),
             coalesce(email, '')
      from auth.users where id = uid;
    insert into public.audit_logs (workspace_id, actor_id, action, target) values (wid, uid, action, wid::text);
    return jsonb_build_object('id', wid);
  end if;

  wid := (payload->>'workspaceId')::uuid;
  r := public.member_role(wid);
  if r is null then raise exception 'Workspace access denied'; end if;

  if action = 'updateWorkspace' then
    if r <> 'admin' then raise exception 'Administrator access required'; end if;
    if coalesce(length(trim(payload->>'name')), 0) not between 2 and 80
       or length(coalesce(payload->>'description', '')) > 1000 then
      raise exception 'Invalid company details';
    end if;
    update public.workspaces
       set name = trim(payload->>'name'),
           details = jsonb_build_object('supportEmail', payload->>'supportEmail',
                                        'website', payload->>'website',
                                        'description', payload->>'description')
     where id = wid;

  elsif action = 'manageMember' then
    if r <> 'admin' then raise exception 'Administrator access required'; end if;
    select id into target from auth.users where lower(email) = lower(payload->>'email');
    if target is null then raise exception 'Ask this person to register first'; end if;
    if target = (select owner_id from public.workspaces where id = wid) then
      raise exception 'The workspace owner cannot be removed or demoted';
    end if;
    if coalesce((payload->>'remove')::boolean, false) then
      delete from public.workspace_members where workspace_id = wid and user_id = target;
      update public.conversations set assigned_to = null where workspace_id = wid and assigned_to = target;
    else
      insert into public.workspace_members (workspace_id, user_id, role, name, email)
        select wid, id, payload->>'role', coalesce(raw_user_meta_data->>'full_name', email), email
        from auth.users where id = target
      on conflict (workspace_id, user_id) do update set role = excluded.role;
    end if;
    detail := jsonb_build_object('role', payload->>'role');

  elsif action = 'saveTemplate' then
    if r not in ('admin', 'marketing') then raise exception 'Manager access required'; end if;
    cid := nullif(payload->>'templateId', '')::uuid;
    if coalesce((payload->>'remove')::boolean, false) then
      delete from public.saved_replies where workspace_id = wid and id = cid;
    else
      if coalesce(length(trim(payload->>'title')), 0) not between 1 and 100
         or coalesce(length(trim(payload->>'content')), 0) not between 1 and 4000 then
        raise exception 'Invalid reply template';
      end if;
      if cid is null then
        insert into public.saved_replies (workspace_id, title, content, category)
          values (wid, payload->>'title', payload->>'content', payload->>'category') returning id into cid;
      else
        update public.saved_replies set title = payload->>'title', content = payload->>'content', category = payload->>'category'
         where workspace_id = wid and id = cid;
      end if;
    end if;

  elsif action = 'markNotification' then
    if r = 'agent' then raise exception 'Access denied'; end if;
    update public.notifications set read = true
     where workspace_id = wid and id = (payload->>'notificationId')::uuid and not read;

  elsif action in ('updateConversation', 'addNote') then
    cid := (payload->>'conversationId')::uuid;
    if r = 'analyst' then raise exception 'Analysts have read-only access'; end if;
    -- Agents may only touch conversations assigned to them.
    if not exists (
      select 1 from public.conversations
       where id = cid and workspace_id = wid
         and (r in ('admin', 'marketing') or assigned_to = uid)
    ) then
      raise exception 'Conversation access denied';
    end if;

    if action = 'addNote' then
      if coalesce(length(trim(payload->>'text')), 0) not between 1 and 4000 then
        raise exception 'Note must be 1-4000 characters';
      end if;
      insert into public.conversation_notes (workspace_id, conversation_id, author_id, author_name, content)
        values (wid, cid, uid, (select name from public.workspace_members where workspace_id = wid and user_id = uid), payload->>'text');
    else
      if payload ? 'status' then
        if payload->>'status' not in ('open', 'pending', 'resolved', 'archived') then raise exception 'Invalid status'; end if;
        update public.conversations
           set status = payload->>'status',
               resolved_at = case when payload->>'status' = 'resolved' then now() else null end
         where id = cid;
      end if;
      if payload ? 'priority' then
        update public.conversations set priority = (payload->>'priority')::boolean where id = cid;
      end if;
      if payload ? 'unreadCount' then
        if (payload->>'unreadCount')::int <> 0 then raise exception 'Only marking read is allowed'; end if;
        update public.conversations set unread_count = 0 where id = cid;
      end if;
      if payload ? 'assignedTo' then
        if r not in ('admin', 'marketing') then raise exception 'Manager access required'; end if;
        target := nullif(payload->>'assignedTo', '')::uuid;
        if target is not null and not exists (
          select 1 from public.workspace_members where workspace_id = wid and user_id = target
        ) then
          raise exception 'Assignee must belong to this workspace';
        end if;
        update public.conversations set assigned_to = target where id = cid;
      end if;
    end if;

  elsif action = 'releaseSendLock' then
    -- Admin reconciliation after an 'uncertain' send. The admin states what they
    -- observed on the source platform; nothing is ever resent automatically.
    if r <> 'admin' then raise exception 'Administrator access required'; end if;
    if payload->>'resolution' not in ('delivered', 'not_delivered') then raise exception 'Invalid resolution'; end if;
    select * into op from public.send_operations
     where workspace_id = wid and conversation_id = (payload->>'conversationId')::uuid and status in ('uncertain', 'sending')
     for update;
    if not found then raise exception 'No unresolved send found'; end if;
    update public.send_operations
       set status = case when payload->>'resolution' = 'delivered' then 'sent' else 'failed' end,
           updated_at = now()
     where workspace_id = wid and operation_id = op.operation_id;
    update public.conversations set uncertain_reply = false where id = op.conversation_id;
    cid := op.conversation_id;
    detail := jsonb_build_object('resolution', payload->>'resolution', 'operationId', op.operation_id);

  else
    raise exception 'Unknown action';
  end if;

  insert into public.audit_logs (workspace_id, actor_id, action, target, detail)
    values (wid, uid, action, coalesce(cid::text, target::text, wid::text), detail);
  return '{"ok":true}';
end $$;
revoke all on function public.app_action(text, jsonb) from public, anon;
grant execute on function public.app_action(text, jsonb) to authenticated;

-- ---------------------------------------------------------------- ingestion ---
-- Atomic, duplicate-safe ingestion used by the webhook and by backfill sync.
-- A provider retry hits the unique (account_id, external_message_id) constraint
-- and returns changed = false without touching counters or workflow state.
create function public.ingest_message(
  p_workspace   uuid,
  p_account     uuid,
  p_platform    text,
  p_kind        text,
  p_thread      text,
  p_message_id  text,
  p_direction   text,
  p_author      text,
  p_content     text,
  p_attachments jsonb,
  p_sent_at     timestamptz,
  p_edited_at   timestamptz default null,
  p_conversation jsonb default '{}',
  p_backfill    boolean default false
) returns table (changed boolean, conversation_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  cid      uuid;
  mid      uuid;
  inbound  boolean := p_direction = 'inbound';
  prior    timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_account::text || ':' || p_kind || ':' || p_thread, 0));

  select c.id into cid from public.conversations c
   where c.account_id = p_account and c.kind = p_kind and c.external_thread_id = p_thread;

  if cid is null then
    insert into public.conversations (
      workspace_id, account_id, platform, kind, external_thread_id, author_name, author_external_id,
      recipient_id, preview, created_at, last_activity_at, last_inbound_at,
      audience_count, audience_source, original_url, context, answered
    ) values (
      p_workspace, p_account, p_platform, p_kind, p_thread,
      coalesce(nullif(p_conversation->>'author', ''), 'Customer'),
      p_conversation->>'authorExternalId', p_conversation->>'recipientId',
      '', p_sent_at, p_sent_at, null,
      nullif(p_conversation->>'audienceCount', '')::bigint, p_conversation->>'audienceSource',
      p_conversation->>'originalUrl', coalesce(p_conversation->'context', '{}'), false
    ) returning id into cid;
  end if;

  insert into public.messages (
    workspace_id, account_id, conversation_id, external_message_id, direction,
    author_name, content, attachments, sent_at, edited_at
  ) values (
    p_workspace, p_account, cid, p_message_id, p_direction,
    coalesce(p_author, ''), coalesce(p_content, ''), coalesce(p_attachments, '[]'), p_sent_at, p_edited_at
  )
  on conflict on constraint messages_account_external_unique do nothing
  returning id into mid;

  if mid is null then
    -- Duplicate delivery. Only a real edit / completed media changes anything.
    update public.messages m
       set content = coalesce(p_content, ''), attachments = coalesce(p_attachments, '[]'), edited_at = p_edited_at
     where m.account_id = p_account and m.external_message_id = p_message_id
       and (m.content is distinct from coalesce(p_content, '') or m.attachments is distinct from coalesce(p_attachments, '[]'))
    returning m.id into mid;
    return query select mid is not null, cid;
    return;
  end if;

  select last_activity_at into prior from public.conversations where id = cid;

  update public.conversations c set
    author_name      = case when inbound and coalesce(p_author, '') <> '' then p_author else c.author_name end,
    audience_count   = coalesce(nullif(p_conversation->>'audienceCount', '')::bigint, c.audience_count),
    audience_source  = coalesce(p_conversation->>'audienceSource', c.audience_source),
    original_url     = coalesce(p_conversation->>'originalUrl', c.original_url),
    context          = case when p_conversation ? 'context' then p_conversation->'context' else c.context end,
    preview          = case when p_sent_at >= prior or c.preview = '' then left(coalesce(nullif(p_content, ''), 'Media attachment'), 500) else c.preview end,
    last_activity_at = greatest(c.last_activity_at, p_sent_at),
    created_at       = least(c.created_at, p_sent_at),
    last_inbound_at  = case when inbound then greatest(coalesce(c.last_inbound_at, p_sent_at), p_sent_at) else c.last_inbound_at end,
    unread_count     = case when inbound and not p_backfill then c.unread_count + 1 else c.unread_count end,
    answered         = case
                         when inbound and p_sent_at >= prior then false
                         when not inbound and p_sent_at >= prior then true
                         else c.answered end,
    first_response_at = case when not inbound and c.first_response_at is null then p_sent_at else c.first_response_at end
  where c.id = cid;

  if inbound and not p_backfill then
    insert into public.notifications (workspace_id, conversation_id, platform, title)
      values (p_workspace, cid, p_platform, 'New ' || p_kind || ' from ' || coalesce(nullif(p_author, ''), 'a customer'));
  end if;

  return query select true, cid;
end $$;
revoke all on function public.ingest_message(uuid, uuid, text, text, text, text, text, text, text, jsonb, timestamptz, timestamptz, jsonb, boolean)
  from public, anon, authenticated;
grant execute on function public.ingest_message(uuid, uuid, text, text, text, text, text, text, text, jsonb, timestamptz, timestamptz, jsonb, boolean)
  to service_role;

-- ------------------------------------------------------------------ media ---
-- Private bucket. Objects live at <workspace_id>/<conversation_id>/<file>.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('message-media', 'message-media', false, 31457280,
        array['image/jpeg', 'image/png', 'video/mp4', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/aac', 'audio/webm'])
on conflict (id) do update
  set public = false, file_size_limit = 31457280, allowed_mime_types = excluded.allowed_mime_types;

create policy media_read on storage.objects for select to authenticated
  using (
    bucket_id = 'message-media'
    and exists (
      select 1 from public.conversations c
       where c.workspace_id = ((storage.foldername(name))[1])::uuid
         and c.id = ((storage.foldername(name))[2])::uuid
    )
  );

-- ----------------------------------------------------------------- realtime ---
-- Browser subscriptions are filtered by the same RLS policies as SELECT.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.conversations, public.messages, public.connected_accounts;
  end if;
end $$;
