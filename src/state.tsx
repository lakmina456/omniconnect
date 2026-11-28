import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { appUser, clearWorkspaceStorage, type User } from './auth';
import { supabase, call } from './supabase';
import { demoConversations, demoAccounts, demoTemplates, demoMembers, demoNotices, demoMessages } from './demo';
import type { Conversation, Account, Template, Member, Notice, Message, Role } from './types';

/* -------------------------------------------------------------------------- *
 * Data access. Every read goes straight to PostgREST and is filtered by Row   *
 * Level Security in the database: the browser can only ever receive rows its  *
 * workspace role is allowed to see. Paths look like                           *
 *   users/<uid>/workspaces | workspaces/<wid>/<collection>                    *
 *   workspaces/<wid>/conversations/<cid>/<messages|notes>                     *
 * -------------------------------------------------------------------------- */

const ms = (value: string | null | undefined): number => (value ? Date.parse(value) : 0);

const SORT_COLUMNS: Record<string, string> = { lastActivityAt: 'last_activity_at', createdAt: 'created_at', sentAt: 'sent_at' };

const TABLES: Record<string, string> = {
  conversations: 'conversations', accounts: 'connected_accounts', savedReplies: 'saved_replies', notifications: 'notifications',
  auditLogs: 'audit_logs', messages: 'messages', notes: 'conversation_notes',
};

export function collectionQuery(path: string, sort?: string, pageSize = 100, assigned?: string) {
  if (!supabase) throw new Error('Supabase is not configured.');
  const p = path.split('/');
  if (p[0] === 'users') return supabase.from('workspace_members').select('workspace_id,role,workspaces(name)').eq('user_id', p[1]);
  if (p[2] === 'members') return supabase.from('workspace_members').select('user_id,role,name,email').eq('workspace_id', p[1]);

  const nested = p.length > 4; // messages / notes belong to one conversation
  const collection = nested ? p[4] : p[2];
  let query = supabase.from(TABLES[collection]).select('*').eq('workspace_id', p[1]);
  if (nested) query = query.eq('conversation_id', p[3]);
  if (assigned) query = query.eq('assigned_to', assigned);
  if (sort) query = query.order(SORT_COLUMNS[sort] ?? sort, { ascending: false });
  return query.limit(pageSize);
}

/** snake_case database rows -> the camelCase shapes the UI components use. */
export function mapRow(path: string, r: any): any {
  const p = path.split('/');
  if (p[0] === 'users') return { id: r.workspace_id, name: r.workspaces?.name, role: r.role };
  if (p[2] === 'members') return { id: r.user_id, name: r.name, email: r.email, role: r.role };
  const collection = p.length > 4 ? p[4] : p[2];
  switch (collection) {
    case 'conversations':
      return {
        id: r.id, accountId: r.account_id, accountName: '', platform: r.platform, kind: r.kind, author: r.author_name, preview: r.preview,
        status: r.status, assignedTo: r.assigned_to, priority: r.priority, unreadCount: r.unread_count, answered: r.answered,
        createdAt: ms(r.created_at), lastActivityAt: ms(r.last_activity_at), lastInboundAt: ms(r.last_inbound_at), originalUrl: r.original_url,
        context: r.context, audienceCount: r.audience_count === null ? null : Number(r.audience_count), audienceSource: r.audience_source,
        firstResponseAt: r.first_response_at ? ms(r.first_response_at) : undefined, resolvedAt: r.resolved_at ? ms(r.resolved_at) : undefined,
        uncertainReply: r.uncertain_reply, repliesComplete: r.context?.repliesComplete,
      };
    case 'accounts':
      return { id: r.id, platform: r.platform, name: r.name, externalId: r.external_id, status: r.status, capabilities: r.capabilities, error: r.last_error ?? undefined, isSandbox: r.is_sandbox };
    case 'savedReplies':
      return { id: r.id, title: r.title, content: r.content, category: r.category ?? '' };
    case 'notifications':
      return { id: r.id, title: r.title, platform: r.platform, conversationId: r.conversation_id, read: r.read, createdAt: ms(r.created_at) };
    case 'auditLogs':
      return { id: r.id, action: r.action, target: r.target, uid: r.actor_id, createdAt: ms(r.created_at) };
    case 'messages':
      return { id: r.id, content: r.content, author: r.author_name, direction: r.direction, sentAt: ms(r.sent_at), deliveryStatus: r.delivery_status ?? undefined, attachments: r.attachments?.length ? r.attachments : undefined };
    case 'notes':
      return { id: r.id, content: r.content, author: r.author_name, createdAt: ms(r.created_at) };
  }
  return r;
}

