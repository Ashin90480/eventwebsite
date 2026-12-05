import { useEffect, useState } from 'react';
import { Mail, Server, ShieldCheck } from 'lucide-react';
import { api, apiBase, errMsg } from '../api.js';
import { useAuth } from '../auth.jsx';
import { Button, Card, Field, Input, PageHeader } from '../components/ui.jsx';
import { useToast } from '../components/toast.jsx';

export default function Settings() {
  const { user, logout } = useAuth();
  const toast = useToast();
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [coordinators, setCoordinators] = useState([]);
  const [coordinatorDrafts, setCoordinatorDrafts] = useState({});
  const [coordinatorLoading, setCoordinatorLoading] = useState(false);
  const [coordinatorError, setCoordinatorError] = useState('');
  const [savingCoordinatorId, setSavingCoordinatorId] = useState('');
  const [creatingCoordinator, setCreatingCoordinator] = useState(false);
  const [newCoordinator, setNewCoordinator] = useState({
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
    eventCreationLimit: '1',
  });

  useEffect(() => {
    if (user?.role !== 'admin') return;
    let active = true;
    setCoordinatorError('');
    setCoordinatorLoading(true);
    api.get('/admin/coordinators')
      .then(({ data }) => {
        if (active) {
          setCoordinators(data.items);
          setCoordinatorDrafts(Object.fromEntries(data.items.map((item) => [
            item.id,
            {
              name: item.name,
              email: item.email,
              eventCreationLimit: String(item.eventCreationLimit),
              newPassword: '',
              confirmPassword: '',
            },
          ])));
        }
      })
      .catch((err) => {
        if (active) setCoordinatorError(errMsg(err));
      })
      .finally(() => {
        if (active) setCoordinatorLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user?.role]);

  async function createCoordinator(e) {
    e.preventDefault();
    if (newCoordinator.password.length < 10) return toast.error('Password must be at least 10 characters.');
    if (newCoordinator.password !== newCoordinator.confirmPassword) return toast.error('Passwords do not match.');
    const eventCreationLimit = Number(newCoordinator.eventCreationLimit);
    if (!Number.isInteger(eventCreationLimit) || eventCreationLimit < 1) return toast.error('Event limit must be a positive whole number.');

    setCreatingCoordinator(true);
    try {
      const { data } = await api.post('/admin/coordinators', {
        name: newCoordinator.name,
        email: newCoordinator.email,
        password: newCoordinator.password,
        eventCreationLimit,
      });
      setCoordinators((items) => [...items, data.item].sort((a, b) => a.name.localeCompare(b.name)));
      setCoordinatorDrafts((drafts) => ({
        ...drafts,
        [data.item.id]: {
          name: data.item.name,
          email: data.item.email,
          eventCreationLimit: String(data.item.eventCreationLimit),
          newPassword: '',
          confirmPassword: '',
        },
      }));
      setNewCoordinator({ name: '', email: '', password: '', confirmPassword: '', eventCreationLimit: '1' });
      toast.success('Coordinator created');
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setCreatingCoordinator(false);
    }
  }

  async function saveCoordinator(e, coordinatorId) {
    e.preventDefault();
    const draft = coordinatorDrafts[coordinatorId];
    if (!draft) return;
    if (draft.newPassword && draft.newPassword.length < 10) return toast.error('New password must be at least 10 characters.');
    if (draft.newPassword !== draft.confirmPassword) return toast.error('New passwords do not match.');
    const eventCreationLimit = Number(draft.eventCreationLimit);
    if (!Number.isInteger(eventCreationLimit) || eventCreationLimit < 1) return toast.error('Event limit must be a positive whole number.');

    setSavingCoordinatorId(coordinatorId);
    try {
      const payload = {
        name: draft.name,
        email: draft.email,
        eventCreationLimit,
      };
      if (draft.newPassword) payload.newPassword = draft.newPassword;
      const { data } = await api.patch(`/admin/coordinators/${coordinatorId}`, payload);
      setCoordinators((items) => items.map((item) => (item.id === coordinatorId ? data.item : item)).sort((a, b) => a.name.localeCompare(b.name)));
      setCoordinatorDrafts((drafts) => ({
        ...drafts,
        [coordinatorId]: {
          name: data.item.name,
          email: data.item.email,
          eventCreationLimit: String(data.item.eventCreationLimit),
          newPassword: '',
          confirmPassword: '',
        },
      }));
      toast.success(draft.newPassword ? 'Coordinator updated and password reset' : 'Coordinator updated');
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSavingCoordinatorId('');
    }
  }

  async function submit(e) {
    e.preventDefault();
    setError('');
    if (next.length < 10) return setError('New password must be at least 10 characters.');
    if (next !== again) return setError('The new passwords do not match.');
    setBusy(true);
    try {
      await api.put('/auth/password', { currentPassword: cur, newPassword: next });
      toast.success('Password changed');
      setCur('');
      setNext('');
      setAgain('');
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rise mx-auto max-w-2xl">
      <PageHeader title="Settings" subtitle="Your account and system information." />

      <Card className="mb-6 p-5">
        <h2 className="mb-4 flex items-center gap-2 font-semibold text-ink"><ShieldCheck className="size-4 text-brand-600" /> Account</h2>
        <dl className="grid gap-4 text-sm sm:grid-cols-3">
          <div><dt className="text-xs text-slate-500">Name</dt><dd className="font-medium text-ink">{user?.name}</dd></div>
          <div className="min-w-0"><dt className="text-xs text-slate-500">Email</dt><dd className="truncate font-medium text-ink">{user?.email}</dd></div>
          <div><dt className="text-xs text-slate-500">Role</dt><dd className="font-medium text-ink">{user?.role === 'event_organizer' ? 'Event organizer' : user?.role}</dd></div>
        </dl>
      </Card>

      {user?.role === 'admin' && (
        <Card className="mb-6 p-5">
          <h2 className="mb-2 font-semibold text-ink">Manage coordinators</h2>
          <p className="mb-4 text-sm text-slate-600">Create accounts, update sign-in details, reset passwords, and set each coordinator’s total event limit. Used slots remain counted if events are deleted.</p>
          {coordinatorError && <p role="alert" className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{coordinatorError}</p>}
          <Card className="mb-5 bg-slate-50 p-4">
            <h3 className="font-medium text-ink">Create coordinator account</h3>
            <form onSubmit={createCoordinator} className="mt-4 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Name" required><Input value={newCoordinator.name} onChange={(e) => setNewCoordinator((v) => ({ ...v, name: e.target.value }))} maxLength={100} required /></Field>
                <Field label="Email" required><Input type="email" autoComplete="off" value={newCoordinator.email} onChange={(e) => setNewCoordinator((v) => ({ ...v, email: e.target.value }))} required /></Field>
                <Field label="Password" hint="At least 10 characters" required><Input type="password" autoComplete="new-password" value={newCoordinator.password} onChange={(e) => setNewCoordinator((v) => ({ ...v, password: e.target.value }))} minLength={10} required /></Field>
                <Field label="Confirm password" required><Input type="password" autoComplete="new-password" value={newCoordinator.confirmPassword} onChange={(e) => setNewCoordinator((v) => ({ ...v, confirmPassword: e.target.value }))} minLength={10} required /></Field>
                <Field label="Total event limit" hint="Includes slots already used." required><Input type="number" min="1" step="1" value={newCoordinator.eventCreationLimit} onChange={(e) => setNewCoordinator((v) => ({ ...v, eventCreationLimit: e.target.value }))} required /></Field>
              </div>
              <Button type="submit" loading={creatingCoordinator}>Create coordinator</Button>
            </form>
          </Card>
          <h3 className="mb-2 font-medium text-ink">Coordinator accounts</h3>
          {coordinatorLoading ? <p className="text-sm text-slate-500">Loading coordinators…</p> : coordinators.length === 0 ? (
            <p className="text-sm text-slate-500">No coordinator accounts found.</p>
          ) : (
            <ul className="space-y-3">
              {coordinators.map((coordinator) => {
                const draft = coordinatorDrafts[coordinator.id] || {
                  name: coordinator.name,
                  email: coordinator.email,
                  eventCreationLimit: String(coordinator.eventCreationLimit),
                  newPassword: '',
                  confirmPassword: '',
                };
                const updateDraft = (key, value) => setCoordinatorDrafts((drafts) => ({
                  ...drafts,
                  [coordinator.id]: { ...draft, [key]: value },
                }));
                return (
                  <li key={coordinator.id}>
                    <form onSubmit={(e) => saveCoordinator(e, coordinator.id)} className="rounded-xl border border-slate-200 p-4">
                      <p className="mb-3 text-xs text-slate-500">
                        {coordinator.eventCreationCount} of {coordinator.eventCreationLimit} event slots used
                        {!coordinator.active ? ' · inactive' : ''}
                      </p>
                      <div className="grid gap-4 sm:grid-cols-2">
                        <Field label="Name" required><Input value={draft.name} onChange={(e) => updateDraft('name', e.target.value)} maxLength={100} required /></Field>
                        <Field label="Email" required><Input type="email" autoComplete="off" value={draft.email} onChange={(e) => updateDraft('email', e.target.value)} required /></Field>
                        <Field label="Total event limit" hint={`At least ${coordinator.eventCreationCount} (already used).`} required><Input type="number" min={Math.max(1, coordinator.eventCreationCount)} step="1" value={draft.eventCreationLimit} onChange={(e) => updateDraft('eventCreationLimit', e.target.value)} required /></Field>
                        <Field label="New password" hint="Leave blank to keep the current password."><Input type="password" autoComplete="new-password" value={draft.newPassword} onChange={(e) => updateDraft('newPassword', e.target.value)} minLength={10} /></Field>
                        <Field label="Confirm new password"><Input type="password" autoComplete="new-password" value={draft.confirmPassword} onChange={(e) => updateDraft('confirmPassword', e.target.value)} minLength={draft.newPassword ? 10 : undefined} /></Field>
                      </div>
                      <Button type="submit" className="mt-4" loading={savingCoordinatorId === coordinator.id} disabled={!coordinator.active}>Save coordinator</Button>
                    </form>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      )}

      <Card className="mb-6 p-5">
        <h2 className="mb-4 font-semibold text-ink">Change password</h2>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Current password"><Input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="New password" hint="At least 10 characters"><Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required /></Field>
            <Field label="Repeat new password"><Input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required /></Field>
          </div>
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <Button type="submit" loading={busy}>Update password</Button>
        </form>
      </Card>

      <Card className="mb-6 p-5">
        <h2 className="mb-3 flex items-center gap-2 font-semibold text-ink"><Mail className="size-4 text-brand-600" /> Ticket e-mails</h2>
        <p className="text-sm text-slate-600">
          QR tickets are e-mailed automatically after registration when SMTP is configured on the server (<code className="rounded bg-slate-100 px-1 py-0.5 text-xs">SMTP_HOST</code>, <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">SMTP_USER</code>, <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">SMTP_PASS</code>, <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">MAIL_FROM</code>). Without it, students still see their ticket on screen and you can download QR codes yourself. The Participants page shows each person’s e-mail status and lets you re-send.
        </p>
      </Card>

      <Card className="p-5">
        <h2 className="mb-3 flex items-center gap-2 font-semibold text-ink"><Server className="size-4 text-brand-600" /> This app</h2>
        <p className="text-sm text-slate-600">API: <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">{apiBase}</code></p>
        <div className="mt-4"><Button variant="secondary" onClick={logout}>Sign out</Button></div>
      </Card>
    </div>
  );
}
