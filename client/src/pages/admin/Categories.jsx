import React, { useEffect, useState, useCallback } from 'react';
import { Plus, Pencil, Trash2, LayoutList, GripVertical } from 'lucide-react';
import { api } from '../../api';
import { useToast, useConfirm, useRealtime } from '../../store';
import { Button, Card, Input, Field, Modal, Toggle, EmptyState, Spinner, PageHeader, Badge } from '../../components/ui';

export default function Categories() {
  const toast = useToast();
  const confirm = useConfirm();
  const { events } = useRealtime();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);

  const load = useCallback(() => {
    api.get('/menu/categories').then(setRows).catch(e => toast.error(e.message)).finally(() => setLoading(false));
  }, [toast]);
  useEffect(() => { load(); }, [load, events]);

  const remove = async (c) => {
    const ok = await confirm({
      title: `Delete "${c.name}"?`,
      message: c.dish_count > 0
        ? `This category has ${c.dish_count} dish(s). They will become uncategorised but stay on the menu. Order history is preserved.`
        : 'This category will be removed.',
      confirmText: 'Delete', danger: true,
    });
    if (!ok) return;
    try { await api.del(`/menu/categories/${c.id}`); toast.success('Category deleted'); load(); }
    catch (e) { toast.error(e.message); }
  };

  const move = async (c, dir) => {
    const idx = rows.findIndex(x => x.id === c.id);
    const swap = rows[idx + dir];
    if (!swap) return;
    try {
      await Promise.all([
        api.put(`/menu/categories/${c.id}`, { sort_order: idx + dir + 1 }),
        api.put(`/menu/categories/${swap.id}`, { sort_order: idx + 1 }),
      ]);
      load();
    } catch (e) { toast.error(e.message); }
  };

  return (
    <div className="animate-fade-in">
      <PageHeader title="Menu Categories" subtitle="Organise your menu — categories appear as tabs on the customer QR menu"
        actions={<Button icon={Plus} onClick={() => setEditing({})}>New Category</Button>} />

      {loading ? <Spinner full /> : !rows.length ? (
        <EmptyState icon={LayoutList} title="No categories yet" message="Create categories like Starters, Main Course, Beverages…"
          action={<Button icon={Plus} onClick={() => setEditing({})}>Create Category</Button>} />
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {rows.map((c, i) => (
            <Card key={c.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="h-10 w-10 rounded-xl bg-gradient-to-br from-gold to-cafe-600 text-cafe-950 font-display font-bold flex items-center justify-center shrink-0">
                    {c.name[0]}
                  </span>
                  <div className="min-w-0">
                    <p className="font-bold truncate">{c.name}</p>
                    <p className="text-xs text-cafe-500">{c.dish_count} dish(s) · #{c.sort_order}</p>
                  </div>
                </div>
                <div className="flex gap-0.5 shrink-0">
                  <button disabled={i === 0} onClick={() => move(c, -1)} className="p-1.5 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-400 disabled:opacity-30" title="Move up"><GripVertical size={14} className="-rotate-90" /></button>
                  <button disabled={i === rows.length - 1} onClick={() => move(c, 1)} className="p-1.5 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-400 disabled:opacity-30" title="Move down"><GripVertical size={14} className="rotate-90" /></button>
                  <button onClick={() => setEditing(c)} className="p-1.5 rounded-lg hover:bg-cafe-100 dark:hover:bg-cafe-900 text-cafe-600"><Pencil size={14} /></button>
                  <button onClick={() => remove(c)} className="p-1.5 rounded-lg hover:bg-red-50 text-cafe-500 hover:text-red-600"><Trash2 size={14} /></button>
                </div>
              </div>
              <div className="flex items-center justify-between mt-3 pt-3 border-t border-cafe-100 dark:border-cafe-900">
                <Badge color={c.is_active ? 'green' : 'gray'}>{c.is_active ? 'Visible on menu' : 'Hidden'}</Badge>
                <span className="text-[10px] text-cafe-400">/{c.slug}</span>
              </div>
            </Card>
          ))}
        </div>
      )}

      {editing && <CatModal cat={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

function CatModal({ cat, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !cat.id;
  const [name, setName] = useState(cat.name || '');
  const [sortOrder, setSortOrder] = useState(cat.sort_order ?? '');
  const [active, setActive] = useState(cat.is_active !== 0);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!name.trim()) return toast.error('Category name is required');
    setBusy(true);
    try {
      const body = { name: name.trim(), sort_order: sortOrder === '' ? undefined : Number(sortOrder), is_active: active };
      isNew ? await api.post('/menu/categories', body) : await api.put(`/menu/categories/${cat.id}`, body);
      toast.success(isNew ? 'Category created' : 'Category updated');
      onSaved();
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title={isNew ? 'New Category' : `Edit: ${cat.name}`} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>{isNew ? 'Create' : 'Save'}</Button></>}>
      <div className="space-y-4">
        <Field label="Category name" required>
          <Input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Starters" autoFocus maxLength={60} />
        </Field>
        <Field label="Sort order" hint="Lower numbers appear first on the menu">
          <Input type="number" min="0" value={sortOrder} onChange={e => setSortOrder(e.target.value)} placeholder="0" />
        </Field>
        <Toggle checked={active} onChange={setActive} label="Visible on customer menu" />
      </div>
    </Modal>
  );
}