function useCollection<T>(path: string | null, demoData: T[], demo: boolean, sort?: string, pageSize = 100, assigned?: string) {
  const [items, setItems] = useState<T[]>(demo ? demoData : []);
  const [error, setError] = useState('');
  // `loading` is true from the moment a live fetch is initiated until its
  // first refresh resolves (success or error). Demo mode and null paths stay
  // false so the auth gate doesn't hang.
  const [loading, setLoading] = useState<boolean>(!demo && !!path);
  // Keep loading in sync when `path` / `demo` flip during render so the auth
  // gate never paints `user + !loading + []` for a frame before the effect runs
  // (that flash used to push people into CreateWorkspace).
  const [fetchKey, setFetchKey] = useState(() => `${demo}:${path ?? ''}`);
  const nextFetchKey = `${demo}:${path ?? ''}`;
  if (nextFetchKey !== fetchKey) {
    setFetchKey(nextFetchKey);
    setError('');
    setItems(demo ? demoData : []);
    setLoading(!demo && !!path);
  }
  // Exposed `refetch` lets a UI retry button re-trigger the manual refresh
  // without having to recreate the effect. The ref is reassigned inside the
  // effect so it always calls into the current closure.
  const refetchRef = useRef<() => void>(() => {});

  useEffect(() => {
    setError('');
    if (demo) {
      setItems(demoData);
      setLoading(false);
      refetchRef.current = () => {};
      return;
    }
    setItems([]);
    if (!supabase || !path) {
      setLoading(false);
      refetchRef.current = () => {};
      return;
    }
    setLoading(true);
    let active = true;
    let busy = false;
    const refresh = async () => {
      if (document.hidden || busy) return;
      busy = true;
      try {
        const { data, error } = await collectionQuery(path, sort, pageSize, assigned);
        if (!active) return;
        if (error) throw error;
        setError('');
        setItems((data || []).map((row: any) => mapRow(path, row)) as T[]);
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : String((e as any).message || e));
      } finally {
        busy = false;
        if (active) setLoading(false);
      }
    };
    refetchRef.current = () => { void refresh(); };
    void refresh();
    // Realtime pushes trigger an immediate refresh; the slower timer is only a safety net.
    const timer = setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('smm-refresh', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('smm-refresh', refresh);
    };
  }, [path, demo, sort, pageSize, assigned]);

  return { items, setItems, error, loading, refetch: () => refetchRef.current() };
}

