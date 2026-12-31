import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  Store, Percent, Smile, QrCode, MessageCircle, Building2, Database, Save,
  Upload, Download, RotateCcw, Info, Palette,
} from 'lucide-react';
import { api, download } from '../../api';
import { useToast, useConfirm } from '../../store';
import {
  Button, Card, Input, Field, Modal, Badge, EmptyState, Spinner, PageHeader,
  Toggle, Textarea, Select,
} from '../../components/ui';
import { PillTabs } from '../../components/motion';

export default function Settings() {
  const toast = useToast();
  const [tab, setTab] = useState('cafe');
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.get('/settings').then(setS).catch(e => toast.error(e.message)), [toast]);
  useEffect(() => { load(); }, [load]);

  const save = async (patch) => {
    setBusy(true);
    try {
      const updated = await api.put('/settings', patch);
      setS(updated); toast.success('Settings saved');
    } catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };

  if (!s) return <Spinner full label="Loading settings…" />;

  return (
    <div className="animate-fade-in max-w-4xl mx-auto">
      <PageHeader title="Settings" subtitle="Branding, tax, happy hour, branches & system" />
      <PillTabs className="mb-6" active={tab} onChange={setTab} tabs={[
        { id: 'cafe', label: 'Cafe Profile', icon: Store },
        { id: 'tax', label: 'Tax & Charges', icon: Percent },
        { id: 'offers', label: 'Offers & Loyalty', icon: Smile },
        { id: 'qr', label: 'QR & WhatsApp', icon: QrCode },
        { id: 'branches', label: 'Branches', icon: Building2 },
        { id: 'system', label: 'System', icon: Database },
      ]} />

      {tab === 'cafe' && <CafeTab s={s} save={save} busy={busy} />}
      {tab === 'tax' && <TaxTab s={s} save={save} busy={busy} />}
      {tab === 'offers' && <OffersTab s={s} save={save} busy={busy} />}
      {tab === 'qr' && <QrTab s={s} save={save} busy={busy} />}
      {tab === 'branches' && <BranchesTab />}
      {tab === 'system' && <SystemTab />}
    </div>
  );
}

function Section({ title, desc, children, footer }) {
  return (
    <Card className="p-6 mb-4">
      <p className="font-display font-bold">{title}</p>
      {desc && <p className="text-caption text-secondary mt-2 mb-4">{desc}</p>}
      <div className="space-y-4">{children}</div>
      {footer && <div className="mt-4 pt-4 border-t border-cafe-100 dark:border-cafe-900 flex justify-end">{footer}</div>}
    </Card>
  );
}

/* ------------------------------- Cafe profile ------------------------------ */
function CafeTab({ s, save, busy }) {
  const toast = useToast();
  const [f, setF] = useState(s);
  useEffect(() => setF(s), [s]);
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  const uploadLogo = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData(); fd.append('logo', file);
    try { const r = await api.upload('/settings/logo', fd); setS2(r.settings); toast.success('Logo updated'); }
    catch (err) { toast.error(err.message); }
  };
  const setS2 = (st) => setF(st);
  return (
    <>
      <Section title="Identity" desc="Shown on the customer menu, invoices and QR posters."
        footer={<Button loading={busy} icon={Save} onClick={() => save({ cafe_name: f.cafe_name, tagline: f.tagline, address: f.address, phone: f.phone, email: f.email, invoice_footer: f.invoice_footer, primary_color: f.primary_color, accent_color: f.accent_color })}>Save Profile</Button>}>
        <div className="flex items-center gap-4">
          <div className="h-20 w-20 rounded-2xl bg-cafe-100 dark:bg-cafe-900 overflow-hidden flex items-center justify-center border border-cafe-200 dark:border-cafe-800">
            {f.logo ? <img src={f.logo} alt="logo" className="h-full w-full object-cover" /> : <Store size={28} className="text-cafe-400" />}
          </div>
          <div>
            <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-cafe-300 dark:border-cafe-700 text-body cursor-pointer hover:bg-cafe-50 dark:hover:bg-cafe-900">
              <Upload size={14} /> Upload logo
              <input type="file" accept="image/*" className="hidden" onChange={uploadLogo} />
            </label>
            <p className="text-caption text-cafe-500 mt-2">PNG/JPG up to 2MB</p>
          </div>
        </div>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Cafe name" required><Input value={f.cafe_name} onChange={e => set('cafe_name', e.target.value)} /></Field>
          <Field label="Tagline"><Input value={f.tagline || ''} onChange={e => set('tagline', e.target.value)} /></Field>
          <Field label="Phone"><Input value={f.phone || ''} onChange={e => set('phone', e.target.value)} /></Field>
          <Field label="Email"><Input value={f.email || ''} onChange={e => set('email', e.target.value)} /></Field>
          <div className="sm:col-span-2"><Field label="Address"><Input value={f.address || ''} onChange={e => set('address', e.target.value)} /></Field></div>
          <div className="sm:col-span-2"><Field label="Invoice footer"><Textarea value={f.invoice_footer || ''} onChange={e => set('invoice_footer', e.target.value)} /></Field></div>
        </div>
      </Section>

      <Section title="Brand colours" desc="Used across menus, buttons and QR codes."
        footer={<Button loading={busy} icon={Save} onClick={() => save({ primary_color: f.primary_color, accent_color: f.accent_color })}>Save Colours</Button>}>
        <div className="flex gap-6 flex-wrap">
          {[['primary_color', 'Primary'], ['accent_color', 'Accent']].map(([k, label]) => (
            <label key={k} className="flex items-center gap-4 cursor-pointer">
              <input type="color" value={f[k] || '#7c4a21'} onChange={e => set(k, e.target.value)} className="h-12 w-12 rounded-xl cursor-pointer border-0" />
              <div><p className="text-body font-medium">{label}</p><p className="text-caption text-cafe-500 font-mono">{f[k]}</p></div>
            </label>
          ))}
        </div>
      </Section>
    </>
  );
}

