import { useState } from 'react';
import { api, errMsg } from '../api.js';
import { Button, Modal } from './ui.jsx';
import RegistrationQuestionsEditor, { buildRegistrationQuestions, validateRegistrationQuestions } from './RegistrationQuestionsEditor.jsx';

export default function RegistrationQuestionsModal({ event, onClose, onSaved }) {
  const [fields, setFields] = useState((event.registration?.fields || []).map((field) => ({ ...field, options: (field.options || []).join(', ') })));
  const [errors, setErrors] = useState({});
  const [saveError, setSaveError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e) {
    e.preventDefault();
    const nextErrors = validateRegistrationQuestions(fields, { requireIdentity: true });
    setErrors(nextErrors);
    setSaveError('');
    if (Object.keys(nextErrors).length) return;

    setBusy(true);
    try {
      const { data } = await api.put(`/events/${event.id}`, { registration: { fields: buildRegistrationQuestions(fields) } });
      onSaved(data.event);
    } catch (err) {
      setSaveError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  const close = () => {
    if (!busy) onClose();
  };

  return (
    <Modal open onClose={close} title={`Registration questions · ${event.name}`} size="lg">
      <form onSubmit={save} className="space-y-4">
        <p className="text-sm text-slate-600">Create this event’s registration form from questions. Map one required short-answer question to Name and one to Email; these replace the pre-set fields so participant records and ticket delivery work. Add up to 10 questions per event.</p>
        <RegistrationQuestionsEditor fields={fields} setFields={setFields} errors={errors} />
        {saveError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{saveError}</p>}
        <div className="sticky bottom-0 flex justify-end gap-2 border-t border-slate-100 bg-white py-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
          <Button variant="secondary" onClick={close} disabled={busy}>Cancel</Button>
          <Button type="submit" loading={busy}>Save questions</Button>
        </div>
      </form>
    </Modal>
  );
}
