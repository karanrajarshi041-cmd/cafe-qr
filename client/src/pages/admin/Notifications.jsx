import React, { useEffect, useState, useCallback } from 'react';
import { Bell, CheckCheck, Trash2, ChefHat, BellRing, Receipt, Package, Wallet, Star, XCircle, RefreshCw } from 'lucide-react';
import { api, timeAgo } from '../../api';
import { useToast, useRealtime } from '../../store';
import { Button, Card, EmptyState, Spinner, PageHeader, Badge, cx } from '../../components/ui';

const TYPE_META = {
  new_order: { icon: ChefHat, tone: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40' },
  waiter_request: { icon: BellRing, tone: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40' },
  bill_request: { icon: Receipt, tone: 'bg-violet-100 text-violet-700 dark:bg-violet-900/40' },
  low_stock: { icon: Package, tone: 'bg-red-100 text-red-700 dark:bg-red-900/40' },
  order_ready: { icon: ChefHat, tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40' },
  payment_completed: { icon: Wallet, tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40' },
  refund: { icon: Wallet, tone: 'bg-red-100 text-red-700 dark:bg-red-900/40' },
  order_cancelled: { icon: XCircle, tone: 'bg-red-100 text-red-700 dark:bg-red-900/40' },
  feedback: { icon: Star, tone: 'bg-gold-soft text-cafe-900 dark:bg-gold/20 dark:text-gold' },
};

export default function Notifications() {
  const toast = useToast();
  const { events, setUnread } = useRealtime();
  const [rows, setRows] = useState(null);
  const [unreadOnly, setUnreadOnly] = useState(false);

  const load = useCallback(() => {
    api.get(`/notifications?${unreadOnly ? 'unread=1&' : ''}limit=200`).then(d => { setRows(d.notifications); setUnread(d.unread); }).catch(e => toast.error(e.message));
  }, [unreadOnly, toast, setUnread]);
  useEffect(() => { load(); }, [load, events]);

  const markRead = async (n) => {
    if (n.is_read) return;
    try { const d = await api.patch(`/notifications/${n.id}/read`); setUnread(d.count); setRows(r => r.map(x => x.id === n.id ? { ...x, is_read: 1 } : x)); } catch (e) { toast.error(e.message); }
  };
  const markAll = async () => {
    try { await api.post('/notifications/read-all'); setUnread(0); setRows(r => r.map(x => ({ ...x, is_read: 1 }))); toast.success('All notifications cleared'); } catch (e) { toast.error(e.message); }
  };
  const remove = async (n) => {
    try { const d = await api.del(`/notifications/${n.id}`); setUnread(d.count); setRows(r => r.filter(x => x.id !== n.id)); } catch (e) { toast.error(e.message); }
  };

  const unreadCount = rows?.filter(n => !n.is_read).length || 0;

  return (
    <div className="animate-fade-in max-w-3xl mx-auto">
      <PageHeader title="Notifications" subtitle={`${unreadCount} unread`}
        actions={<>
          <Button variant="outline" size="sm" onClick={() => setUnreadOnly(v => !v)}>{unreadOnly ? 'Show all' : 'Unread only'}</Button>
          <Button variant="gold" size="sm" icon={CheckCheck} onClick={markAll} disabled={!unreadCount}>Mark all read</Button>
        </>} />

      {!rows ? <Spinner full /> : !rows.length ? (
        <EmptyState icon={Bell} title="All caught up!" message="New orders, requests and alerts will land here." />
      ) : (
        <Card className="divide-y divide-cafe-100 dark:divide-cafe-900 overflow-hidden">
          {rows.map(n => {
            const meta = TYPE_META[n.type] || { icon: Bell, tone: 'bg-cafe-100 text-cafe-700 dark:bg-cafe-900' };
            return (
              <div key={n.id} onClick={() => markRead(n)}
                className={cx('p-4 flex gap-4 items-start cursor-pointer transition hover:bg-cafe-50 dark:hover:bg-cafe-900/40',
                  !n.is_read && 'bg-gold-soft/30 dark:bg-gold/5')}>
                <span className={cx('p-2 rounded-xl shrink-0', meta.tone)}><meta.icon size={16} /></span>
                <div className="min-w-0 flex-1">
                  <p className={cx('text-body', !n.is_read ? 'font-bold text-cafe-950 dark:text-cafe-50' : 'font-medium text-cafe-700 dark:text-cafe-200')}>
                    {n.title}
                    {!n.is_read && <span className="inline-block h-2 w-2 rounded-full bg-gold ml-2 align-middle" />}
                  </p>
                  <p className="text-caption text-secondary mt-2">{n.message}</p>
                  <p className="text-caption text-cafe-400 mt-2">{timeAgo(n.created_at)}</p>
                </div>
                <button onClick={e => { e.stopPropagation(); remove(n); }} className="p-2 rounded-lg hover:bg-red-50 text-cafe-400 hover:text-red-500 shrink-0"><Trash2 size={14} /></button>
              </div>
            );
          })}
        </Card>
      )}
    </div>
  );
}