/* -------------------------------- Tax tab --------------------------------- */
function TaxTab({ s, save, busy }) {
  const [f, setF] = useState(s);
  useEffect(() => setF(s), [s]);
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  return (
    <Section title="GST" desc="Applied automatically on every bill and customer cart."
      footer={<Button loading={busy} icon={Save} onClick={() => save({ gst_enabled: f.gst_enabled, gst_percent: Number(f.gst_percent), service_charge_enabled: f.service_charge_enabled, service_charge_percent: Number(f.service_charge_percent) })}>Save Tax Settings</Button>}>
      <Toggle checked={!!f.gst_enabled} onChange={v => set('gst_enabled', v)} label="Enable GST on bills" />
      {f.gst_enabled ? (
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="GST rate (%)" hint="5% is standard for restaurants in India">
            <Input type="number" step="0.5" min="0" max="28" value={f.gst_percent} onChange={e => set('gst_percent', e.target.value)} />
          </Field>
        </div>
      ) : <p className="text-caption text-cafe-500">GST is disabled — bills will show no tax line.</p>}
      <div className="pt-4 border-t border-cafe-100 dark:border-cafe-900 space-y-4">
        <Toggle checked={!!f.service_charge_enabled} onChange={v => set('service_charge_enabled', v)} label="Enable service charge" />
        {f.service_charge_enabled && (
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="Service charge (%)"><Input type="number" step="0.5" min="0" value={f.service_charge_percent} onChange={e => set('service_charge_percent', e.target.value)} /></Field>
          </div>
        )}
      </div>
    </Section>
  );
}

/* ------------------------------ Offers tab -------------------------------- */
function OffersTab({ s, save, busy }) {
  const [f, setF] = useState(s);
  useEffect(() => setF(s), [s]);
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  return (
    <>
      <Section title="Happy Hour" desc="Automatic discount on all items during a time window — marked on the customer menu."
        footer={<Button loading={busy} icon={Save} onClick={() => save({ happy_hour_enabled: f.happy_hour_enabled, happy_hour_start: f.happy_hour_start, happy_hour_end: f.happy_hour_end, happy_hour_percent: Number(f.happy_hour_percent) })}>Save Happy Hour</Button>}>
        <Toggle checked={!!f.happy_hour_enabled} onChange={v => set('happy_hour_enabled', v)} label="Happy hour pricing active" />
        <div className="grid grid-cols-3 gap-4">
          <Field label="Start"><Input type="time" value={f.happy_hour_start} onChange={e => set('happy_hour_start', e.target.value)} /></Field>
          <Field label="End"><Input type="time" value={f.happy_hour_end} onChange={e => set('happy_hour_end', e.target.value)} /></Field>
          <Field label="Discount %"><Input type="number" min="1" max="90" value={f.happy_hour_percent} onChange={e => set('happy_hour_percent', e.target.value)} /></Field>
        </div>
        <p className="text-caption bg-gold-soft/50 dark:bg-gold/10 p-4 rounded-xl text-cafe-800 dark:text-cafe-200">
          Currently: <b>{f.happy_hour_enabled ? `${f.happy_hour_percent}% off ${f.happy_hour_start}–${f.happy_hour_end}` : 'disabled'}</b>
        </p>
      </Section>
      <Section title="Loyalty Program" desc="Guests earn points on every paid bill (1 point ≈ ₹1 redemption value at counter)."
        footer={<Button loading={busy} icon={Save} onClick={() => save({ loyalty_percent: Number(f.loyalty_percent) })}>Save</Button>}>
        <Field label="Points per ₹100 spent (%) as percent of bill" hint="e.g. 2 → ₹1000 bill earns 20 points">
          <Input type="number" min="0" max="50" value={f.loyalty_percent} onChange={e => set('loyalty_percent', e.target.value)} className="max-w-48" />
        </Field>
      </Section>
    </>
  );
}

