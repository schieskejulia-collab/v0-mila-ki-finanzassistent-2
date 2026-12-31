import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js'

let nextWatcher = 0

// The desktop and mobile bells can both be mounted, even when CSS hides one.
// Supabase reuses channels with the same topic; adding another callback after
// subscribe() throws. Every effect must own its channel, including remounts.
export function watchUnreadNotifications(
  client: Pick<SupabaseClient, 'from' | 'channel' | 'removeChannel'>,
  onUnread: (count: number) => void,
): () => void {
  let active = true
  let channel: RealtimeChannel | undefined
  let fallback: ReturnType<typeof setInterval> | undefined
  let inFlight = false
  let dirty = false

  async function refresh() {
    if (!active) return
    if (inFlight) { dirty = true; return }
    inFlight = true
    try {
      const { count, error } = await client
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .is('read_at', null)
      if (active && !error && !dirty) onUnread(count ?? 0)
    } catch {
      // A temporary notification failure must not take down the workspace.
    } finally {
      inFlight = false
      // Coalesce overlapping events, then fetch the latest count once more.
      if (dirty && active) { dirty = false; void refresh() }
    }
  }

  function stopFallback() {
    if (fallback !== undefined) clearInterval(fallback)
    fallback = undefined
  }

  function startFallback() {
    if (!active || fallback !== undefined) return
    fallback = setInterval(() => void refresh(), 60_000)
  }

  void refresh()
  try {
    const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${++nextWatcher}`
    channel = client.channel(`mila-notification-bell-${id}`)
    channel
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notifications' }, () => void refresh())
      .subscribe((status) => {
        if (!active) return
        if (status === 'SUBSCRIBED') {
          // Reconcile initial failures and changes during subscription setup.
          void refresh()
          stopFallback()
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          startFallback()
        }
      })
  } catch {
    // Degrade to an occasional count refresh if Realtime cannot be initialized.
    startFallback()
  }

  return () => {
    active = false
    dirty = false
    stopFallback()
    if (channel) {
      try {
        void client.removeChannel(channel).catch(() => {})
      } catch {
        // Never allow cleanup errors to break a route transition.
      }
    }
  }
}