const Context = createContext<any>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [demo, setDemo] = useState(() => sessionStorage.getItem('omni-demo') === 'true');
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(!!supabase);
  const [workspaceId, setWorkspaceId] = useState(() => localStorage.getItem('smm-workspace') || '');
  const [pageSize, setPageSize] = useState(50);
  const [toast, setToast] = useState('');
  const [syncError, setSyncError] = useState('');
  // Flipped true when Supabase emits PASSWORD_RECOVERY (the user clicked a
  // reset link). Main.tsx / AuthScreens.tsx renders the update-password form
  // while this is true even though a session also exists.
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  const clearPasswordRecovery = () => setPasswordRecovery(false);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setUser(data.session ? appUser(data.session.user) : null);
      setAuthLoading(false);
    }).catch(() => {
      // Never hang the gate: on failure assume no session and let the UI show
      // the sign-in screen (the user can retry from there).
      if (active) {
        setUser(null);
        setAuthLoading(false);
      }
    });
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        // Don't clobber the user or authLoading on recovery: Supabase still
        // emits a session with this event so updateUser() is callable.
        setPasswordRecovery(true);
        if (session) setUser(appUser(session.user));
        setAuthLoading(false);
        return;
      }
      setUser(session ? appUser(session.user) : null);
      setAuthLoading(false);
      if (event === 'SIGNED_OUT' || !session) {
        setPasswordRecovery(false);
        // Drop persisted workspace so the next account never inherits it.
        clearWorkspaceStorage();
        setWorkspaceId('');
      }
    });
    return () => { active = false; data.subscription.unsubscribe(); };
  }, []);

  const memberships = useCollection<{ id: string; name: string; role: Role }>(user ? `users/${user.uid}/workspaces` : null, [], false);
  useEffect(() => {
    // Only auto-pick a workspace after the first memberships fetch resolves —
    // otherwise an initial empty list would flip workspaceId to '' every mount.
    if (demo || memberships.loading) return;
    if (memberships.items.length && !memberships.items.some((w) => w.id === workspaceId)) {
      setWorkspaceId(memberships.items[0].id);
    }
  }, [memberships.items, memberships.loading, workspaceId, demo]);

  const role: Role = demo ? 'admin' : memberships.items.find((w) => w.id === workspaceId)?.role || 'analyst';
  const base = demo ? null : user && workspaceId ? `workspaces/${workspaceId}` : null;

  const rawConversations = useCollection<Conversation>(base && base + '/conversations', demoConversations, demo, 'lastActivityAt', pageSize, role === 'agent' ? user?.uid : undefined);
  const accounts = useCollection<Account>(base && base + '/accounts', demoAccounts, demo);
  const templates = useCollection<Template>(base && base + '/savedReplies', demoTemplates, demo);
  const members = useCollection<Member>(base && base + '/members', demoMembers, demo);
  const notices = useCollection<Notice>(base && role !== 'agent' ? base + '/notifications' : null, demoNotices, demo, 'createdAt');
  const [localMessages, setLocalMessages] = useState(demoMessages);

  // The conversation row stores the account id; resolve its display name from the loaded accounts.
  const conversations = useMemo(
    () => demo ? rawConversations.items : rawConversations.items.map((c) => ({ ...c, accountName: accounts.items.find((a) => a.id === c.accountId)?.name ?? '' })),
    [rawConversations.items, accounts.items, demo],
  );

  useEffect(() => { localStorage.setItem('smm-workspace', workspaceId); }, [workspaceId]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 6000); return () => clearTimeout(t); }, [toast]);

  // Supabase Realtime: pushes row changes (already filtered by RLS) so the inbox updates instantly.
  // Depend on `user?.uid` rather than the user object: the object identity
  // changes on every onAuthStateChange re-fire, which would otherwise rebuild
  // the channel subscription unnecessarily.
  useEffect(() => {
    if (demo || !supabase || !workspaceId || !user) return;
    const refresh = () => window.dispatchEvent(new Event('smm-refresh'));
    const channel = supabase.channel('workspace-' + workspaceId);
    for (const table of ['conversations', 'messages', 'connected_accounts']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: `workspace_id=eq.${workspaceId}` }, refresh);
    }
    channel.subscribe();
    return () => { void supabase!.removeChannel(channel); };
  }, [demo, workspaceId, user?.uid]);

  async function action(name: string, data: Record<string, unknown>) {
    try {
      return await call(name, { workspaceId, ...data });
    } catch (e) {
      setToast(e instanceof Error ? e.message : 'Action failed.');
      throw e;
    }
  }

  // YouTube has no webhooks, so a manager's open tab polls it once a minute (quota-friendly).
  // Facebook / Instagram / WhatsApp events arrive through signed webhooks instead.
  const accountsRef = useRef(accounts.items);
  useEffect(() => { accountsRef.current = accounts.items; }, [accounts.items]);
  const syncingRef = useRef(false);
  useEffect(() => {
    if (demo || !user || !workspaceId || !['admin', 'marketing'].includes(role)) return;
    const poll = async () => {
      if (syncingRef.current || document.hidden) return;
      const youtube = accountsRef.current.filter((x) => x.status === 'connected' && x.platform === 'youtube');
      if (!youtube.length) return;
      syncingRef.current = true;
      let failure = '';
      try {
        for (const acc of youtube) {
          try { await call('syncAccount', { workspaceId, accountId: acc.id }); } catch (e) { failure = e instanceof Error ? e.message : 'Channel sync failed'; }
        }
        setSyncError(failure);
      } finally { syncingRef.current = false; }
    };
    const first = setTimeout(poll, 3000);
    const timer = setInterval(poll, 60 * 1000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [demo, user?.uid, workspaceId, role]);

  function enterDemo(value: boolean) { sessionStorage.setItem('omni-demo', String(value)); setDemo(value); }
  async function updateConversation(id: string, patch: Partial<Conversation>) {
    if (demo) rawConversations.setItems((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    else await action('updateConversation', { conversationId: id, ...patch });
  }

  return (
    <Context.Provider value={{
      demo, enterDemo, user, authLoading, workspaceId, setWorkspaceId, memberships: memberships.items, role, base,
      conversations, accounts: accounts.items, templates: templates.items, setTemplates: templates.setItems, members: members.items,
      notices: notices.items, setNotices: notices.setItems, localMessages, setLocalMessages, updateConversation, action, toast, setToast, pageSize, setPageSize,
      error: [rawConversations.error, accounts.error, memberships.error, syncError].filter(Boolean).join('; '),
      // --- Auth / memberships extensions used by AuthScreens and the gate. ---
      membershipsLoading: memberships.loading,
      membershipsError: memberships.error,
      refetchMemberships: memberships.refetch,
      retryMemberships: memberships.refetch,
      passwordRecovery,
      clearPasswordRecovery,
      setPasswordRecovery,
    }}>
      {children}
    </Context.Provider>
  );
}

export function useApp() {
  return useContext(Context) as {
    demo: boolean; enterDemo: (v: boolean) => void; user: User | null; authLoading: boolean; workspaceId: string; setWorkspaceId: (s: string) => void;
    memberships: { id: string; name: string; role: Role }[]; role: Role; base: string | null; conversations: Conversation[]; accounts: Account[];
    templates: Template[]; setTemplates: React.Dispatch<React.SetStateAction<Template[]>>; members: Member[]; notices: Notice[];
    setNotices: React.Dispatch<React.SetStateAction<Notice[]>>; localMessages: Record<string, Message[]>;
    setLocalMessages: React.Dispatch<React.SetStateAction<Record<string, Message[]>>>; updateConversation: (id: string, p: Partial<Conversation>) => Promise<void>;
    action: (name: string, data: Record<string, unknown>) => Promise<any>; toast: string; setToast: (s: string) => void; pageSize: number;
    setPageSize: React.Dispatch<React.SetStateAction<number>>; error: string;
    // Auth hardening: gate on membershipsLoading before empty→CreateWorkspace;
    // membershipsError + retryMemberships for a dedicated retry UI.
    membershipsLoading: boolean;
    membershipsError: string;
    refetchMemberships: () => void;
    retryMemberships: () => void;
    passwordRecovery: boolean;
    clearPasswordRecovery: () => void;
    setPasswordRecovery: (v: boolean) => void;
  };
}
export { useCollection };