/* -------------------------------- QR tab ---------------------------------- */
function QrTab({ s, save, busy }) {
  const [f, setF] = useState(s);
  useEffect(() => setF(s), [s]);
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  return (
    <>
      <Section title="QR Code Design" desc="Colours baked into every generated table QR."
        footer={<Button loading={busy} icon={Save} onClick={() => save({ qr_color: f.qr_color, qr_bg_color: f.qr_bg_color })}>Save QR Design</Button>}>
        <div className="flex gap-6 flex-wrap">
          {[['qr_color', 'QR dots'], ['qr_bg_color', 'Background']].map(([k, label]) => (
            <label key={k} className="flex items-center gap-4 cursor-pointer">
              <input type="color" value={f[k]} onChange={e => set(k, e.target.value)} className="h-12 w-12 rounded-xl cursor-pointer" />
              <div><p className="text-body font-medium">{label}</p><p className="text-caption text-cafe-500 font-mono">{f[k]}</p></div>
            </label>
          ))}
        </div>
        <p className="text-caption text-cafe-500">Regenerate a table's QR after changing colours to see the new design.</p>
      </Section>
      <Section title="WhatsApp Notifications" desc="Attach an order-ready link guests can share on WhatsApp."
        footer={<Button loading={busy} icon={Save} onClick={() => save({ whatsapp_enabled: f.whatsapp_enabled, whatsapp_number: f.whatsapp_number || null })}>Save</Button>}>
        <Toggle checked={!!f.whatsapp_enabled} onChange={v => set('whatsapp_enabled', v)} label="Show WhatsApp order link on customer menu" />
        {f.whatsapp_enabled && (
          <Field label="Cafe WhatsApp number" hint="With country code, e.g. 919830012345">
            <Input value={f.whatsapp_number || ''} onChange={e => set('whatsapp_number', e.target.value)} />
          </Field>
        )}
      </Section>
    </>
  );
}

/* ------------------------------ Branches tab ------------------------------ */
function BranchesTab() {
  const toast = useToast();
  const confirm = useConfirm();
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const load = useCallback(() => api.get('/settings/branches').then(setRows).catch(e => toast.error(e.message)), [toast]);
  useEffect(() => { load(); }, [load]);
  const remove = async (b) => {
    const ok = await confirm({ title: `Remove ${b.name}?`, message: 'Tables & staff linked to it are unlinked, not deleted.', confirmText: 'Remove', danger: true });
    if (!ok) return;
    try { await api.del(`/settings/branches/${b.id}`); toast.success('Branch removed'); load(); } catch (e) { toast.error(e.message); }
  };
  if (!rows) return <Spinner full />;
  return (
    <div>
      <div className="flex justify-end mb-4"><Button icon={Building2} onClick={() => { setEditing(null); setOpen(true); }}>Add Branch</Button></div>
      {!rows.length ? <EmptyState icon={Building2} title="Single location" message="Add branches to manage multiple cafe outlets." /> : (
        <div className="grid sm:grid-cols-2 gap-4">
          {rows.map(b => (
            <Card key={b.id} className="p-4">
              <div className="flex justify-between items-start">
                <div>
                  <p className="font-bold flex items-center gap-2">{b.name} {!b.is_active && <Badge color="red">inactive</Badge>}</p>
                  <p className="text-caption text-secondary mt-2">{b.address || '—'}</p>
                  <p className="text-caption text-cafe-500">{b.phone || ''}</p>
                </div>
                <button onClick={() => remove(b)} className="p-2 text-red-500 hover:bg-red-50 rounded-lg">✕</button>
              </div>
              <div className="flex gap-2 mt-4 pt-4 border-t border-cafe-100 dark:border-cafe-900 text-caption text-cafe-500">
                <Badge color="cafe">{b.table_count} tables</Badge><Badge color="cafe">{b.staff_count} staff</Badge>
                <button className="ml-auto text-gold hover:underline" onClick={() => { setEditing(b); setOpen(true); }}>Edit</button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {open && <BranchModal branch={editing || {}} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); load(); }} />}
    </div>
  );
}

function BranchModal({ branch, onClose, onSaved }) {
  const toast = useToast();
  const isNew = !branch.id;
  const [f, setF] = useState({ name: branch.name || '', address: branch.address || '', phone: branch.phone || '' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!f.name.trim()) return toast.error('Name required');
    setBusy(true);
    try { isNew ? await api.post('/settings/branches', f) : await api.put(`/settings/branches/${branch.id}`, f); toast.success('Saved'); onSaved(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={isNew ? 'Add Branch' : `Edit ${branch.name}`} size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Name" required><Input value={f.name} onChange={e => setF(x => ({ ...x, name: e.target.value }))} autoFocus /></Field>
        <Field label="Address"><Input value={f.address} onChange={e => setF(x => ({ ...x, address: e.target.value }))} /></Field>
        <Field label="Phone"><Input value={f.phone} onChange={e => setF(x => ({ ...x, phone: e.target.value }))} /></Field>
      </div>
    </Modal>
  );
}

/* ------------------------------- System tab ------------------------------- */
function SystemTab() {
  const toast = useToast();
  const confirm = useConfirm();
  const [info, setInfo] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const [resetting, setResetting] = useState(false);
  const fileRef = useRef();
  useEffect(() => { api.get('/system/info').then(setInfo).catch(e => toast.error(e.message)); }, [toast]);

  const doBackup = () => download('/system/backup', `cafe-backup-${new Date().toISOString().slice(0, 10)}.json`).catch(e => toast.error(e.message));

  const doResetDemo = async () => {
    const ok = await confirm({
      title: 'Reset demo orders & customers?',
      message: '⚠ This deletes ALL orders, bills, payments, reviews, notifications and customer profiles, frees every table, then generates a fresh 30-day demo history. Your menu, staff, tables, inventory and settings are kept. This cannot be undone.',
      confirmText: 'Reset Demo Data', danger: true,
    });
    if (!ok) return;
    setResetting(true);
    try {
      const r = await api.post('/system/reset-demo');
      toast.success(r.message);
      setInfo(await api.get('/system/info'));
    } catch (e) { toast.error(e.message); }
    finally { setResetting(false); }
  };

  const doRestore = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const ok = await confirm({
      title: 'Restore database backup?',
      message: '⚠ This REPLACES all current data with the uploaded backup. This cannot be undone. Take a fresh backup first!',
      confirmText: 'Restore Now', danger: true,
    });
    if (!ok) { fileRef.current.value = ''; return; }
    setRestoring(true);
    try {
      const fd = new FormData(); fd.append('backup', file);
      const r = await api.upload('/system/restore', fd);
      toast.success(r.message);
      setInfo(await api.get('/system/info'));
    } catch (err) { toast.error(err.message); }
    finally { setRestoring(false); fileRef.current.value = ''; }
  };

  return (
    <>
      <Section title="Demo Data" desc="Start over with a fresh set of demo orders and customers.">
        <div className="flex flex-wrap gap-4">
          <Button variant="danger" icon={RotateCcw} loading={resetting} onClick={doResetDemo}>
            Reset Demo Orders & Customers
          </Button>
        </div>
        <p className="text-caption text-cafe-500">
          Clears every order, bill, payment, review, notification and customer profile, frees all tables, then
          regenerates a fresh 30-day demo history on top of your current menu, tables and staff.
        </p>
      </Section>

      <Section title="Backup & Restore" desc="Your data lives in Cloud Firestore — download a JSON backup any time.">
        <div className="flex flex-wrap gap-4">
          <Button variant="gold" icon={Download} onClick={doBackup}>Download Backup</Button>
          <Button variant="danger" icon={RotateCcw} loading={restoring} onClick={() => fileRef.current?.click()}>
            Restore from Backup
          </Button>
          <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={doRestore} />
        </div>
        <p className="text-caption text-red-600 bg-red-50 dark:bg-red-900/20 p-4 rounded-xl">
          Restore is restricted to Super Admin and overwrites the entire database. The app reconnects instantly.
        </p>
      </Section>

      <Section title="System Info">
        {!info ? <Spinner /> : (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <InfoBox l="Version" v={info.version} />
            <InfoBox l="Database" v={info.db_size_kb ? `${info.database} · ${info.db_size_kb} KB` : info.database} />
            <InfoBox l="Node.js" v={info.node} />
            <InfoBox l="Uptime" v={`${Math.floor(info.uptime_s / 60)}m ${info.uptime_s % 60}s`} />
            <InfoBox l="Dishes" v={info.tables.dishes} />
            <InfoBox l="Orders" v={info.tables.orders} />
            <InfoBox l="Customers" v={info.tables.customers} />
            <InfoBox l="Staff" v={info.tables.staff} />
          </div>
        )}
        <p className="text-caption text-cafe-500 flex items-center gap-2 mt-2"><Info size={12} /> {info?.app}</p>
      </Section>
    </>
  );
}
const InfoBox = ({ l, v }) => (
  <div className="p-4 rounded-xl bg-cafe-50 dark:bg-cafe-900/50">
    <p className="text-caption uppercase font-bold text-cafe-500">{l}</p>
    <p className="font-display font-bold">{v}</p>
  </div>
);
